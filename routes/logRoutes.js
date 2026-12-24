const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const adminOnly = require("../middlewares/admin");
const AuditLog = require("../models/auditLog");
const { queryLogs, logEvent, getClientIp } = require("../services/auditService");

// Owner-scoped by default; admins can view all accounts or their own only.
router.get("/api/logs", auth, async (req, res) => {
    try {
        const result = await queryLogs({
            isAdmin: Boolean(req.user.isAdmin),
            userId: req.user.id,
            scope: req.query.scope || "",
            category: req.query.category || "",
            level: req.query.level || "",
            q: req.query.q || "",
            limit: req.query.limit,
            skip: req.query.skip
        });
        return res.status(200).json({ success: true, ...result });
    } catch (err) {
        console.error("[api/logs]", err.message);
        return res.status(500).json({ success: false, message: "Unable to load activity logs" });
    }
});

// Admin-only retention pruning (the collection also has a 180-day TTL index).
router.delete("/api/logs", auth, adminOnly, async (req, res) => {
    try {
        const days = Math.min(180, Math.max(7, parseInt(req.body && req.body.olderThanDays, 10) || 90));
        const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        const result = await AuditLog.deleteMany({ createdAt: { $lt: cutoff } });
        logEvent({
            user: req.user.id,
            category: "admin",
            action: "ADMIN_LOGS_PRUNED",
            level: "info",
            message: "Admin pruned activity logs older than " + days + " days",
            details: { deleted: result.deletedCount, olderThanDays: days },
            ip: getClientIp(req)
        });
        return res.status(200).json({ success: true, deleted: result.deletedCount });
    } catch (err) {
        console.error("[api/logs delete]", err.message);
        return res.status(500).json({ success: false, message: "Unable to prune activity logs" });
    }
});

module.exports = router;
