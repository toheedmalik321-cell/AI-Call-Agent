// =============================================================================
// telnyxWebhook.js - Verify that a webhook really came from Telnyx
//
// Telnyx signs webhooks with Ed25519. Two headers are sent:
//   telnyx-signature-ed25519 : base64 Ed25519 signature
//   telnyx-timestamp         : unix timestamp (seconds)
//
// The signed payload is:  `${timestamp}|${rawBody}`
// The public key is copied from the Telnyx portal into TELNYX_PUBLIC_KEY
// (base64, 32 bytes). We reject anything older than 5 minutes to stop replay.
//
// If TELNYX_PUBLIC_KEY is missing:
//   - production: fail closed (503)
//   - development: warn and allow so local testing keeps working
// =============================================================================

const crypto = require("crypto");
const audit = require("../services/auditService");

const MAX_SKEW_SECONDS = 5 * 60;
const REPLAY_CACHE_TTL_MS = 10 * 60 * 1000;

// A valid signed event can be re-posted within the 5-minute skew window.
// Dedupe on (timestamp, raw body digest) so duplicate call.speak.ended events
// cannot clear the AI speaking guard mid-sentence. Bounded Map, evicted lazily.
const seenEvents = new Map();
setInterval(() => {
    const now = Date.now();
    for (const [key, at] of seenEvents) {
        if (now - at > REPLAY_CACHE_TTL_MS) seenEvents.delete(key);
    }
}, REPLAY_CACHE_TTL_MS).unref();

// Ed25519 raw (32-byte) public key -> SPKI DER prefix
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const toPublicKey = (base64Key) => {
    const raw = Buffer.from(base64Key, "base64");
    if (raw.length !== 32) {
        throw new Error("TELNYX_PUBLIC_KEY must be a base64 Ed25519 public key (32 bytes)");
    }
    return crypto.createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
        format: "der",
        type: "spki",
    });
};

const reject = (req, res, message, status = 403, action = "WEBHOOK_REJECTED") => {
    audit.logEvent({
        category: "webhook",
        action,
        level: "warn",
        message: "Telnyx webhook rejected: " + message,
        details: { status, reason: message },
        ip: audit.getClientIp(req)
    });
    return res.status(status).type("text/plain").send(message);
};

module.exports = function telnyxWebhook(req, res, next) {
    const publicKeyB64 = process.env.TELNYX_PUBLIC_KEY;

    if (!publicKeyB64) {
        // If Telnyx credentials exist, the webhook is live: fail closed even if
        // NODE_ENV was forgotten, otherwise anyone could drive call events.
        const telnyxConfigured = Boolean(
            process.env.TELNYX_API_KEY || process.env.TELNYX_CONNECTION_ID
        );
        const insecureOptIn = process.env.ALLOW_INSECURE_WEBHOOKS === "true";

        if (
            process.env.NODE_ENV === "production" ||
            (telnyxConfigured && !insecureOptIn)
        ) {
            return reject(req, res, "Telnyx webhook key not configured", 503, "WEBHOOK_KEY_MISSING");
        }
        console.warn(
            "[telnyxWebhook] TELNYX_PUBLIC_KEY missing; skipping signature check (dev only)"
        );
        return next();
    }

    const signature = req.headers["telnyx-signature-ed25519"];
    const timestamp = req.headers["telnyx-timestamp"];

    if (!signature || typeof signature !== "string") {
        return reject(req, res, "Missing Telnyx signature", 403, "WEBHOOK_SIGNATURE_MISSING");
    }
    if (!timestamp || typeof timestamp !== "string") {
        return reject(req, res, "Missing Telnyx timestamp", 403, "WEBHOOK_TIMESTAMP_MISSING");
    }

    // Reject stale/future timestamps (replay protection)
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) {
        return reject(req, res, "Invalid Telnyx timestamp", 403, "WEBHOOK_TIMESTAMP_INVALID");
    }
    const skew = Math.abs(Math.floor(Date.now() / 1000) - ts);
    if (skew > MAX_SKEW_SECONDS) {
        return reject(req, res, "Stale Telnyx webhook", 403, "WEBHOOK_STALE");
    }

    const rawBody = req.rawBody;
    if (!rawBody || !Buffer.isBuffer(rawBody)) {
        return reject(req, res, "Raw body unavailable for verification", 403, "WEBHOOK_RAW_BODY_MISSING");
    }

    const signedPayload = Buffer.concat([
        Buffer.from(`${timestamp}|`, "utf8"),
        rawBody,
    ]);

    let signatureBuf;
    try {
        signatureBuf = Buffer.from(signature, "base64");
    } catch (_) {
        return reject(req, res, "Invalid Telnyx signature encoding", 403, "WEBHOOK_SIGNATURE_INVALID");
    }

    let ok = false;
    try {
        const key = toPublicKey(publicKeyB64);
        ok = crypto.verify(null, signedPayload, key, signatureBuf);
    } catch (err) {
        console.error("[telnyxWebhook] verification error:", err.message);
        ok = false;
    }

    if (!ok) {
        return reject(req, res, "Invalid Telnyx signature", 403, "WEBHOOK_SIGNATURE_INVALID");
    }

    const digest = crypto.createHash("sha256")
        .update(timestamp + "|")
        .update(rawBody)
        .digest("hex");
    if (seenEvents.has(digest)) {
        // Idempotent 200 ack: Telnyx must not retry a duplicate delivery.
        return res.status(200).json({});
    }
    seenEvents.set(digest, Date.now());
    if (seenEvents.size > 5000) {
        seenEvents.delete(seenEvents.keys().next().value);
    }

    return next();
};
