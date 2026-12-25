const mongoose = require("mongoose");

const agentSchema = new mongoose.Schema(
{
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
    },

    companyName: {
        type: String,
        required: true,
    },

    role: {
        type: String,
        default: "receptionist",
    },

    instructions: {
        type: String,
        default: "",
    },

    // ==========================
    // AI Voice
    // ==========================

    voice: {
        type: String,
        default: "Telnyx.Ultra.1ac31ebd-9113-405b-9d80-4a4bbbeea91c"
    },

    isActive: {
        type: Boolean,
        default: false,
    }

},
{
    timestamps: true,
});

module.exports = mongoose.model("Agent", agentSchema);