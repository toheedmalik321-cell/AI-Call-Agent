// =============================================================================
// spendGuard.js - Hard USD cap on real Telnyx outbound calls
//
// Telnyx bills international (+92 Pakistan mobile) termination at the real
// per-minute rate (~$0.059/min), while CDR `rate`/`cost` fields can read
// $0.002/min. Plan minute quotas alone therefore do NOT protect the balance.
//
// Every outbound dial reserves the full worst-case cost (max call duration ×
// conservative rate) across 4 MongoDB counters (global day/month + user
// day/month) BEFORE calling Telnyx. On hangup the estimate is replaced with
// actual answered seconds, refunding the unused portion. Counters live in
// MongoDB so caps survive Render restarts/cold starts and multi-instance runs.
// =============================================================================

const SpendGuard = require("../models/spendGuard");
const audit = require("./auditService");

const round6 = (n) => Math.round(n * 1e6) / 1e6;

const numEnv = (name, fallback) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
};

const config = () => ({
    enabled: String(process.env.TELNYX_OUTBOUND_ENABLED || "true").toLowerCase() !== "false",
    globalDaily: numEnv("SPEND_CAP_GLOBAL_DAILY_USD", 2),
    globalMonthly: numEnv("SPEND_CAP_GLOBAL_MONTHLY_USD", 10),
    userDaily: numEnv("SPEND_CAP_USER_DAILY_USD", 1),
    userMonthly: numEnv("SPEND_CAP_USER_MONTHLY_USD", 5),
    pkRate: numEnv("SPEND_RATE_PK_MOBILE_USD_PER_MIN", 0.059),
    intlRate: numEnv("SPEND_RATE_INTERNATIONAL_USD_PER_MIN", 0.059),
    usRate: numEnv("SPEND_RATE_US_USD_PER_MIN", 0.015),
    maxCallSeconds: Math.max(30, Math.floor(numEnv("SPEND_MAX_CALL_SECONDS", 300))),
    previewSeconds: Math.max(10, Math.floor(numEnv("SPEND_PREVIEW_MAX_SECONDS", 30)))
});

const capForKey = (key, cfg) => {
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
const rateForDestination = (to, cfg) => {
    const num = String(to || "").replace(/[^\d+]/g, "");
    if (/^\+92\d{9,10}$/.test(num) || num.startsWith("+92")) return cfg.pkRate;
    if (/^\+1\d{10}$/.test(num)) return cfg.usRate;
    return cfg.intlRate;
};

// Atomically increment a counter and roll back if the cap would be exceeded.
const reserveCounter = async (key, amount) => {
    let doc;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            doc = await SpendGuard.findOneAndUpdate(
                { type: "counter", key },
                {
                    $inc: { reservedUsd: amount },
                    $setOnInsert: { type: "counter", key, spentUsd: 0 },
                    $set: { updatedAt: new Date() }
                },
                { upsert: true, returnDocument: "after" }
            );
            break;
        } catch (err) {
            if (err && err.code === 11000 && attempt < 2) continue; // upsert race
            throw err;
        }
    }
    const cap = capForKey(key, config());
    if (doc.reservedUsd > cap + 1e-9) {
        await SpendGuard.updateOne({ _id: doc._id }, { $inc: { reservedUsd: -amount } });
        return false;
    }
    return true;
};

const refundCounter = async (key, amount, actual = 0) => {
    if (!amount) return;
    await SpendGuard.updateOne(
        { type: "counter", key },
        {
            $inc: { reservedUsd: -amount, spentUsd: actual },
            $set: { updatedAt: new Date() }
        }
    ).catch(() => {});
};

/**
 * Authorize one outbound dial. Returns { allowed, token, estimateUsd, ratePerMin,
 * maxSeconds, code, message }. On denial, no Telnyx call should be placed.
 */
const authorizeCall = async ({ userId, to, preview = false, keyPrefix = "" }) => {
    const cfg = config();
    if (!cfg.enabled) {
        return {
            allowed: false,
            code: "OUTBOUND_DISABLED",
            message: "Outbound calls are temporarily disabled. Please try again later."
        };
    }

    const maxSeconds = preview ? cfg.previewSeconds : cfg.maxCallSeconds;
    const ratePerMin = rateForDestination(to, cfg);
    const estimateUsd = round6((ratePerMin * maxSeconds) / 60);
    const keys = periodKeys(userId, keyPrefix);

    const reservedKeys = [];
    for (const key of keys) {
        const ok = await reserveCounter(key, estimateUsd).catch((err) => {
            console.error("[spendGuard] counter error:", err.message);
            return false;
        });
        if (!ok) {
            for (const held of reservedKeys) await refundCounter(held, estimateUsd);
            const cap = capForKey(key, cfg);
            await audit.logEvent({
                user: userId || null,
                category: "billing",
                action: "SPEND_CAP_BLOCKED",
                level: "warn",
                message: `Outbound call blocked by USD spend cap (${cap}/period, est. $${estimateUsd})`,
                details: { period: key, estimateUsd, ratePerMin, capUsd: cap, preview }
            });
            return {
                allowed: false,
                code: "SPEND_CAP_REACHED",
                message: "Outbound calling is paused because the spending limit was reached. Please try again later.",
                capUsd: cap,
                estimateUsd
            };
        }
        reservedKeys.push(key);
    }

    const receipt = await SpendGuard.create({
        type: "reservation",
        userId: userId || null,
        estimateUsd,
        ratePerMin,
        keys,
        reservedAt: new Date()
    });

    return { allowed: true, token: receipt._id.toString(), estimateUsd, ratePerMin, maxSeconds, keys };
};

// Bind the reservation receipt to Telnyx's call_control_id once dial succeeds.
const attachCallControl = async (token, callControlId) => {
    if (!token || !callControlId) return;
    await SpendGuard.updateOne(
        { _id: token, type: "reservation" },
        { $set: { callControlId } }
    ).catch((err) => console.error("[spendGuard] attach error:", err.message));
};

// Release full estimate (dial failed before a call control id existed).
const releaseByToken = async (token) => {
    if (!token) return;
    const doc = await SpendGuard.findOneAndDelete({ _id: token, type: "reservation" }).catch(() => null);
    if (!doc) return;
    for (const key of doc.keys) await refundCounter(key, doc.estimateUsd);
};

// Replace the estimate with actual answered seconds (refund the unused part).
const settleByCallControl = async (callControlId, answeredSeconds = 0) => {
    if (!callControlId) return;
    // Atomically claim the reservation so duplicate/replayed hangup webhooks
    // can never refund the same reserve twice.
    const doc = await SpendGuard.findOneAndUpdate(
        { type: "reservation", callControlId, settledAt: null },
        { $set: { settledAt: new Date() } },
        { returnDocument: "before" }
    ).catch((err) => {
        console.error("[spendGuard] settle lookup error:", err.message);
        return null;
    });
    if (!doc) return;

    const sec = Math.max(0, Math.min(Number(answeredSeconds) || 0, (doc.estimateUsd / doc.ratePerMin) * 60));
    const actual = round6((sec / 60) * doc.ratePerMin);
    const refund = round6(Math.max(0, doc.estimateUsd - actual));
    for (const key of doc.keys) await refundCounter(key, refund, actual);
    await SpendGuard.updateOne(
        { _id: doc._id },
        { $set: { actualUsd: actual } }
    ).catch(() => {});
};

// Self-heal: any unsettled reservation older than 20 min cannot still be
// active (hard max call duration is 5 min), so refund its full estimate.
const settleExpired = async () => {
    try {
        const cutoff = new Date(Date.now() - 20 * 60 * 1000);
        const expired = await SpendGuard.find({
            type: "reservation",
            settledAt: null,
            createdAt: { $lt: cutoff }
        }).limit(200).lean();
        for (const doc of expired) {
            await settleByCallControl(doc.callControlId, 0);
            if (!doc.callControlId) await releaseByToken(doc._id.toString());
        }
    } catch (err) {
        console.error("[spendGuard] sweep error:", err.message);
    }
};

setInterval(() => settleExpired(), 10 * 60 * 1000).unref();

module.exports = {
    config,
    rateForDestination,
    authorizeCall,
    attachCallControl,
    releaseByToken,
    settleByCallControl,
    settleExpired,
    periodKeys
};
