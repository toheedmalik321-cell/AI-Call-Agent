// =============================================================================
// spendGuard.js - Hard USD cap on real Telnyx spend
//
// Telnyx bills international (+92 Pakistan mobile) termination at the real
// per-minute rate (~$0.059/min), while CDR `rate`/`cost` fields can read
// $0.002/min. Plan minute quotas alone therefore do NOT protect the balance.
//
// Money safety design (fail CLOSED everywhere):
//  1. Every billable Telnyx action (outbound dial, preview dial, inbound call,
//     SMS follow-up) reserves its worst-case USD cost in MongoDB BEFORE the
//     provider action. All 4 counters (global day/month + user day/month) use
//     single-document conditional updates, so concurrent dials cannot overdraft.
//  2. A persistent per-call deadline in MongoDB backs up in-process timers, so
//     a Render restart / cold start / lost webhook can never leave a call
//     billing past the hard max duration.
//  3. Settlement NEVER clamps actual cost below real billed seconds, and
//     unconfirmed reservations are NEVER blanket-refunded. A background
//     watchdog reads Telnyx's authoritative call state / billed duration.
//  4. Any overrun or repeated hangup failure trips a persistent kill switch
//     that immediately blocks all new billable actions until an operator
//     investigates and clears it.
// =============================================================================

const SpendGuard = require("../models/spendGuard");
const audit = require("./auditService");

const round6 = (n) => Math.round(n * 1e6) / 1e6;

const numEnv = (name, fallback, min = 0) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= min ? v : fallback;
};

const config = () => ({
    enabled: String(process.env.TELNYX_OUTBOUND_ENABLED || "true").toLowerCase() !== "false",
    // Display mode (per owner request): daily/monthly USD caps removed by default.
    // Safety still enforced: destination allowlist, per-call 300s hard max,
    // Telnyx CDR reconciliation, and automatic kill switch on overrun/hangup failure.
    // Set SPEND_ENFORCE_USD_CAPS=true to re-enable USD caps (used by tests / future).
    globalDaily: String(process.env.SPEND_ENFORCE_USD_CAPS || "false").toLowerCase() === "true"
        ? numEnv("SPEND_CAP_GLOBAL_DAILY_USD", 999999) : 999999,
    globalMonthly: String(process.env.SPEND_ENFORCE_USD_CAPS || "false").toLowerCase() === "true"
        ? numEnv("SPEND_CAP_GLOBAL_MONTHLY_USD", 999999) : 999999,
    userDaily: String(process.env.SPEND_ENFORCE_USD_CAPS || "false").toLowerCase() === "true"
        ? numEnv("SPEND_CAP_USER_DAILY_USD", 999999) : 999999,
    userMonthly: String(process.env.SPEND_ENFORCE_USD_CAPS || "false").toLowerCase() === "true"
        ? numEnv("SPEND_CAP_USER_MONTHLY_USD", 999999) : 999999,
    // Rate floors: an accidental "0" or the misleading $0.002 CDR rate must
    // never disable the reserve.
    pkRate: numEnv("SPEND_RATE_PK_MOBILE_USD_PER_MIN", 0.059, 0.02),
    intlRate: numEnv("SPEND_RATE_INTERNATIONAL_USD_PER_MIN", 0.25, 0.05),
    usRate: numEnv("SPEND_RATE_US_USD_PER_MIN", 0.015, 0.01),
    inboundRate: numEnv("SPEND_RATE_INBOUND_USD_PER_MIN", 0.059, 0.02),
    rateSafety: Math.max(1, numEnv("SPEND_RATE_SAFETY_MULTIPLIER", 1.25, 1)),
    capSmsDaily: numEnv("SPEND_CAP_SMS_DAILY_USD", 0.5),
    smsReserveUsd: numEnv("SPEND_SMS_RESERVE_USD", 0.05, 0.01),
    smsCostUsd: numEnv("SPEND_SMS_COST_USD", 0.02, 0.005),
    // Default allowlist blocks premium-rate / unexpected destinations.
    // Set to an empty string explicitly to allow all destinations.
    allowedPrefixes: (process.env.SPEND_ALLOWED_PREFIXES !== undefined
        ? process.env.SPEND_ALLOWED_PREFIXES
        : "+92,+1")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
    maxCallSeconds: Math.max(30, Math.floor(numEnv("SPEND_MAX_CALL_SECONDS", 300))),
    previewSeconds: Math.max(10, Math.floor(numEnv("SPEND_PREVIEW_MAX_SECONDS", 30)))
});

const KILL_KEY = "g:kill";

const capForKey = (key, cfg) => {
    if (key === KILL_KEY) return 0;
    if (key.includes(":month:")) {
        return key.startsWith("g:") ? cfg.globalMonthly : cfg.userMonthly;
    }
    return key.startsWith("g:") ? cfg.globalDaily : cfg.userDaily;
};

const periodKeys = (userId, prefix = "") => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const month = now.toISOString().slice(0, 7);
    const uid = String(userId || "anonymous");
    return [
        `${prefix}g:day:${day}`,
        `${prefix}g:month:${month}`,
        `${prefix}u:${uid}:day:${day}`,
        `${prefix}u:${uid}:month:${month}`
    ];
};

// Conservative per-minute rating: never trust the low CDR metadata rate.
const rateForDestination = (to, cfg, direction = "outbound") => {
    if (direction === "inbound") return cfg.inboundRate;
    const num = String(to || "").replace(/[^\d+]/g, "");
    if (num.startsWith("+92")) return cfg.pkRate;
    if (/^\+1\d{10}$/.test(num)) return cfg.usRate;
    return cfg.intlRate;
};

const isDestinationAllowed = (to, cfg) => {
    const prefixes = cfg.allowedPrefixes || [];
    if (!prefixes.length) return true;
    const num = String(to || "").replace(/[^\d+]/g, "");
    return prefixes.some((p) => num.startsWith(p));
};

// Persistent kill switch (in addition to the env var), so an overrun or
// repeated hangup failure stops spending across all processes immediately.
const isKillSwitchActive = async (cfg = config()) => {
    if (!cfg.enabled) return true;
    try {
        const flag = await SpendGuard.findOne({ type: "counter", key: KILL_KEY, spentUsd: { $gt: 0 } })
            .select("_id")
            .lean();
        return Boolean(flag);
    } catch (err) {
        console.error("[spendGuard] kill-switch check error (failing closed):", err.message);
        return true;
    }
};

const tripKillSwitch = async (reason, details = {}) => {
    try {
        await SpendGuard.updateOne(
            { type: "counter", key: KILL_KEY },
            { $set: { type: "counter", key: KILL_KEY, spentUsd: 1, updatedAt: new Date() } },
            { upsert: true }
        );
    } catch (err) {
        console.error("[spendGuard] tripKillSwitch error:", err.message);
    }
    await audit.logEvent({
        category: "billing",
        action: "SPEND_KILL_SWITCH_TRIPPED",
        level: "error",
        message: "Outbound/inbound Telnyx spending halted automatically: " + reason,
        details
    });
};

const clearKillSwitch = async () => {
    await SpendGuard.deleteOne({ type: "counter", key: KILL_KEY });
};

// Idempotently ensure the counter document exists before the atomic cap check.
const ensureCounter = async (key) => {
    try {
        await SpendGuard.updateOne(
            { type: "counter", key },
            { $setOnInsert: { type: "counter", key, reservedUsd: 0, spentUsd: 0 } },
            { upsert: true }
        );
    } catch (err) {
        if (err && err.code !== 11000) throw err;
    }
};

// Single-document atomic conditional increment: never overdrafts or leaks.
const reserveCounter = async (key, amount, cfg) => {
    await ensureCounter(key);
    const cap = capForKey(key, cfg);
    const doc = await SpendGuard.findOneAndUpdate(
        {
            type: "counter",
            key,
            $expr: { $lte: [{ $add: ["$reservedUsd", amount] }, cap + 1e-9] }
        },
        { $inc: { reservedUsd: amount }, $set: { updatedAt: new Date() } },
        { returnDocument: "after" }
    );
    return Boolean(doc);
};

const refundCounter = async (key, amount, actual = 0, extraReserve = 0) => {
    if (!amount && !actual && !extraReserve) return;
    await SpendGuard.updateOne(
        { type: "counter", key },
        {
            $inc: { reservedUsd: -amount + extraReserve, spentUsd: actual },
            $set: { updatedAt: new Date() }
        }
    ).catch(() => {});
};

const deny = async (userId, action, message, code, details) => {
    await audit.logEvent({
        user: userId || null,
        category: "billing",
        action,
        level: "warn",
        message,
        details
    });
    return { allowed: false, code, message };
};

/**
 * Authorize one billable Telnyx call (outbound, preview or inbound).
 * Returns { allowed, token, estimateUsd, ratePerMin, maxSeconds, keys }.
 * On ANY failure (cap, allowlist, DB error, kill switch) no call is placed.
 */
const authorizeCall = async ({
    userId,
    to,
    preview = false,
    direction = "outbound",
    callControlId = null,
    keyPrefix = ""
}) => {
    const cfg = config();
    if (await isKillSwitchActive(cfg)) {
        return deny(
            userId,
            "OUTBOUND_DISABLED",
            "Outbound calls are temporarily disabled. Please try again later.",
            "OUTBOUND_DISABLED",
            { direction, to }
        );
    }

    if (direction !== "inbound" && !isDestinationAllowed(to, cfg)) {
        return deny(
            userId,
            "SPEND_DESTINATION_BLOCKED",
            "Calling this destination is not enabled. Please contact support.",
            "DESTINATION_NOT_ALLOWED",
            { to, allowedPrefixes: cfg.allowedPrefixes, direction, preview }
        );
    }

    // Inbound answer webhooks can be replayed; keep a single reservation.
    if (callControlId) {
        const existing = await SpendGuard.findOne({
            type: "reservation",
            kind: { $in: ["call", null] }, // include pre-v2 reservations without `kind`
            callControlId
        }).select("_id maxSeconds ratePerMin estimateUsd").lean();
        if (existing) {
            return {
                allowed: true,
                already: true,
                token: existing._id.toString(),
                estimateUsd: existing.estimateUsd,
                ratePerMin: existing.ratePerMin,
                maxSeconds: existing.maxSeconds
            };
        }
    }

    const maxSeconds = preview ? cfg.previewSeconds : cfg.maxCallSeconds;
    const ratePerMin = rateForDestination(to, cfg, direction);
    const estimateUsd = round6((ratePerMin * cfg.rateSafety * maxSeconds) / 60);
    // Inbound calls cannot be attributed to a dialing user, so only global
    // caps apply; outbound/preview also enforce per-user caps.
    const keys = direction === "inbound"
        ? periodKeys(userId, keyPrefix).slice(0, 2)
        : periodKeys(userId, keyPrefix);

    const reservedKeys = [];
    for (const key of keys) {
        let ok = false;
        try {
            ok = await reserveCounter(key, estimateUsd, cfg);
        } catch (err) {
            console.error("[spendGuard] counter error:", err.message);
            ok = false;
        }
        if (!ok) {
            for (const held of reservedKeys) await refundCounter(held, estimateUsd);
            const cap = capForKey(key, cfg);
            return deny(
                userId,
                "SPEND_CAP_BLOCKED",
                "Outbound calling is paused because the spending limit was reached. Please try again later.",
                "SPEND_CAP_REACHED",
                { period: key, estimateUsd, ratePerMin, capUsd: cap, direction, preview }
            );
        }
        reservedKeys.push(key);
    }

    // Fail closed: if creating the reservation fails, release every counter.
    let receipt;
    try {
        receipt = await SpendGuard.create({
            type: "reservation",
            kind: "call",
            userId: userId || null,
            callControlId: callControlId || undefined,
            direction,
            estimateUsd,
            ratePerMin,
            reserveMultiplier: cfg.rateSafety,
            maxSeconds,
            hardHangupAt: callControlId ? new Date(Date.now() + maxSeconds * 1000) : null,
            keys
        });
    } catch (err) {
        console.error("[spendGuard] reservation error:", err.message);
        for (const key of keys) await refundCounter(key, estimateUsd);
        return deny(
            userId,
            "SPEND_UNAVAILABLE",
            "Outbound calling is temporarily unavailable. Please try again.",
            "SPEND_UNAVAILABLE",
            { direction, to }
        );
    }

    return {
        allowed: true,
        token: receipt._id.toString(),
        estimateUsd,
        ratePerMin,
        maxSeconds,
        keys
    };
};

// Bind an outbound/preview reservation to Telnyx's call_control_id + deadline.
const attachCallControl = async (token, callControlId, { userId = null, direction = "outbound", maxSeconds = 0 } = {}) => {
    if (!token || !callControlId) return;
    try {
        await SpendGuard.updateOne(
            { _id: token, type: "reservation" },
            {
                $set: {
                    callControlId,
                    direction,
                    ...(userId ? { userId } : {}),
                    ...(maxSeconds
                        ? { hardHangupAt: new Date(Date.now() + maxSeconds * 1000) }
                        : {})
                }
            }
        );
    } catch (err) {
        console.error("[spendGuard] attach error:", err.message);
    }
};

// Release full estimate (dial failed before a call control id existed).
const releaseByToken = async (token) => {
    if (!token) return;
    const doc = await SpendGuard.findOneAndDelete({
        _id: token,
        type: "reservation",
        callControlId: { $exists: false }
    }).catch(() => null);
    if (!doc) return;
    for (const key of doc.keys) await refundCounter(key, doc.estimateUsd);
};

// Replace the estimate with actual billed seconds. NEVER under-record actual
// spend: any overrun beyond the reserve trips the persistent kill switch.
const settleByCallControl = async (callControlId, answeredSeconds = 0) => {
    if (!callControlId) return;
    const doc = await SpendGuard.findOneAndUpdate(
        { type: "reservation", kind: { $in: ["call", null] }, callControlId, settledAt: null },
        { $set: { settledAt: new Date() } },
        { returnDocument: "before" }
    ).catch((err) => {
        console.error("[spendGuard] settle lookup error:", err.message);
        return null;
    });
    if (!doc || !doc.ratePerMin) return;

    const sec = Math.max(0, Number(answeredSeconds) || 0);
    const actual = round6((sec / 60) * doc.ratePerMin);
    const refund = round6(Math.max(0, doc.estimateUsd - actual));
    const overrun = round6(Math.max(0, actual - doc.estimateUsd));
    for (const key of doc.keys) await refundCounter(key, refund, actual, overrun);

    await SpendGuard.updateOne(
        { _id: doc._id },
        { $set: { actualUsd: actual, overrunUsd: overrun } }
    ).catch(() => {});

    if (overrun > 0) {
        await tripKillSwitch("call billed above reserved cap", {
            callControlId,
            estimateUsd: doc.estimateUsd,
            actualUsd: actual,
            overrunUsd: overrun,
            answeredSeconds: sec
        });
    }
};

// Persistent hard deadline for outbound, preview AND inbound calls.
// `extend` is used once on call.answered so the limit starts from answer time.
const setDeadline = async (callControlId, seconds, { userId = null, direction = "outbound", extend = false } = {}) => {
    if (!callControlId || !seconds) return;
    const hardHangupAt = new Date(Date.now() + seconds * 1000);
    const filter = { callControlId };
    if (extend) filter.deadlineExtended = { $ne: true };
    else filter.hardHangupAt = null;

    try {
        await SpendGuard.findOneAndUpdate(
            filter,
            {
                $set: {
                    hardHangupAt,
                    deadlineExtended: Boolean(extend),
                    direction,
                    ...(userId ? { userId } : {})
                },
                $setOnInsert: { type: "deadline", callControlId, hungUpAt: null, hangupAttempts: 0 }
            },
            { upsert: true }
        );
    } catch (err) {
        // Duplicate key means another process won the race; any other DB error
        // must propagate so callers can fail closed and hang the call up.
        if (err && err.code !== 11000) {
            console.error("[spendGuard] setDeadline error:", err.message);
            throw err;
        }
    }
};

const markHungUp = async (callControlId) => {
    if (!callControlId) return;
    await SpendGuard.updateOne(
        { callControlId, hungUpAt: null },
        { $set: { hungUpAt: new Date(), nextRetryAt: null } }
    ).catch(() => {});
};

// Restart-safe backstop: sweeps expired deadlines and forces Telnyx hangup.
// Called on boot and every 30s; works across restarts and multiple instances.
const enforceDeadlines = async (sendHangupFn) => {
    if (typeof sendHangupFn !== "function") return;
    try {
        const now = new Date();
        const due = await SpendGuard.find({
            type: { $in: ["reservation", "deadline"] },
            kind: { $in: ["call", null] },
            callControlId: { $exists: true, $ne: "" },
            hardHangupAt: { $lte: now },
            hungUpAt: null,
            $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }]
        })
            .limit(100)
            .lean();

        for (const doc of due) {
            let sent = true;
            try {
                await sendHangupFn(doc.callControlId);
            } catch (err) {
                sent = false;
                console.error("[spendGuard] deadline hangup error:", err.message);
            }
            if (!sent) {
                const attempts = (doc.hangupAttempts || 0) + 1;
                await SpendGuard.updateOne(
                    { _id: doc._id },
                    { $set: { nextRetryAt: new Date(Date.now() + 60 * 1000) }, $inc: { hangupAttempts: 1 } }
                ).catch(() => {});
                if (attempts >= 3) {
                    await tripKillSwitch("could not hang up call past hard duration", {
                        callControlId: doc.callControlId,
                        hangupAttempts: attempts
                    });
                }
                continue;
            }

            await markHungUp(doc.callControlId);
            // Never assume the call answered: verifyUnsettled() reconciles the
            // real billed duration from Telnyx before releasing the reserve.
            await audit.logEvent({
                category: "billing",
                action: "CALL_MAX_DURATION_HANGUP",
                level: "warn",
                message: `Auto-hung up call after persistent ${doc.maxSeconds || config().maxCallSeconds}s deadline`,
                details: { callControlId: doc.callControlId, direction: doc.direction || "outbound" }
            });
        }
    } catch (err) {
        console.error("[spendGuard] deadline sweep error:", err.message);
    }
};

// Authoritative reconciliation for any unsettled call reservation using
// Telnyx's own call state and billed duration. Runs on boot + every 2 min so
// lost/duplicate webhooks can never leak cap budget or under-record spend.
const verifyUnsettled = async ({
    sendHangupFn,
    getCallDetailsFn,
    getBilledSecondsFn,
    endedStates
}) => {
    if (typeof getCallDetailsFn !== "function") return;
    try {
        const cutoff = new Date(Date.now() - 2 * 60 * 1000);
        const recentVerify = new Date(Date.now() - 2 * 60 * 1000);
        const pending = await SpendGuard.find({
            type: "reservation",
            kind: { $in: ["call", null] },
            settledAt: null,
            callControlId: { $exists: true, $ne: "" },
            createdAt: { $lt: cutoff },
            $or: [{ lastVerifiedAt: null }, { lastVerifiedAt: { $lt: recentVerify } }]
        })
            .limit(50)
            .lean();

        for (const doc of pending) {
            const details = await getCallDetailsFn(doc.callControlId);
            if (!details) {
                // Provider API unavailable: keep the reserve held (fail closed).
                await SpendGuard.updateOne(
                    { _id: doc._id },
                    { $set: { lastVerifiedAt: new Date(), providerState: "unknown" } }
                ).catch(() => {});
                continue;
            }

            const state = String(details.call_state || details.state || "").toLowerCase();
            const ended = (endedStates || new Set(["ended", "completed", "failed", "busy", "no-answer", "canceled", "cancelled", "rejected"]))
                .has(state);

            if (ended) {
                const billedSec = getBilledSecondsFn
                    ? getBilledSecondsFn(details)
                    : null;
                // Never assume 0 billed seconds: if the provider gave no
                // duration and we did not force the hangup, keep the reserve
                // held rather than releasing cap budget on a guess.
                if (billedSec == null && !doc.hungUpAt) {
                    await SpendGuard.updateOne(
                        { _id: doc._id },
                        { $set: { lastVerifiedAt: new Date(), providerState: state } }
                    ).catch(() => {});
                    continue;
                }
                // Conservative if we forced the hangup but provider omitted
                // duration: charge the full hard limit, never zero.
                const seconds = billedSec != null
                    ? billedSec
                    : (doc.maxSeconds || config().maxCallSeconds);
                await markHungUp(doc.callControlId);
                await settleByCallControl(doc.callControlId, seconds);
                await audit.logEvent({
                    category: "billing",
                    action: "CALL_CDR_RECONCILED",
                    level: "info",
                    message: `Reconciled call ${doc.callControlId} from Telnyx state (${state}, ${seconds}s)`,
                    details: { callControlId: doc.callControlId, providerState: state, billedSeconds: seconds }
                });
            } else {
                // Still active: refresh deadline and keep reserve held.
                await SpendGuard.updateOne(
                    { _id: doc._id },
                    { $set: { lastVerifiedAt: new Date(), providerState: state } }
                ).catch(() => {});
                if (typeof sendHangupFn === "function" &&
                    doc.hardHangupAt && new Date(doc.hardHangupAt) <= new Date() && !doc.hungUpAt) {
                    await sendHangupFn(doc.callControlId).catch((err) =>
                        console.error("[spendGuard] verify hangup error:", err.message)
                    );
                }
            }
        }
    } catch (err) {
        console.error("[spendGuard] verifyUnsettled error:", err.message);
    }
};

// One SMS follow-up per call, gated by a conservative USD reserve and daily
// SMS allowance. Never sends to an arbitrary transcript-derived number.
const authorizeSms = async ({ userId, callId, to }) => {
    const cfg = config();
    if (await isKillSwitchActive(cfg)) return { allowed: false, code: "OUTBOUND_DISABLED" };
    if (!isDestinationAllowed(to, cfg)) {
        return deny(userId, "SPEND_DESTINATION_BLOCKED", "SMS destination not allowed",
            "SPEND_DESTINATION_BLOCKED", { to, allowedPrefixes: cfg.allowedPrefixes });
    }
    const smsKey = String(callId) + ":sms";
    const existing = await SpendGuard.findOne({ type: "reservation", kind: "sms", smsKey })
        .select("_id")
        .lean();
    if (existing) return { allowed: false, code: "SMS_DUPLICATE" };

    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const month = now.toISOString().slice(0, 7);
    const smsDayKey = "g:sms:day:" + day;
    const keys = [smsDayKey, "g:day:" + day, "g:month:" + month];
    const caps = { ...cfg, globalDaily: Math.min(cfg.globalDaily, cfg.capSmsDaily) };

    // Also enforce the dedicated SMS daily cap in its own counter.
    let ok = false;
    try {
        ok = await reserveCounter(smsDayKey, cfg.smsReserveUsd, caps);
    } catch (err) {
        console.error("[spendGuard] sms counter error:", err.message);
        return { allowed: false, code: "SPEND_UNAVAILABLE" };
    }
    if (!ok) {
        return deny(userId, "SPEND_CAP_BLOCKED", "SMS daily limit reached",
            "SPEND_CAP_REACHED", { period: smsDayKey, capUsd: cfg.capSmsDaily });
    }

    const reserved = [smsDayKey];
    for (const key of keys.slice(1)) {
        let good = false;
        try {
            good = await reserveCounter(key, cfg.smsReserveUsd, cfg);
        } catch (err) {
            console.error("[spendGuard] sms global counter error:", err.message);
        }
        if (!good) {
            for (const held of reserved) await refundCounter(held, cfg.smsReserveUsd);
            return deny(userId, "SPEND_CAP_BLOCKED", "Spending limit reached",
                "SPEND_CAP_REACHED", { period: key, estimateUsd: cfg.smsReserveUsd });
        }
        reserved.push(key);
    }

    try {
        await SpendGuard.create({
            type: "reservation",
            kind: "sms",
            userId: userId || null,
            smsKey,
            estimateUsd: cfg.smsReserveUsd,
            ratePerMin: 0,
            keys
        });
    } catch (err) {
        console.error("[spendGuard] sms reservation error:", err.message);
        for (const key of keys) await refundCounter(key, cfg.smsReserveUsd);
        return { allowed: false, code: "SPEND_UNAVAILABLE" };
    }
    return { allowed: true, smsKey };
};

const settleSms = async (smsKey, success = true) => {
    if (!smsKey) return;
    const doc = await SpendGuard.findOneAndDelete({ type: "reservation", kind: "sms", smsKey })
        .catch(() => null);
    if (!doc) return;
    const actual = success ? config().smsCostUsd : 0;
    const refund = round6(Math.max(0, doc.estimateUsd - actual));
    for (const key of doc.keys) await refundCounter(key, refund, actual);
};

// Only unattached (failed-dial) reservations older than 20 min can be safely
// refunded. Attached calls are handled exclusively by verifyUnsettled(), which
// confirms with Telnyx before releasing any reserve.
const settleExpired = async () => {
    try {
        const cutoff = new Date(Date.now() - 20 * 60 * 1000);
        const expired = await SpendGuard.find({
            type: "reservation",
            kind: { $in: ["call", null] },
            settledAt: null,
            callControlId: { $exists: false },
            createdAt: { $lt: cutoff }
        }).limit(200).lean();
        for (const doc of expired) {
            await releaseByToken(doc._id.toString());
        }
        await SpendGuard.deleteMany({
            type: { $in: ["reservation", "deadline"] },
            $or: [
                { settledAt: { $lt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) } },
                { hungUpAt: { $lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } }
            ]
        }).catch(() => {});
    } catch (err) {
        console.error("[spendGuard] sweep error:", err.message);
    }
};

// Read-only status for the UI / operator verification (no secrets).
const getStatus = async (userId) => {
    const cfg = config();
    const keys = periodKeys(userId);
    const docs = await SpendGuard.find({ type: "counter", key: { $in: keys } })
        .select("key reservedUsd spentUsd")
        .lean();
    const byKey = Object.fromEntries(docs.map((d) => [d.key, d]));
    const summary = (key) => ({
        capUsd: capForKey(key, cfg),
        reservedUsd: round6((byKey[key] && byKey[key].reservedUsd) || 0),
        spentUsd: round6((byKey[key] && byKey[key].spentUsd) || 0)
    });
    return {
        enabled: cfg.enabled,
        killSwitch: await isKillSwitchActive(cfg),
        maxCallSeconds: cfg.maxCallSeconds,
        allowedPrefixes: cfg.allowedPrefixes,
        globalDay: summary(keys[0]),
        globalMonth: summary(keys[1]),
        userDay: summary(keys[2]),
        userMonth: summary(keys[3])
    };
};

const GUARD_SWEEP_MS = 30 * 1000;
const VERIFY_SWEEP_MS = 2 * 60 * 1000;
setInterval(() => settleExpired(), 10 * 60 * 1000).unref();

module.exports = {
    config,
    rateForDestination,
    isDestinationAllowed,
    isKillSwitchActive,
    tripKillSwitch,
    clearKillSwitch,
    authorizeCall,
    authorizeSms,
    settleSms,
    attachCallControl,
    releaseByToken,
    settleByCallControl,
    setDeadline,
    markHungUp,
    enforceDeadlines,
    verifyUnsettled,
    settleExpired,
    getStatus,
    periodKeys,
    GUARD_SWEEP_MS,
    VERIFY_SWEEP_MS
};
