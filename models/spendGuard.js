const mongoose = require("mongoose");

// Persistent, restart-safe ledger for Telnyx outbound spend control.
// Three document types share this collection:
//   "counter"     -> unique `key`, tracks reservedUsd + spentUsd for a period
//   "reservation" -> unique sparse `callControlId`, tracks one dial's estimate
//   "deadline"    -> unique sparse `callControlId`, backstop auto-hangup timer
//                    that survives restarts, cold starts and lost webhooks
const spendGuardSchema = new mongoose.Schema(
    {
        type: {
            type: String,
            enum: ["counter", "reservation", "deadline"],
            required: true
        },
        // counter: g:day:2026-12-29 | g:month:2026-12 | u:<userId>:day:... | u:<userId>:month:...
        // No `default: null`: sparse unique indexes must see these fields absent
        // on the other document type (null would collide as an indexed value).
        key: {
            type: String
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        callControlId: {
            type: String
        },
        reservedUsd: {
            type: Number,
            default: 0
        },
        spentUsd: {
            type: Number,
            default: 0
        },
        estimateUsd: {
            type: Number,
            default: 0
        },
        actualUsd: {
            type: Number,
            default: 0
        },
        ratePerMin: {
            type: Number,
            default: 0
        },
        reserveMultiplier: {
            type: Number,
            default: 1
        },
        maxSeconds: {
            type: Number,
            default: 0
        },
        direction: {
            type: String,
            enum: ["outbound", "preview", "inbound"],
            default: "outbound"
        },
        kind: {
            type: String,
            enum: ["call", "sms"],
            default: "call"
        },
        // Unique per-call SMS idempotency key (callControlId + ":sms").
        smsKey: {
            type: String
        },
        overrunUsd: {
            type: Number,
            default: 0
        },
        providerState: {
            type: String,
            default: ""
        },
        lastVerifiedAt: {
            type: Date,
            default: null
        },
        keys: {
            type: [String],
            default: []
        },
        hardHangupAt: {
            type: Date,
            default: null
        },
        deadlineExtended: {
            type: Boolean,
            default: false
        },
        hungUpAt: {
            type: Date,
            default: null
        },
        nextRetryAt: {
            type: Date,
            default: null
        },
        hangupAttempts: {
            type: Number,
            default: 0
        },
        settledAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

spendGuardSchema.index({ key: 1 }, { unique: true, sparse: true });
spendGuardSchema.index({ callControlId: 1 }, { unique: true, sparse: true });
spendGuardSchema.index({ smsKey: 1 }, { unique: true, sparse: true });
spendGuardSchema.index({ type: 1, settledAt: 1, createdAt: 1 });
spendGuardSchema.index({ hardHangupAt: 1, hungUpAt: 1, nextRetryAt: 1 });

module.exports = mongoose.model("SpendGuard", spendGuardSchema);
