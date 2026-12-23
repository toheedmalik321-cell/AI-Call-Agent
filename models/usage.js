const mongoose = require("mongoose");

// Monthly billed call seconds per user, keyed by UTC billing period start.
// billedCallIds makes usage updates idempotent (webhooks can be retried).
const usageSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        period: {
            type: String,
            required: true
        },
        seconds: {
            type: Number,
            default: 0,
            min: 0
        },
        calls: {
            type: Number,
            default: 0,
            min: 0
        },
        billedCallIds: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Call"
            }
        ]
    },
    { timestamps: true }
);

usageSchema.index({ user: 1, period: 1 }, { unique: true });

module.exports = mongoose.model("Usage", usageSchema);
