const mongoose = require("mongoose");

// Structured, owner/admin-scoped activity log. Stores safe metadata only:
// never tokens, passwords, webhook signatures or private recording URLs.
const auditLogSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
            index: true
        },
        // For admin actions targeting another account.
        targetUser: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },
        call: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Call",
            default: null
        },
        category: {
            type: String,
            enum: ["call", "webhook", "billing", "admin", "auth", "recording", "system"],
            default: "system",
            index: true
        },
        action: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80
        },
        level: {
            type: String,
            enum: ["info", "warn", "error"],
            default: "info",
            index: true
        },
        message: {
            type: String,
            required: true,
            maxlength: 600
        },
        details: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        },
        ip: {
            type: String,
            default: ""
        }
    },
    { timestamps: true }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ user: 1, createdAt: -1 });
// Keep 180 days of audit history so the collection cannot grow without bound.
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

module.exports = mongoose.model("AuditLog", auditLogSchema);
