const twilio = require("twilio");

/**
 * Verify that a request really came from Twilio.
 *
 * Twilio signs the full webhook URL + POST params with your Auth Token.
 * Behind a reverse proxy (Render/ngrok) we reconstruct the public URL.
 *
 * If TWILIO_AUTH_TOKEN is missing:
 *  - production: reject (fail closed)
 *  - otherwise: allow but warn (local dev convenience)
 */
function getPublicUrl(req) {
  const configured =
    process.env.TWILIO_WEBHOOK_BASE_URL ||
    process.env.APP_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    process.env.NGROK_URL;

  if (configured) {
    return configured.replace(/\/+$/, "") + req.originalUrl;
  }

  const proto = (req.headers["x-forwarded-proto"] || req.protocol || "https")
    .split(",")[0]
    .trim();
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}${req.originalUrl}`;
}

module.exports = function twilioWebhook(req, res, next) {
  const token = process.env.TWILIO_AUTH_TOKEN;

  if (!token) {
    if (process.env.NODE_ENV === "production") {
      return res.status(503).type("text/plain").send("Twilio not configured");
    }
    console.warn("[twilioWebhook] TWILIO_AUTH_TOKEN missing; skipping signature check (dev only)");
    return next();
  }

  const signature = req.headers["x-twilio-signature"];
  if (!signature || typeof signature !== "string") {
    return res.status(403).type("text/plain").send("Invalid Twilio signature");
  }

  const url = getPublicUrl(req);
  const params =
    req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)
      ? req.body
      : {};

  let ok = false;
  try {
    ok = twilio.validateRequest(token, signature, url, params);
  } catch (e) {
    ok = false;
  }

  if (!ok) {
    return res.status(403).type("text/plain").send("Invalid Twilio signature");
  }

  return next();
};
