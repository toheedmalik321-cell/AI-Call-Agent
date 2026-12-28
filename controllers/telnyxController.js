const mongoose = require("mongoose");
const Agent = require("../models/agent");
const Call = require("../models/call");
const User = require("../models/user");
const { generateAIResponse, extractCallInsights, normalizeRole } = require("../services/aiService");
const telnyx = require("../services/telnyxService");
const recordingService = require("../services/recordingService");
const usageService = require("../services/usageService");
const spendGuard = require("../services/spendGuard");
const audit = require("../services/auditService");

// ==========================================
// Active call sessions (streamId -> context)
// used by the media-stream WebSocket handler
// ==========================================

const activeCalls = new Map();

// Per-call hard duration timers (spend cap). Cleared on hangup; re-armed from
// call.answered so answered time is bounded even if dial/answer events lag.
const durationTimers = new Map();
// Preview dials are not logged in the Call collection, so track their start
// time here to settle the spend reservation at actual billed duration.
const previewStarts = new Map();

const clearMaxDuration = (callControlId) => {
    const timer = durationTimers.get(callControlId);
    if (timer) {
        clearTimeout(timer);
        durationTimers.delete(callControlId);
    }
};

const armMaxDuration = (callControlId, seconds, label = "call") => {
    if (!callControlId || !seconds) return;
    clearMaxDuration(callControlId);
    const timer = setTimeout(async () => {
        durationTimers.delete(callControlId);
        previewStarts.delete(callControlId);
        console.warn("[spendGuard] max duration reached:", seconds + "s", callControlId);
        try {
            await telnyx.sendHangup(callControlId);
            // Do NOT assume billed seconds here: an unanswered call that times
            // out while ringing is not billed. verifySpendLedger() settles the
            // reservation from Telnyx's authoritative call state / duration.
            await spendGuard.markHungUp(callControlId);
            await audit.logEvent({
                category: "billing",
                action: "CALL_MAX_DURATION_HANGUP",
                level: "warn",
                message: `Auto-hung up ${label} after ${seconds}s spend-cap limit`,
                details: { callControlId, maxSeconds: seconds }
            });
        } catch (err) {
            console.error("[spendGuard] max-duration hangup error:", err.message);
        }
    }, seconds * 1000);
    if (timer.unref) timer.unref();
    durationTimers.set(callControlId, timer);
};

// Single-instance reconciliation: if a provider webhook is lost or the process
// restarts mid-call, unanswered attempts can stay "calling" forever. Mark those
// stale attempts failed after a safe grace window (answered calls can legitimately
// run longer and are never touched here). Also prune orphaned in-memory contexts.
const STALE_UNANSWERED_MS = 15 * 60 * 1000;
const STALE_CONTEXT_MS = 2 * 60 * 60 * 1000;

const reconcileStaleCalls = async () => {
    try {
        const cutoff = new Date(Date.now() - STALE_UNANSWERED_MS);
        const stale = await Call.find({
            provider: "telnyx",
            status: { $in: ["pending", "calling"] },
            answeredAt: null,
            startedAt: { $lt: cutoff }
        })
            .select("_id user phoneNumber telnyxCallControlId")
            .limit(100)
            .lean();

        for (const call of stale) {
            const res = await Call.updateOne(
                { _id: call._id, status: { $in: ["pending", "calling"] }, answeredAt: null },
                {
                    $set: {
                        status: "failed",
                        lastEvent: "call.reconciliation",
                        failureReason:
                            "The call status could not be confirmed because no answer or hangup event arrived from Telnyx.",
                        endedAt: new Date()
                    }
                }
            );
            if (res.modifiedCount) {
                // A lost `call.answered` can make a genuinely billing call look
                // unanswered. Hang it up defensively, but NEVER refund its
                // reserve here: verifySpendLedger() confirms final billed
                // seconds from Telnyx before releasing any budget.
                if (call.telnyxCallControlId) {
                    clearMaxDuration(call.telnyxCallControlId);
                    await telnyx.sendHangup(call.telnyxCallControlId).catch(() => {});
                }
                audit.logEvent({
                    user: call.user,
                    call: call._id,
                    category: "call",
                    action: "STALE_CALL_RECONCILED",
                    level: "warn",
                    message: "Unanswered call attempt marked failed after no provider webhook arrived",
                    details: {
                        phoneNumber: call.phoneNumber,
                        callControlId: call.telnyxCallControlId || ""
                    }
                });
            }
        }

        const contextIds = [...activeCalls.values()].map((value) => value.callId);
        const terminal = contextIds.length
            ? await Call.find({ _id: { $in: contextIds }, status: { $in: ["completed", "failed"] } })
                .select("_id")
                .lean()
            : [];
        const terminalIds = new Set(terminal.map((doc) => String(doc._id)));
        const contextCutoff = Date.now() - STALE_CONTEXT_MS;

        for (const [key, value] of activeCalls.entries()) {
            if (terminalIds.has(String(value.callId)) ||
                (value.createdAt && value.createdAt < contextCutoff)) {
                value.ended = true;
                activeCalls.delete(key);
            }
        }
    } catch (err) {
        console.error("Telnyx stale-call reconciliation error:", err.message);
    }
};

// Avoid generic words like "stop" or "disconnect": customers say things like
// "call disconnect ho rahi hai" or "stop by the office" and must not be hung up.
const END_WORDS = [
    "bye", "goodbye", "good bye", "see you", "that's all", "thanks bye",
    "thank you bye", "end call", "end the call", "hang up", "hangup",
    "close the call", "alvida", "khuda hafiz"
];
const END_WORDS_RE = new RegExp(
    "\\b(" + END_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b",
    "i"
);

// Opening instruction for an OUTBOUND call we placed to the customer.
// It travels in the userMessage slot of the compact call prompt, so the AI
// introduces the company and its services/benefits from active knowledge
// instead of asking the customer "How can I help you today?".
const START_PROMPT = `This is the opening of an outbound phone call we placed to the customer.
- Introduce only the company name given in your context. Do NOT invent a personal name, and never output placeholder text or brackets.
- Never say "How can I help you today?" or ask what the customer wants first.
- In 2-3 short, natural spoken sentences, say who you are calling from, briefly mention 2-3 key services/products and their main benefits using ONLY the ACTIVE KNOWLEDGE, then ask if they would be interested or which service they want to know more about.`;

// While the agent is speaking, inbound audio must not be fed to STT: otherwise
// its own TTS can be transcribed as fake customer turns on some setups.
// Fallback only. The real end of speech comes from Telnyx's `call.speak.ended`
// webhook (see clearSpeaking below), so keep this SHORT to avoid long dead-air
// gaps after the agent finishes speaking.
const estimateSpeakMs = (text) => {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
    // Short fallback mute (~175 wpm / 340ms per word + 600ms TTS/network).
    // `call.speak.ended` normally clears this earlier; this only applies when
    // that webhook is delayed, so keep it tight to protect the ~2.5s gap.
    return Math.min(9000, Math.max(1200, words * 340 + 600));
};

const markSpeaking = (ctx, text) => {
    if (ctx) ctx.speakingUntil = Date.now() + estimateSpeakMs(text);
};

const clearSpeaking = (callControlId) => {
    for (const value of activeCalls.values()) {
        if (value.callControlId === callControlId) {
            // Short tail absorbs the last audio frame + line echo after Telnyx
            // reports the speak action ended. Keep it small for a ~2.5s gap.
            value.speakingUntil = Date.now() + 100;
        }
    }
};

const isSpeaking = (ctx) =>
    Boolean(ctx && ctx.speakingUntil && Date.now() < ctx.speakingUntil);

const isEnded = (ctx) => Boolean(ctx && ctx.ended);

// Signed media-stream URL: Telnyx echoes the query string back on connect so
// the WebSocket handler can verify the HMAC before accepting the socket.
const wsUrl = (streamId) => telnyx.mediaStreamUrl(streamId);

// Explain a Telnyx hangup cause in clear, professional English so the user can
// see exactly why a call did not reach a person.
const describeHangup = (cause, wasAnswered) => {
    const code = String(cause || "").toLowerCase().trim();
    if (wasAnswered) return "";
    if (/no_answer|timeout|unanswered|no-answer/.test(code)) {
        return "The customer did not answer before the call timed out.";
    }
    if (/busy/.test(code)) {
        return "The customer's line is busy right now.";
    }
    if (/call_rejected|rejected|declined/.test(code)) {
        return "The call was rejected at the destination.";
    }
    if (/invalid|unallocated|not_found|no_route|unroutable|nondialable/.test(code)) {
        return "The destination number is invalid or cannot be reached.";
    }
    if (/subscriber_absent/.test(code)) {
        return "The destination subscriber is currently unavailable.";
    }
    if (/network|route|gateway|service_unavailable/.test(code)) {
        return "The carrier network could not connect the call.";
    }
    if (!code || /normal_clearing|normal/.test(code)) {
        return "The call ended before anyone answered (voicemail or automated menu).";
    }
    return "The call was not answered (" + String(cause).replace(/[_-]+/g, " ").trim() + ").";
};

// Runs once a call is over: turn the transcript into a readable summary plus
// structured fields (which product/laptop the customer wanted, orders placed).
const finalizeCallInsights = (callId, transcript, companyName, role) => {
    if (!callId || !String(transcript || "").trim()) return;
    extractCallInsights(transcript, companyName || "the company", role || "sales")
        .then((insights) => {
            const update = {
                callSummary: insights.summary,
                customerInterest: insights.customerInterest,
                orderCount: insights.orderCount,
                orderDetails: insights.orderDetails
            };
            const name = String(insights.customerName || "").trim();
            if (name && name.length >= 2 && name.length <= 60 &&
                !/^(none|unknown|not (?:mentioned|given|provided)|phone customer)$/i.test(name)) {
                update.customerName = name;
            }
            return Call.findByIdAndUpdate(callId, update);
        })
        .catch((err) => console.error("Telnyx insights error:", err.message));
};

const callStatus = async (req, res) => {
    try {
        const calls = await Call.find({ user: req.user.id, provider: "telnyx" })
            .sort({ createdAt: -1 })
            .limit(8)
            .select(
                "phoneNumber status lastEvent hangupCause failureReason answeredAt " +
                "startedAt endedAt duration telnyxCallControlId agentRole agentVoice"
            );
        return res.json({ success: true, data: calls });
    } catch (err) {
        console.error("Telnyx call-status error:", err.message);
        return res.status(500).json({ success: false, message: "Unable to load call status" });
    }
};

// ==========================================
// Start Call (browser -> phone)
// ==========================================

const startCall = async (req, res) => {
    let to = "";
    let agentId = "";
    let agentRole = "";
    let agentVoice = "";

    try {
        if (!telnyx.hasTelnyx()) {
            return res.status(404).json({
                success: false,
                code: "NO_TELNYX",
                message: "Telnyx not configured yet"
            });
        }

        // A caller may dial any E.164 number from the dashboard. Never pass
        // raw user input to Telnyx without normalising and validating it.
        const rawTo = (req.body && req.body.to) || "";
        to = rawTo ? String(rawTo).replace(/[\s()\-]/g, "") : "";
        if (to.startsWith("00")) to = "+" + to.slice(2);
        if (to && !to.startsWith("+")) {
            if (/^03\d{9}$/.test(to)) to = "+92" + to.slice(1);
            else if (/^3\d{9}$/.test(to)) to = "+92" + to;
            else if (/^1\d{10}$/.test(to)) to = "+1" + to;
            else to = "+" + to;
        }
        if (!rawTo) to = process.env.MY_PHONE_NUMBER || "";
        // Telnyx requires E.164 caller ID. Hyphenated/formatted numbers in .env
        // otherwise fail or misroute POST /v2/calls.
        const from = telnyx.formatE164(process.env.TELNYX_PHONE_NUMBER);
        if (!from) {
            return res.status(400).json({
                success: false,
                message: "TELNYX_PHONE_NUMBER must be a valid E.164 number (e.g. +15648887975)"
            });
        }

        // Pin the agent chosen at dial time so the answer webhook uses the
        // same role/voice even if the user has several agents. A stale or
        // foreign id must never silently fall back to a different persona.
        const requestedAgentId = (req.body && req.body.agentId) || "";
        if (requestedAgentId && !mongoose.Types.ObjectId.isValid(requestedAgentId)) {
            return res.status(400).json({ success: false, message: "Invalid agent selected" });
        }

        let agent = null;
        try {
            const query = { user: req.user.id, isActive: true };
            if (requestedAgentId) query._id = requestedAgentId;
            agent = await Agent.findOne(query).select("_id role voice").lean();

            if (requestedAgentId && !agent) {
                return res.status(404).json({
                    success: false,
                    message: "Selected agent is not active or does not belong to your account"
                });
            }
        } catch (_) {
            if (requestedAgentId) {
                return res.status(500).json({ success: false, message: "Unable to verify selected agent" });
            }
            agent = null;
        }

        if (agent) {
            agentId = agent._id.toString();
            agentRole = normalizeRole(agent.role);
            agentVoice = telnyx.resolveVoice(agent.voice);
        }

        if (!to) {
            return res.status(400).json({ success: false, message: "Destination number missing" });
        }

        if (!/^\+[1-9]\d{6,14}$/.test(to)) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid number with country code, e.g. +923001234567"
            });
        }

        // Enforce the plan's monthly call-minute allowance before dialing.
        const quota = await usageService.checkCallQuota(req.user.id);
        if (!quota.allowed) {
            audit.logEvent({
                user: req.user.id,
                category: "billing",
                action: "MINUTE_LIMIT_REACHED",
                level: "warn",
                message: "Outbound call blocked: monthly call-minute allowance exhausted",
                details: {
                    to,
                    plan: quota.usage.plan,
                    usedMinutes: quota.usage.usedMinutes,
                    limitMinutes: quota.usage.limitMinutes
                },
                ip: audit.getClientIp(req)
            });
            return res.status(402).json({
                success: false,
                code: "MINUTE_LIMIT_REACHED",
                message: quota.message,
                usage: quota.usage
            });
        }

        // Hard USD cap BEFORE any paid Telnyx request (minute quota alone does
        // not protect against international +92 termination rates).
        const guard = await spendGuard.authorizeCall({ userId: req.user.id, to });
        if (!guard.allowed) {
            if (guard.code === "OUTBOUND_DISABLED") {
                await audit.logEvent({
                    user: req.user.id,
                    category: "billing",
                    action: "OUTBOUND_DISABLED",
                    level: "warn",
                    message: "Outbound call blocked by kill switch",
                    details: { to },
                    ip: audit.getClientIp(req)
                });
            }
            return res.status(402).json({
                success: false,
                code: guard.code,
                message: guard.message,
                ...(guard.capUsd ? { capUsd: guard.capUsd } : {})
            });
        }

        let result;
        try {
            result = await telnyx.makeOutboundCall({
                to,
                from,
                userId: req.user.id,
                callId: "",
                agentId
            });
        } catch (dialErr) {
            await spendGuard.releaseByToken(guard.token);
            throw dialErr;
        }

        const callControlId = result.call_control_id || "";
        if (callControlId) {
            await spendGuard.attachCallControl(guard.token, callControlId, {
                userId: req.user.id,
                direction: "outbound",
                maxSeconds: guard.maxSeconds
            });
            armMaxDuration(callControlId, guard.maxSeconds, "outbound");
        } else {
            await spendGuard.releaseByToken(guard.token);
        }
        console.log("Telnyx call created:", callControlId);

        // Record the attempt right away. Without this, calls that never get
        // answered leave no trace and the dashboard cannot explain what happened.
        let callId = "";
        try {
            const call = await Call.create({
                user: req.user.id,
                agent: agentId || null,
                agentRole,
                agentVoice,
                customerName: "Phone Customer",
                phoneNumber: to,
                provider: "telnyx",
                telnyxCallControlId: callControlId,
                telnyxCallSessionId: result.call_session_id || "",
                status: "calling",
                lastEvent: "call.initiated",
                startedAt: new Date()
            });
            callId = call._id.toString();
        } catch (dbErr) {
            console.error("Telnyx attempt record error:", dbErr.message);
        }

        audit.logEvent({
            user: req.user.id,
            call: callId || null,
            category: "call",
            action: "CALL_STARTED",
            level: "info",
            message: "Outbound AI call initiated to " + to,
            details: { to, callControlId, agentRole, agentVoice },
            ip: audit.getClientIp(req)
        });

        return res.json({
            success: true,
            message: "Calling " + to,
            callControlId,
            callId
        });

    } catch (err) {
        console.error("Telnyx start-call error:", {
            message: err.message || "Unknown error",
            httpStatus: err.status || null,
            telnyxErrorCode: err.code || null,
            to,
            from: process.env.TELNYX_PHONE_NUMBER || "",
            connectionId: process.env.TELNYX_CONNECTION_ID || ""
        });
        const reason = "Telnyx could not place the call: " + (err.message || "Unknown error");
        try {
            await Call.create({
                user: req.user.id,
                agent: agentId || null,
                agentRole,
                agentVoice,
                customerName: "Phone Customer",
                phoneNumber: to,
                provider: "telnyx",
                status: "failed",
                lastEvent: "call.create_error",
                failureReason: reason,
                startedAt: new Date(),
                endedAt: new Date()
            });
        } catch (_) {
            // Diagnostics must never mask the original API error.
        }
        audit.logEvent({
            user: req.user.id,
            category: "call",
            action: "CALL_START_ERROR",
            level: "error",
            message: "Telnyx could not place the outbound call: " + reason,
            details: {
                to,
                error: err.message || "Unknown error",
                httpStatus: err.status || null,
                telnyxErrorCode: err.code || null
            },
            ip: audit.getClientIp(req)
        });
        return res.status(500).json({ success: false, message: reason });
    }
};

// ==========================================
// Voice Preview (exact Telnyx hosted voice sample on the user's own phone)
// Telnyx does not expose a standalone TTS download endpoint on this account,
// so the only way to hear the real hosted voice is a short callback that
// speaks a fixed sample and hangs up automatically (no AI conversation).
// ==========================================

const voicePreview = async (req, res) => {
    try {
        if (!telnyx.hasTelnyx()) {
            return res.status(404).json({
                success: false,
                code: "NO_TELNYX",
                message: "Telnyx not configured yet"
            });
        }

        const voice = telnyx.resolveVoice((req.body && req.body.voice) || "");
        const user = await User.findById(req.user.id).select("phone").lean();

        let to = String((req.body && req.body.to) || "").replace(/[\s()\-]/g, "");
        if (to.startsWith("00")) to = "+" + to.slice(2);
        if (to && !to.startsWith("+")) {
            if (/^03\d{9}$/.test(to)) to = "+92" + to.slice(1);
            else if (/^3\d{9}$/.test(to)) to = "+92" + to;
            else if (/^1\d{10}$/.test(to)) to = "+1" + to;
            else to = "+" + to;
        }
        if (!to) to = String((user && user.phone) || "").trim();
        if (!to) to = process.env.MY_PHONE_NUMBER || "";

        if (!/^\+[1-9]\d{6,14}$/.test(to)) {
            return res.status(400).json({
                success: false,
                message: "Enter your mobile number to hear the voice preview, e.g. +923001234567"
            });
        }

        const quota = await usageService.checkCallQuota(req.user.id);
        if (!quota.allowed) {
            return res.status(402).json({
                success: false,
                code: "MINUTE_LIMIT_REACHED",
                message: quota.message
            });
        }

        // Remember the preview number so the user never has to type it again.
        if (user && user.phone !== to) {
            await User.findByIdAndUpdate(req.user.id, { phone: to }).catch(() => {});
        }

        const from = telnyx.formatE164(process.env.TELNYX_PHONE_NUMBER);
        if (!from) {
            return res.status(400).json({
                success: false,
                message: "TELNYX_PHONE_NUMBER must be a valid E.164 number (e.g. +15648887975)"
            });
        }

        const guard = await spendGuard.authorizeCall({ userId: req.user.id, to, preview: true });
        if (!guard.allowed) {
            return res.status(402).json({
                success: false,
                code: guard.code,
                message: guard.message
            });
        }

        let result;
        try {
            result = await telnyx.makeOutboundCall({
                to,
                from,
                userId: req.user.id,
                callId: "",
                agentId: "",
                previewVoice: voice
            });
        } catch (dialErr) {
            await spendGuard.releaseByToken(guard.token);
            throw dialErr;
        }
        if (result.call_control_id) {
            await spendGuard.attachCallControl(guard.token, result.call_control_id, {
                userId: req.user.id,
                direction: "preview",
                maxSeconds: guard.maxSeconds
            });
            previewStarts.set(result.call_control_id, Date.now());
            armMaxDuration(result.call_control_id, guard.maxSeconds, "preview");
        } else {
            await spendGuard.releaseByToken(guard.token);
        }

        console.log("Telnyx voice preview created:", result.call_control_id || "", voice);
        return res.json({
            success: true,
            message: "Calling " + to + " with " + voice,
            voice,
            to
        });
    } catch (err) {
        console.error("Telnyx voice-preview error:", err.message);
        return res.status(500).json({
            success: false,
            message: "Could not start voice preview: " + (err.message || "Unknown error")
        });
    }
};

// Instant in-browser voice sample: real Telnyx hosted audio streamed back
// as audio/mpeg. No outbound phone call, no call minutes consumed.
const voiceSample = async (req, res) => {
    try {
        if (!telnyx.hasTelnyx()) {
            return res.status(404).json({
                success: false,
                code: "NO_TELNYX",
                message: "Telnyx not configured yet"
            });
        }
        if (await spendGuard.isKillSwitchActive()) {
            return res.status(402).json({
                success: false,
                code: "OUTBOUND_DISABLED",
                message: "Voice samples are temporarily unavailable."
            });
        }
        const voice = telnyx.resolveVoice((req.query && req.query.voice) || "");
        const text = String((req.query && req.query.text) || "").slice(0, 180);
        const sample = await telnyx.synthesizeSpeech(voice, text);
        res.setHeader("Content-Type", sample.contentType);
        res.setHeader("Cache-Control", "private, max-age=3600");
        res.setHeader("X-Voice-Id", sample.voice);
        return res.status(200).send(sample.buffer);
    } catch (err) {
        console.error("Telnyx voice sample error:", err.message);
        return res.status(502).json({
            success: false,
            message: "Could not generate voice sample: " + (err.message || "Unknown error")
        });
    }
};

// Live Telnyx voice catalog for the in-app Voice Library
const getVoices = async (req, res) => {
    try {
        if (!telnyx.hasTelnyx()) {
            return res.status(404).json({
                success: false,
                code: "NO_TELNYX",
                message: "Telnyx not configured yet"
            });
        }
        const q = req.query || {};
        const voices = await telnyx.listVoices({
            provider: q.provider != null ? String(q.provider) : "telnyx",
            language: q.language != null ? String(q.language) : "",
            modelId: q.modelId != null ? String(q.modelId) : "",
            search: q.search ? String(q.search) : "",
            limit: q.limit ? Number(q.limit) : 1500
        });
        return res.json({ success: true, total: voices.length, data: voices });
    } catch (err) {
        console.error("Telnyx voice catalog error:", err.message);
        return res.status(500).json({
            success: false,
            message: "Could not load Telnyx voices: " + (err.message || "Unknown error")
        });
    }
};

// ==========================================
// Incoming webhook (call events)
// ==========================================

const webhook = async (req, res) => {
    // Always ack immediately; heavy work runs async
    res.status(200).json({});

    let evt = null;
    try {
        evt = telnyx.parseWebhook(req.body);
        console.log("Telnyx event:", evt.eventType, evt.callControlId);

        if (!evt.callControlId) return;

        if (evt.eventType === "call.initiated" || evt.eventType === "call.ringing") {
            await onProgress(evt);
        } else if (evt.eventType === "call.answered") {
            await onAnswered(evt);
        } else if (evt.eventType === "call.hangup") {
            await onHangup(evt);
        } else if (evt.eventType === "call.failed" || evt.eventType === "call.rejected") {
            await onHangup(evt, true);
        } else if (evt.eventType === "call.speak.ended") {
            // Telnyx confirms exactly when TTS finished. Clear the STT mute as
            // soon as it ends so the next customer question is captured at once.
            console.log("Telnyx speak ended:", evt.callControlId);
            clearSpeaking(evt.callControlId);
        } else if (evt.eventType === "call.recording.saved") {
            await onRecordingSaved(evt);
        } else if (evt.eventType === "call.recording.error") {
            console.error("Telnyx recording error:", evt.callControlId, evt.hangupCause || evt.ending || "");
            audit.logEvent({
                category: "recording",
                action: "RECORDING_ERROR",
                level: "error",
                message: "Telnyx reported a recording error",
                details: {
                    callControlId: evt.callControlId,
                    hangupCause: evt.hangupCause || "",
                    ending: evt.ending || ""
                }
            });
        }
    } catch (err) {
        console.error("Telnyx webhook error:", err.message);
        audit.logEvent({
            category: "webhook",
            action: "WEBHOOK_PROCESSING_ERROR",
            level: "error",
            message: "Telnyx webhook processing failed: " + err.message,
            details: { eventType: evt && evt.eventType, callControlId: evt && evt.callControlId }
        });
    }
};

const onProgress = async (evt) => {
    try {
        await Call.findOneAndUpdate(
            {
                provider: "telnyx",
                telnyxCallControlId: evt.callControlId,
                status: { $in: ["pending", "calling"] }
            },
            { lastEvent: evt.eventType, status: "calling", failureReason: "" },
            { sort: { createdAt: -1 } }
        );
    } catch (err) {
        console.error("Telnyx onProgress error:", err.message);
    }
};

const onAnswered = async (evt) => {
    try {
        // Voice preview callback: play a short exact-voice sample and hang up.
        // No agent lookup, no AI generation, no stream, no call record.
        if (evt.clientState && evt.clientState.preview) {
            const voice = telnyx.resolveVoice(evt.clientState.voice || "");
            const sample =
                "Hello! This is a voice sample from AI CallHub. " +
                "Our goal is to make every customer conversation warm, clear, and effortless. " +
                "How can I help you today? Thank you for listening.";
            console.log("Telnyx voice preview answered:", evt.callControlId, voice);
            try {
                await telnyx.sendSpeak(evt.callControlId, sample, voice);
            } catch (speakErr) {
                console.error("Telnyx voice preview speak error:", speakErr.message);
            }
            const words = sample.split(/\s+/).length;
            const waitMs = Math.min(18000, Math.max(6000, words * 420 + 1800));
            setTimeout(() => telnyx.sendHangup(evt.callControlId).catch(() => {}), waitMs);
            return;
        }

        // `client_state` is the supported carrier for Create Call correlation.
        // Custom headers are kept as a fallback for older/command-based calls.
        const userId =
            (evt.clientState && evt.clientState.userId) ||
            evt.customHeaders["X-User-Id"] ||
            evt.customHeaders["X-UserId"] ||
            "";
        const requestedAgentId =
            (evt.clientState && evt.clientState.agentId) || "";

        // Locate the active agent for this user. Never fall back to another
        // tenant's agent when client_state.userId identifies an outbound call —
        // that would leak their company/knowledge and bill the wrong account.
        // A global fallback is allowed ONLY for genuine inbound calls (no
        // userId in client_state), where the called number is shared.
        let agent = null;
        if (userId && mongoose.Types.ObjectId.isValid(userId)) {
            const query = { user: userId, isActive: true };
            if (mongoose.Types.ObjectId.isValid(requestedAgentId)) {
                query._id = requestedAgentId;
            }
            agent = await Agent.findOne(query).catch(() => null);
            // Stale/deleted pinned agent: fall back to this user's active agent.
            if (!agent) {
                agent = await Agent.findOne({ user: userId, isActive: true }).catch(() => null);
            }
        } else if (!userId) {
            agent = await Agent.findOne({ isActive: true });
            if (agent) {
                audit.logEvent({
                    user: agent.user.toString(),
                    category: "call",
                    action: "INBOUND_AGENT_FALLBACK",
                    level: "info",
                    message: "Inbound call assigned to active agent " + agent._id,
                    details: { callControlId: evt.callControlId, agentId: agent._id.toString() }
                });
            }
        }

        if (!agent) {
            await telnyx.sendSpeak(evt.callControlId, "Sorry, no active AI agent is available right now.");
            setTimeout(() => telnyx.sendHangup(evt.callControlId).catch(() => {}), 3500);
            return;
        }

        const role = normalizeRole(agent.role);
        const voice = telnyx.resolveVoice(agent.voice);
        const agentId = agent._id.toString();

        console.log("Telnyx agent selected:", { agentId, role, voice });

        // Reuse the attempt created at dial time when present; create one only
        // for inbound or legacy calls. This keeps a single record per call id.
        const answerUpdate = {
            user: agent.user,
            agent: agent._id,
            customerName: "Phone Customer",
            phoneNumber: telnyx.formatE164(evt.to || process.env.TELNYX_PHONE_NUMBER) ||
                (evt.to || process.env.TELNYX_PHONE_NUMBER || ""),
            provider: "telnyx",
            direction: userId ? "outbound" : "inbound",
            telnyxCallControlId: evt.callControlId,
            telnyxCallSessionId: evt.callSessionId,
            agentRole: role,
            agentVoice: voice,
            status: "calling",
            lastEvent: "call.answered",
            answeredAt: new Date(),
            failureReason: ""
        };
        const answerFilter = { provider: "telnyx", telnyxCallControlId: evt.callControlId };

        let call = null;
        try {
            call = await Call.findOneAndUpdate(answerFilter, answerUpdate, {
                new: true, upsert: true, setDefaultsOnInsert: true
            });
        } catch (err) {
            // Two overlapping instances may race to insert the same call id.
            // The unique index rejects the loser; update the winning record.
            if (err && err.code === 11000) {
                call = await Call.findOneAndUpdate(answerFilter, answerUpdate, { new: true });
            } else {
                throw err;
            }
        }
        if (!call) return;

        // Inbound calls are billable too (DID minutes, recording, TTS, STT/AI).
        // Reserve a conservative allowance from the SAME global USD cap before
        // any recording/TTS/AI work starts; replayed answer events reuse it.
        if (!userId) {
            const inboundGuard = await spendGuard.authorizeCall({
                userId: agent.user.toString(),
                to: telnyx.formatE164(evt.to || process.env.TELNYX_PHONE_NUMBER),
                direction: "inbound",
                callControlId: evt.callControlId
            });
            if (!inboundGuard.allowed) {
                await Call.findByIdAndUpdate(call._id, {
                    status: "failed",
                    endedAt: new Date(),
                    failureReason: "Inbound call blocked by spending limit"
                }).catch(() => {});
                await telnyx.sendSpeak(
                    evt.callControlId,
                    "Sorry, our phone service is temporarily unavailable. Please try again later."
                ).catch(() => {});
                setTimeout(() => telnyx.sendHangup(evt.callControlId).catch(() => {}), 2500);
                await audit.logEvent({
                    user: agent.user.toString(),
                    call: call._id,
                    category: "billing",
                    action: "INBOUND_CAP_BLOCKED",
                    level: "warn",
                    message: "Inbound call blocked by global USD spending cap",
                    details: { callControlId: evt.callControlId, code: inboundGuard.code }
                });
                return;
            }
        }

        // Bound answered time to the USD cap from the moment the call is answered.
        // Persist the deadline too, so a restart/cold start cannot leave the
        // call running past the hard limit (including inbound calls).
        const guardCfg = spendGuard.config();
        armMaxDuration(evt.callControlId, guardCfg.maxCallSeconds, "answered");
        try {
            await spendGuard.setDeadline(evt.callControlId, guardCfg.maxCallSeconds, {
                userId: call.user,
                direction: evt.clientState && evt.clientState.userId ? "outbound" : "inbound",
                extend: true
            });
        } catch (err) {
            // Cannot persist the hard deadline -> fail closed, hang up now.
            console.error("[spendGuard] deadline persist failed:", err.message);
            await telnyx.sendHangup(evt.callControlId).catch(() => {});
            return;
        }

        audit.logEvent({
            user: call.user.toString(),
            call: call._id,
            category: "call",
            action: "CALL_ANSWERED",
            level: "info",
            message: "Call answered; AI agent joined the conversation",
            details: { callControlId: evt.callControlId, role, voice, agentId }
        });

        // Outbound call (we dialed the customer): `clientState.userId` is set
        // by makeOutboundCall, so the AI speaks a short company/services intro
        // first. Inbound call (customer dialed us): stay silent until the
        // customer speaks; AI answers their first turn after STT.
        let greeting = "";
        if (userId) {
            greeting = await generateAIResponse(
                START_PROMPT,
                role,
                agent.user.toString(),
                null,
                "",
                "call",
                agentId
            );
            console.log("Telnyx outbound opening:", greeting);

            await Call.findByIdAndUpdate(call._id, {
                transcript: "AI:\n" + greeting + "\n\n"
            });
        }

        const streamId = "ai-" + call._id.toString();

        activeCalls.set(streamId, {
            userId: agent.user.toString(),
            agentId,
            callId: call._id.toString(),
            callControlId: evt.callControlId,
            role,
            companyName: agent.companyName,
            voice,
            createdAt: Date.now()
        });

        // Start Telnyx recording BEFORE media streaming. Telnyx rejects
        // record_start with 90045 once media streaming is active on the call.
        try {
            await telnyx.startRecording(evt.callControlId, {
                callId: call._id.toString(),
                userId: agent.user.toString()
            });
            console.log("Telnyx recording started:", evt.callControlId);
        } catch (recErr) {
            console.error("Telnyx record_start failed (non-fatal):", recErr.message, recErr.code || "");
            audit.logEvent({
                user: agent.user.toString(),
                call: call._id,
                category: "recording",
                action: "RECORDING_START_FAILED",
                level: "warn",
                message: "Telnyx could not start native recording: " + recErr.message,
                details: { callControlId: evt.callControlId, code: recErr.code || "" }
            });
        }

        // On outbound calls speak the marketing opening, then open the media
        // stream for STT. `voice` is the agent's saved choice mapped to a
        // valid Telnyx provider voice.
        if (greeting) {
            const greetingCtx = activeCalls.get(streamId);
            markSpeaking(greetingCtx, greeting);
            try {
                await telnyx.sendSpeak(evt.callControlId, greeting, voice);
                // Do NOT call markSpeaking again here: call.speak.ended may
                // already have cleared the mute while the TTS HTTP request was
                // in flight.
            } catch (speakErr) {
                const streamCtx = activeCalls.get(streamId);
                if (streamCtx) streamCtx.speakingUntil = 0;
                console.error("Telnyx outbound opening speak failed:", speakErr.message);
                audit.logEvent({
                    user: agent.user.toString(),
                    call: call._id,
                    category: "call",
                    action: "CALL_OPENING_SPEAK_FAILED",
                    level: "error",
                    message: "Could not play the outbound opening: " + speakErr.message,
                    details: { callControlId: evt.callControlId }
                });
            }
        }
        try {
            await telnyx.sendMediaStreamStart(evt.callControlId, streamId, wsUrl(streamId));
        } catch (streamErr) {
            console.error("Telnyx media stream start failed:", streamErr.message);
            audit.logEvent({
                user: agent.user.toString(),
                call: call._id,
                category: "call",
                action: "CALL_MEDIA_STREAM_FAILED",
                level: "error",
                message: "Could not open media stream: " + streamErr.message,
                details: { callControlId: evt.callControlId }
            });
            // Webhook was already acked 200, so Telnyx will not retry. Hang up
            // instead of leaving an answered call with no STT path.
            await telnyx.sendHangup(evt.callControlId).catch(() => {});
        }

    } catch (err) {
        console.error("Telnyx onAnswered error:", err.message);
        audit.logEvent({
            category: "call",
            action: "CALL_ANSWER_ERROR",
            level: "error",
            message: "Call answer handling failed: " + err.message,
            details: { callControlId: evt && evt.callControlId }
        });
        if (evt && evt.callControlId) {
            await telnyx.sendHangup(evt.callControlId).catch(() => {});
        }
    }
};

const onHangup = async (evt, forcedFailure = false) => {
    try {
        clearMaxDuration(evt.callControlId);
        await spendGuard.markHungUp(evt.callControlId);
        // Preview callbacks are not customer calls; never log them as failures,
        // but still settle their real Telnyx billed seconds against the cap.
        if (evt.clientState && evt.clientState.preview) {
            const started = previewStarts.get(evt.callControlId);
            previewStarts.delete(evt.callControlId);
            const previewSec = started
                ? Math.max(0, Math.round((Date.now() - started) / 1000))
                : 0;
            await spendGuard.settleByCallControl(
                evt.callControlId,
                Math.max(previewSec, Number(evt.billedDuration) || 0)
            );
            return;
        }

        // Find the call by call-control id and finish any open session
        // Prefer the answered record with the transcript over an empty duplicate.
        const call = await Call.findOne({
            provider: "telnyx",
            telnyxCallControlId: evt.callControlId
        }).sort({ answeredAt: -1, createdAt: -1 });

        let ctx = null;
        for (const [key, value] of activeCalls.entries()) {
            if (value.callControlId === evt.callControlId) {
                ctx = value;
                // Prevent the media-stream close handler from running a stale
                // STT/AI turn after the call has already hung up.
                value.ended = true;
                activeCalls.delete(key);
            }
        }

        const wasAnswered = Boolean(call && call.answeredAt);
        const endedAt = new Date();
        // Telnyx bills answered conversation time, not ring time. Use
        // answeredAt for answered calls; startedAt only for ring duration.
        const durationBase = wasAnswered ? new Date(call.answeredAt) : (call && call.startedAt);
        const duration = durationBase
            ? Math.max(0, Math.round((endedAt.getTime() - new Date(durationBase).getTime()) / 1000))
            : 0;

        // Replace the pre-call worst-case reserve with actual answered seconds.
        // Prefer Telnyx's billed duration when the webhook includes it, and
        // never record less than our local answered duration.
        const eventBilledSec = Number(evt.billedDuration) || 0;
        const settleSec = wasAnswered || eventBilledSec > 0
            ? Math.max(duration, eventBilledSec)
            : 0;
        await spendGuard.settleByCallControl(evt.callControlId, settleSec);

        const reason = forcedFailure
            ? (describeHangup(evt.hangupCause, false) ||
                "Telnyx could not deliver the call to the customer.")
            : describeHangup(evt.hangupCause, wasAnswered);

        if (!call) {
            // Only create a failed record for one of our own outbound attempts.
            const userId = (evt.clientState && evt.clientState.userId) || "";
            if (userId && mongoose.Types.ObjectId.isValid(userId)) {
                await Call.create({
                    user: userId,
                    agent: null,
                    customerName: "Phone Customer",
                    phoneNumber: telnyx.formatE164(evt.to) || evt.to || "",
                    provider: "telnyx",
                    telnyxCallControlId: evt.callControlId,
                    status: "failed",
                    lastEvent: evt.eventType,
                    hangupCause: evt.hangupCause || "",
                    failureReason: reason || "The call ended before it was answered.",
                    startedAt: new Date(endedAt.getTime() - duration * 1000),
                    endedAt,
                    duration
                });
                audit.logEvent({
                    user: userId,
                    category: "webhook",
                    action: "UNMATCHED_CALL_HANGUP",
                    level: "warn",
                    message: "Telnyx hangup event had no outbound attempt record",
                    details: {
                        callControlId: evt.callControlId,
                        eventType: evt.eventType,
                        hangupCause: evt.hangupCause || "",
                        reason: reason || ""
                    }
                });
            }
            return;
        }

        if (call.status === "completed" || call.status === "failed") {
            // Preserve the first terminal outcome, but keep the latest diagnostics.
            await Call.findByIdAndUpdate(call._id, {
                lastEvent: evt.eventType,
                hangupCause: evt.hangupCause || call.hangupCause || ""
            });
            return;
        }

        const failed = forcedFailure || !wasAnswered;

        // Align logged billed seconds with the spend ledger / Telnyx webhook.
        const billedSeconds = failed ? 0 : settleSec;

        await Call.findByIdAndUpdate(call._id, {
            status: failed ? "failed" : "completed",
            lastEvent: evt.eventType,
            hangupCause: evt.hangupCause || "",
            failureReason: failed
                ? (reason || "The call could not be delivered to the customer.")
                : "",
            endedAt,
            duration,
            billedSeconds
        });

        audit.logEvent({
            user: call.user.toString(),
            call: call._id,
            category: "call",
            action: failed ? "CALL_DELIVERY_FAILED" : "CALL_COMPLETED",
            level: failed ? (forcedFailure ? "error" : "warn") : "info",
            message: failed
                ? ("Call did not reach a person: " + (reason || "Unknown delivery failure"))
                : "AI call completed with " + billedSeconds + " answered seconds",
            details: {
                phoneNumber: call.phoneNumber,
                eventType: evt.eventType,
                hangupCause: evt.hangupCause || "",
                failureReason: failed ? (reason || "") : "",
                duration,
                billedSeconds
            }
        });

        if (billedSeconds > 0) {
            await usageService.recordCompletedCall({
                userId: call.user.toString(),
                callId: call._id,
                seconds: billedSeconds
            }).catch((usageErr) => {
                console.error("Usage billing error:", usageErr.message);
                audit.logEvent({
                    user: call.user.toString(),
                    call: call._id,
                    category: "billing",
                    action: "USAGE_BILLING_ERROR",
                    level: "error",
                    message: "Could not record answered call minutes: " + usageErr.message,
                    details: { billedSeconds }
                });
            });
            audit.logEvent({
                user: call.user.toString(),
                call: call._id,
                category: "billing",
                action: "USAGE_BILLED",
                level: "info",
                message: "Billed " + billedSeconds + " answered seconds to monthly allowance",
                details: { billedSeconds }
            });
        }

        if (!failed && call.transcript) {
            finalizeCallInsights(
                call._id,
                call.transcript,
                ctx && ctx.companyName,
                ctx && ctx.role
            );
        }

    } catch (err) {
        console.error("Telnyx onHangup error:", err.message);
        audit.logEvent({
            category: "call",
            action: "CALL_HANGUP_ERROR",
            level: "error",
            message: "Call hangup/billing handling failed: " + err.message,
            details: { callControlId: evt && evt.callControlId }
        });
    }
};

const onRecordingSaved = async (evt) => {
    try {
        const url =
            (evt.recordingUrls && (evt.recordingUrls.mp3 || evt.recordingUrls.wav)) ||
            "";
        if (!url) {
            console.warn("Telnyx recording.saved missing URL:", evt.callControlId);
            audit.logEvent({
                category: "recording",
                action: "RECORDING_URL_MISSING",
                level: "warn",
                message: "Telnyx recording.saved event did not include a download URL",
                details: { callControlId: evt.callControlId }
            });
            return;
        }

        // Resolve the owning call/user. Prefer client_state.callId (exact), then
        // fall back to the Telnyx call-control id.
        let call = null;
        const stateCallId = evt.clientState && evt.clientState.callId;
        if (stateCallId && mongoose.Types.ObjectId.isValid(stateCallId)) {
            call = await Call.findById(stateCallId).select("_id user").lean();
        }
        if (!call && evt.callControlId) {
            call = await Call.findOne({
                provider: "telnyx",
                telnyxCallControlId: evt.callControlId
            }).sort({ answeredAt: -1, createdAt: -1 }).select("_id user").lean();
        }
        if (!call) {
            console.warn("Telnyx recording.saved: no matching call:", evt.callControlId);
            audit.logEvent({
                category: "recording",
                action: "RECORDING_CALL_UNMATCHED",
                level: "warn",
                message: "Telnyx recording arrived but no matching call was found",
                details: { callControlId: evt.callControlId }
            });
            return;
        }

        const format = evt.recordingFormat || (url.toLowerCase().includes(".mp3") ? "mp3" : "wav");
        await recordingService.downloadAndSaveRecording({
            url,
            callId: call._id.toString(),
            userId: call.user.toString(),
            format,
            recordingId: evt.recordingId || "",
            source: "telnyx"
        });

        audit.logEvent({
            user: call.user.toString(),
            call: call._id,
            category: "recording",
            action: "RECORDING_SAVED",
            level: "info",
            message: "Telnyx native recording saved privately to the account",
            details: { format, source: "telnyx", callControlId: evt.callControlId }
        });
    } catch (err) {
        console.error("Telnyx recording save error:", err.message);
        audit.logEvent({
            category: "recording",
            action: "RECORDING_SAVE_ERROR",
            level: "error",
            message: "Could not save Telnyx recording: " + err.message,
            details: { callControlId: evt && evt.callControlId }
        });
    }
};

// ==========================================
// Optional Telnyx SMS follow-up for orders / "send me details"
// Only active after TELNYX_SMS_ENABLED=true AND a Telnyx Messaging Profile is
// attached to TELNYX_PHONE_NUMBER. Never claims to send SMS when unconfigured.
// ==========================================

const maybeSendDetailsSms = async (customerText, aiReply, call) => {
    if (!telnyx.hasMessaging() || !call || !call.phoneNumber) return;
    // Inbound callers' `phoneNumber` is our own DID; never SMS ourselves or
    // let transcript text redirect the SMS to an attacker-chosen number.
    if (call.direction === "inbound") return;
    if (call.smsSentTo && call.smsSentTo === call.phoneNumber) return;
    const lower = String(customerText || "").toLowerCase();
    const wantsDetails = /\b(send|text|sms|message|bhej|bhejo|bhejna|details|information|address|order|book|confirm)\b/i.test(lower);
    if (!wantsDetails) return;

    const to = telnyx.formatE164(call.phoneNumber);
    const body = String(aiReply || "").trim().slice(0, 420);
    if (!to || !body) return;

    // Reserve against the global USD cap + dedicated SMS daily allowance first.
    const guard = await spendGuard.authorizeSms({ userId: call.user, callId: call._id, to });
    if (!guard.allowed) {
        if (guard.code !== "SMS_DUPLICATE") {
            await audit.logEvent({
                user: call.user,
                call: call._id,
                category: "billing",
                action: "SMS_CAP_BLOCKED",
                level: "warn",
                message: "Details SMS blocked by spending guard",
                details: { callControlId: call.telnyxCallControlId, code: guard.code }
            });
        }
        return;
    }

    try {
        await telnyx.sendSms(to, body);
        await Call.findByIdAndUpdate(call._id, { smsSentTo: to, smsBody: body });
        await spendGuard.settleSms(guard.smsKey, true);
        await audit.logEvent({
            user: call.user,
            category: "call",
            action: "ORDER_DETAILS_SMS_SENT",
            level: "info",
            message: "Sent call details by Telnyx SMS to " + to,
            details: { callId: String(call._id), to }
        });
    } catch (err) {
        await spendGuard.settleSms(guard.smsKey, false);
        console.error("Telnyx order details SMS error:", err.message);
    }
};

// ==========================================
// AI turn (called from the WebSocket after STT)
// ==========================================

const processTurn = async (text, ctx) => {
    try {
        if (isEnded(ctx)) return;
        const { callId, callControlId, userId, role, voice, agentId } = ctx;

        // End-of-call detection, plus a guard against looping clarification
        // questions when the line is noisy or the customer cannot be heard.
        const lower = (text || "").toLowerCase();
        const call = await Call.findById(callId);
        if (!call) return;

        const previousTranscript = call.transcript || "";
        // Count clarification phrases only in CUSTOMER lines. Counting the AI's
        // own "I didn't catch that" lines previously triggered a forced goodbye
        // after 3 AI clarifications regardless of what the customer said.
        const customerLines = previousTranscript
            .split(/\n\s*Customer:\s*\n/i)
            .slice(1)
            .map((segment) => segment.split(/\n\s*AI:\s*\n/i)[0])
            .join("\n");
        const repeatedClarifications = (
            customerLines.match(
                /trouble (?:hearing|with the connection)|didn'?t catch|missed that|having a little trouble|might still be a little unclear/gi
            ) || []
        ).length >= 3;
        const shouldEnd = END_WORDS_RE.test(lower) || repeatedClarifications;

        if (shouldEnd) {
            ctx.ended = true;
            const aiStartedAt = Date.now();
            const goodbye = repeatedClarifications
                ? "It seems the line is not clear enough to continue. Thank you for calling, goodbye."
                : await generateAIResponse(
                    text, role, userId, null, previousTranscript, "call", agentId
                );
            console.log("Telnyx AI timing (goodbye):", { callId, aiMs: Date.now() - aiStartedAt });

            const updatedTranscript = previousTranscript + `\n\nCustomer:\n${text}\n\nAI:\n${goodbye}\n\n`;
            const durationBase = call.answeredAt ? new Date(call.answeredAt) : new Date(call.startedAt);
            const duration = Math.max(0, Math.round((Date.now() - durationBase.getTime()) / 1000));

            await Call.findByIdAndUpdate(callId, {
                transcript: updatedTranscript,
                customerMessage: text,
                aiReply: goodbye,
                status: "completed",
                endedAt: new Date(),
                duration
            });

            finalizeCallInsights(callId, updatedTranscript, ctx.companyName, role);

            markSpeaking(ctx, goodbye);
            try {
                await telnyx.sendSpeak(callControlId, goodbye, voice);
            } catch (speakErr) {
                ctx.speakingUntil = 0;
                console.error("Telnyx goodbye speak error:", speakErr.message);
            }
            setTimeout(() => telnyx.sendHangup(callControlId).catch(() => {}), goodbye.length * 80 + 1500);

            // ctx is stored by generated stream id; remove by value, not by a
            // non-existent ctx.streamId field.
            for (const [key, value] of activeCalls.entries()) {
                if (value === ctx || String(value.callId) === String(callId)) activeCalls.delete(key);
            }

        } else {
            const aiStartedAt = Date.now();
            const aiReply = await generateAIResponse(
                text, role, userId, null, previousTranscript, "call", agentId
            );
            const aiMs = Date.now() - aiStartedAt;

            const updatedTranscript = previousTranscript + `\n\nCustomer:\n${text}\n\nAI:\n${aiReply}\n\n`;
            const durationBase = call.answeredAt ? new Date(call.answeredAt) : new Date(call.startedAt);
            const duration = Math.max(0, Math.round((Date.now() - durationBase.getTime()) / 1000));

            await Call.findByIdAndUpdate(callId, {
                transcript: updatedTranscript,
                customerMessage: text,
                aiReply,
                duration
            });

            // Mute only while the TTS request is in flight; call.speak.ended
            // clears it as soon as audio finishes. Set the fallback BEFORE the
            // HTTP call — calling markSpeaking afterwards could overwrite an
            // early speak.ended and add seconds of dead air.
            markSpeaking(ctx, aiReply);
            const speakStartedAt = Date.now();
            try {
                await telnyx.sendSpeak(callControlId, aiReply, voice);
            } catch (speakErr) {
                ctx.speakingUntil = 0;
                throw speakErr;
            }
            await maybeSendDetailsSms(text, aiReply, call);
            console.log("Telnyx AI timing:", {
                callId, aiMs, speakApiMs: Date.now() - speakStartedAt,
                totalTurnMs: Date.now() - aiStartedAt, voice
            });
        }

    } catch (err) {
        console.error("Telnyx processTurn error:", err.message);
        audit.logEvent({
            category: "call",
            action: "CALL_TURN_ERROR",
            level: "error",
            message: "AI turn failed: " + err.message,
            details: { callControlId: ctx && ctx.callControlId, callId: ctx && ctx.callId }
        });
    }
};

module.exports = {
    activeCalls,
    reconcileStaleCalls,
    isSpeaking,
    isEnded,
    startCall,
    voicePreview,
    voiceSample,
    getVoices,
    callStatus,
    spendStatus: async (req, res) => {
        try {
            return res.json({ success: true, data: await spendGuard.getStatus(req.user.id) });
        } catch (err) {
            console.error("Spend status error:", err.message);
            return res.status(500).json({ success: false, message: "Could not load spending status" });
        }
    },
    webhook,
    onAnswered,
    onHangup,
    processTurn
};