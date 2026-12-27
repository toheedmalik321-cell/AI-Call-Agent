// Plan definitions (USD, monthly recurring via Stripe Checkout)
// prices use Stripe price_data so no manual Price/Product setup is needed.

const plans = [
    {
        code: "free",
        name: "Free",
        price: 0,
        pricePKR: 0,
        priceLabel: "$0",
        interval: "month",
        description: "For trying out AI CallHub",
        features: [
            "1 AI Agent",
            "20 call minutes / month",
            "Email support"
        ],
        cta: "Get Started"
    },
    {
        code: "pro",
        name: "Pro",
        price: 9,
        // Used only when SAFEPAY_CURRENCY=PKR. Confirm final PKR pricing before enabling PKR.
        pricePKR: 2500,
        priceLabel: "$9",
        interval: "month",
        description: "For growing teams",
        features: [
            "Unlimited AI Agents",
            "500 call minutes / month",
            "Transcripts & summaries",
            "Priority support"
        ],
        cta: "Subscribe"
    },
    {
        code: "enterprise",
        name: "Enterprise",
        price: 49,
        // Used only when SAFEPAY_CURRENCY=PKR. Confirm final PKR pricing before enabling PKR.
        pricePKR: 13500,
        priceLabel: "$49",
        interval: "month",
        description: "For large call volumes",
        features: [
            "Unlimited agents & minutes",
            "Advanced analytics",
            "Dedicated account manager",
            "Custom AI fine-tuning"
        ],
        cta: "Subscribe"
    }
];

// Plan limits enforced in the app: agent creation (maxAgents) and answered
// Telnyx call seconds per billing period (monthlyMinutes, via usageService).
const PLAN_LIMITS = {
    free: { maxAgents: 1, monthlyMinutes: 20 },
    pro: { maxAgents: Infinity, monthlyMinutes: 500 },
    enterprise: { maxAgents: Infinity, monthlyMinutes: Infinity }
};

const getPlanLimits = (code) => PLAN_LIMITS[code] || PLAN_LIMITS.free;

module.exports = plans;
module.exports.getPlanLimits = getPlanLimits;
module.exports.PLAN_LIMITS = PLAN_LIMITS;