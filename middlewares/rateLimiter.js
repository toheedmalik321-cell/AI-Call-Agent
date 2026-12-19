// =============================================================================
// rateLimiter.js - Brute-force / abuse protection
//
// Custom in-memory limiter (no external dependency needed).
// For multi-instance deployments swap the Map for Redis; in-memory state is
// per-process and does not synchronise between instances.
// =============================================================================

const buckets = new Map();

// Auto-clean expired buckets so memory never grows unbounded
setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
        if (bucket.resetTime < now) buckets.delete(key);
    }
}, 10 * 60 * 1000).unref();

const rateLimiter = ({ windowMs = 15 * 60 * 1000, max = 100, message = "Too many requests, please try again later.", keyBy = null } = {}) => {
    return (req, res, next) => {
        const id = keyBy ? keyBy(req) : (req.user && req.user.id) || req.ip;
        const now = Date.now();
        const key = `${req.method}:${req.baseUrl || ""}${req.path}:${id}`;

        let bucket = buckets.get(key);

        if (!bucket || bucket.resetTime < now) {
            bucket = { count: 0, resetTime: now + windowMs };
            buckets.set(key, bucket);
        }

        bucket.count++;

        const remaining = Math.max(0, max - bucket.count);

        res.setHeader("X-RateLimit-Limit", max);
        res.setHeader("X-RateLimit-Remaining", remaining);
        res.setHeader("X-RateLimit-Reset", Math.ceil(bucket.resetTime / 1000));

        if (bucket.count > max) {
            const retryAfter = Math.ceil((bucket.resetTime - now) / 1000);
            res.setHeader("Retry-After", retryAfter);
            return res.status(429).json({
                success: false,
                message,
                retryAfter
            });
        }

        next();
    };
};

// Pre-configured limiters for common cases

// General API abuse guard - generous so normal users are never affected
const apiLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 300,
    message: "Too many requests. Please slow down."
});

// Login / register - tight, this is the brute-force target.
// NOTE: successful requests intentionally count too, otherwise an attacker can
// reset the counter by logging in and brute-force without limit.
const authLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: "Too many attempts. Please wait 15 minutes and try again."
});

// Password reset / verification emails - prevent mail-bombing
const emailLimiter = rateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: "Too many emails requested. Please try again later."
});

// Expensive external AI sessions (OpenAI realtime) per user
const realtimeLimiter = rateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: "Too many realtime sessions. Please try again later."
});

// Chat completions hit paid AI providers; cap per-user usage
const aiLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: "Too many AI messages. Please wait a few minutes and try again."
});

// Real phone calls cost money: cap per-user dial attempts.
const callLimiter = rateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: "Too many calls started. Please try again later."
});

module.exports = { rateLimiter, apiLimiter, authLimiter, emailLimiter, realtimeLimiter, aiLimiter, callLimiter };
