const mongoose = require("mongoose");

const callSchema = new mongoose.Schema(
{
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },

    agent: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Agent",
        default: null
    },

    // Snapshot of the agent configuration actually used on this call, so a
    // later agent edit cannot make old transcripts ambiguous.
    agentRole: {
        type: String,
        default: ""
    },

    agentVoice: {
        type: String,
        default: ""
    },

    outcome: {
        type: String,
        default: ""
    },

    customerName: {
        type: String,
        default: "Unknown Customer"
    },

    phoneNumber: {
        type: String,
        required: true
    },

    customerMessage: {
        type: String,
        default: ""
    },

    aiReply: {
        type: String,
        default: ""
    },

    transcript: {
        type: String,
        default: ""
    },

    callSummary: {
        type: String,
        default: ""
    },

    // Structured business insights extracted by AI from the call transcript.
    customerInterest: {
        type: String,
        default: ""
    },

    orderCount: {
        type: Number,
        default: 0
    },

    orderDetails: {
        type: String,
        default: ""
    },

    // Optional Telnyx SMS follow-up sent when TELNYX_SMS_ENABLED=true.
    smsSentTo: {
        type: String,
        default: ""
    },

    smsBody: {
        type: String,
        default: ""
    },

    // ==========================
    // Call Provider / Telnyx
    // ==========================

    provider: {
        type: String,
        default: "telnyx" // "telnyx" | "asterisk"
    },

    // "outbound" (we dialed the customer) vs "inbound" (customer dialed our DID)
    direction: {
        type: String,
        enum: ["outbound", "inbound"],
        default: "outbound"
    },

    telnyxCallControlId: {
        type: String,
        default: ""
    },

    telnyxCallSessionId: {
        type: String,
        default: ""
    },

    // Delivery/lifecycle diagnostics shown in the dashboard and Call Management.
    // Written from Telnyx webhook events so a non-delivered call has a clear reason.
    lastEvent: {
        type: String,
        default: ""
    },

    hangupCause: {
        type: String,
        default: ""
    },

    failureReason: {
        type: String,
        default: ""
    },

    answeredAt: {
        type: Date
    },

    status: {
        type: String,
        enum: [
            "pending",
            "calling",
            "completed",
            "failed"
        ],
        default: "pending"
    },

    duration: {
        type: Number,
        default: 0
    },

    // Answered conversation seconds counted against the plan's monthly minutes
    billedSeconds: {
        type: Number,
        default: 0
    },

    startedAt: {
        type: Date,
        default: Date.now
    },

    endedAt: {
        type: Date
    },

    // Call recording stored privately in MongoDB (served only to the owner
    // through /api/calls/:id/recording with a JWT Authorization header).
    recordingId: {
        type: String,
        default: ""
    },

    recordingUrl: {
        type: String,
        default: ""
    },

    recordingFormat: {
        type: String,
        default: ""
    },

    recordingSource: {
        type: String,
        default: ""
    },

    telnyxRecordingId: {
        type: String,
        default: ""
    },

    hasRecording: {
        type: Boolean,
        default: false
    },

    // Safe, non-sensitive diagnostics from the Telnyx media-stream socket.
    // Used only to confirm audio/STT flow when Render logs are unavailable.
    streamDebug: {
        type: [String],
        default: []
    }

},
{
    timestamps: true
});

// One Call record per Telnyx call-control id. Prevents duplicate rows when
// overlapping deploy instances receive the same webhook at the same moment.
callSchema.index(
    { telnyxCallControlId: 1 },
    { unique: true, partialFilterExpression: { telnyxCallControlId: { $gt: "" } } }
);

module.exports = mongoose.model("Call", callSchema);