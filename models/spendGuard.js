const mongoose = require("mongoose");

// Persistent, restart-safe ledger for Telnyx outbound spend control.
// Two document types share this collection:
//   "counter"     -> unique `key`, tracks reservedUsd + spentUsd for a period
//   "reservation" -> unique sparse `callControlId`, tracks one dial's estimate
const spendGuardSchema = new mongoose.Schema(
    {
        type: {
            type: String,
            enum: ["counter", "reservation"],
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
        keys: {
            type: [String],
            default: []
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
spendGuardSchema.index({ type: 1, settledAt: 1, createdAt: 1 });

module.exports = mongoose.model("SpendGuard", spendGuardSchema);
