// =============================================================================
// cors.js - Explicit, locked-down CORS
//
// By default the app is same-origin only: no Access-Control-Allow-Origin header
// is sent, so browsers block cross-site reads. If you later host the frontend on
// a different domain, list it in CORS_ALLOWED_ORIGINS (comma separated).
//
// We never use credentials + wildcard together, and never echo an arbitrary
// Origin back (that would turn any site into an allowed caller).
// =============================================================================

const parseAllowed = () =>
    String(process.env.CORS_ALLOWED_ORIGINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

module.exports = function cors(req, res, next) {
    const origin = req.headers.origin;
    const allowed = parseAllowed();

    // No Origin header = same-origin navigation, server-to-server webhook, or
    // a non-browser client. Nothing to do.
    if (!origin) return next();

    // Only set CORS headers when the origin is explicitly allowlisted.
    if (allowed.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type");
        res.setHeader("Access-Control-Max-Age", "600");
    }

    if (req.method === "OPTIONS") {
        // Preflight: 204 with headers only if the origin is allowed.
        return res.status(allowed.includes(origin) ? 204 : 403).end();
    }

    return next();
};
