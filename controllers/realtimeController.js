const OpenAI = require("openai");

const openai = process.env.OPENAI_API_KEY
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 20000, maxRetries: 1 })
    : null;

const createRealtimeSession = async (req, res) => {
    try {
        if (!openai) {
            return res.status(503).json({
                success: false,
                message: "Realtime AI is not configured"
            });
        }

        const session = await openai.beta.realtime.sessions.create({
            model: "gpt-4o-realtime-preview-2024-12-17",
            voice: "alloy",
            instructions: "You are a helpful AI voice assistant for AI CallHub."
        });

        // Never return the full server-side session object to the browser.
        // Only the short-lived client secret is needed to connect.
        return res.json({
            success: true,
            data: {
                client_secret: session.client_secret,
                expires_at: session.expires_at
            }
        });
    } catch (err) {
        console.error("[realtime] session creation failed:", err.message);
        return res.status(502).json({
            success: false,
            message: "Could not start a realtime session. Please try again."
        });
    }
};

module.exports = {
    createRealtimeSession
};
