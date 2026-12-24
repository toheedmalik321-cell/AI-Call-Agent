const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
{
    name: {
        type: String,
        required: true,
        trim: true,
        maxlength: 80
    },

    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        maxlength: 254
    },

    password: {
        type: String,
        required: true
    },

    // Bumped on password reset/change so old JWTs can be revoked.
    tokenVersion: {
        type: Number,
        default: 0
    },

    // Admin flag used to protect /users management endpoints.
    isAdmin: {
        type: Boolean,
        default: false
    },

    resetPasswordToken: {
    type: String,
    default: ""
},

    resetPasswordExpire: {
    type: Date
},

    company: {
        type: String,
        default: ""
    },

    phone: {
        type: String,
        default: ""
    },

    profileImage: {
    type: String,
    default: ""
    },

    isVerified: {
    type: Boolean,
    default: false
    },

    // Admin-controlled enforcement flag: suspended accounts cannot sign in
    // or use existing sessions until reactivated.
    isSuspended: {
    type: Boolean,
    default: false
    },

    verificationToken: {
    type: String,
    default: ""
    },

    verificationTokenExpire: {
    type: Date
    },

    // Subscription / Stripe billing
    plan: {
    type: String,
    enum: ["free", "pro", "enterprise"],
    default: "free"
    },

    subscriptionStatus: {
    type: String,
    enum: ["none", "trialing", "active", "past_due", "canceled", "unpaid", "incomplete"],
    default: "none"
    },

    stripeCustomerId: {
    type: String,
    default: ""
    },

    stripeSubscriptionId: {
    type: String,
    default: ""
    },

    stripeSessionId: {
    type: String,
    default: ""
    },

    // Safepay (Pakistan-friendly hosted payment)
    safepayTracker: {
    type: String,
    default: ""
    },

    safepayPlan: {
    type: String,
    default: ""
    },

    safepayAmount: {
    type: Number,
    default: 0
    },

    currentPeriodEnd: {
    type: Date
    }
   

},
{
    timestamps: true
});

module.exports = mongoose.model("User", userSchema);