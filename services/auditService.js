const AuditLog = require("../models/auditLog");
const User = require("../models/user");

const SENSITIVE_KEY = /token|password|secret|authoriz|signature|api[-_]?key|recordingurl|rawbody|cookie/i;
const MAX_STRING = 300;
const MAX_DEPTH = 3;
const MAX_ARRAY = 20;

// Defensive scrub: audit details are visible in the UI, so credentials,
// webhook signatures and private recording URLs must never be persisted.
const scrub = (value, depth = 0) => {
    if (value == null) return value;
    if (depth > MAX_DEPTH) return "[truncated]";
    if (typeof value === "string") {
        return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + "…" : value;
    }
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) {
        return value.slice(0, MAX_ARRAY).map((item) => scrub(item, depth + 1));
    }
    if (typeof value === "object") {
        const out = {};
        for (const [key, val] of Object.entries(value)) {
            if (SENSITIVE_KEY.test(key)) {
                out[key] = "[redacted]";
            } else {
                out[key] = scrub(val, depth + 1);
            }
        }
        return out;
    }
    return String(value).slice(0, MAX_STRING);
};

const getClientIp = (req) => {
    if (!req) return "";
    const fwd = req.headers && req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) {
        return fwd.split(",")[0].trim().slice(0, 64);
    }
    return String(req.ip || "").slice(0, 64);
};

// Never let logging break a call, payment or webhook.
const logEvent = async ({
    user = null,
    targetUser = null,
    call = null,
    category = "system",
    action,
    level = "info",
    message,
    details = {},
    ip = ""
} = {}) => {
    if (!action || !message) return;
    try {
        await AuditLog.create({
            user: user || null,
            targetUser: targetUser || null,
            call: call || null,
            category,
            action: String(action).slice(0, 80),
            level,
            message: String(message).slice(0, 600),
            details: scrub(details),
            ip: String(ip || "").slice(0, 64)
        });
    } catch (err) {
        console.error("[auditService] log failed:", err.message);
    }
};

const escapeRegex = (value) =>
    String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryLogs = async ({
    isAdmin = false,
    userId,
    scope = "",
    category = "",
    level = "",
    q = "",
    limit = 50,
    skip = 0
} = {}) => {
    const filter = {};

    // Owners see strictly their own events; admins can switch between
    // all accounts (default) and their own account only.
    if (!isAdmin || scope === "mine") {
        filter.user = userId;
    }

    if (["call", "webhook", "billing", "admin", "auth", "recording", "system"].includes(category)) {
        filter.category = category;
    }
    if (["info", "warn", "error"].includes(level)) {
        filter.level = level;
    }
    if (typeof q === "string" && q.trim()) {
        const rx = new RegExp(escapeRegex(q.trim().slice(0, 100)), "i");
        filter.$or = [{ message: rx }, { action: rx }, { category: rx }];
    }

    const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const safeSkip = Math.max(0, parseInt(skip, 10) || 0);

    const [total, docs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(safeSkip)
            .limit(safeLimit)
            .lean()
    ]);

    // Enrich account labels for admins viewing all accounts.
    let ownerMap = new Map();
    if (isAdmin && scope !== "mine" && docs.length) {
        const ids = [...new Set(docs
            .flatMap((d) => [d.user, d.targetUser])
            .filter(Boolean)
            .map((id) => id.toString()))];
        if (ids.length) {
            const users = await User.find({ _id: { $in: ids } })
                .select("name email")
                .lean();
            ownerMap = new Map(users.map((u) => [u._id.toString(), u]));
        }
    }

    const data = docs.map((d) => {
        const owner = ownerMap.get(d.user && d.user.toString());
        const target = ownerMap.get(d.targetUser && d.targetUser.toString());
        return {
            ...d,
            ownerName: owner ? owner.name : "",
            ownerEmail: owner ? owner.email : "",
            targetEmail: target ? target.email : ""
        };
    });

    const [byLevel, byCategory] = await Promise.all([
        AuditLog.aggregate([
            { $match: filter },
            { $group: { _id: "$level", count: { $sum: 1 } } }
        ]),
        AuditLog.aggregate([
            { $match: filter },
            { $group: { _id: "$category", count: { $sum: 1 } } }
        ])
    ]);

    return {
        data,
        total,
        count: data.length,
        byLevel,
        byCategory
    };
};

module.exports = {
    logEvent,
    getClientIp,
    queryLogs
};
