const jwt = require("jsonwebtoken");
const User = require("../models/user");

// =============================================================================
// auth.js - JWT authentication
//
// Besides verifying the signature we load the user on every request so that:
//   1. deleted users cannot keep using an old token
//   2. a password reset/change can revoke every existing token (tokenVersion)
//   3. controllers get a trusted plan/isAdmin value from the database, not the
//      client or a stale token payload.
// =============================================================================

// Parse a single cookie value without adding a dependency. The session cookie
// is HttpOnly + SameSite=Lax and is accepted ONLY on safe GET/HEAD requests so
// state-changing endpoints still require an explicit Bearer Authorization header.
const getCookieToken = (req) => {
    const header = req.headers && req.headers.cookie;
    if (!header || (req.method !== "GET" && req.method !== "HEAD")) return "";
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        if (part.slice(0, idx).trim() === "ai_callhub_session") {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
    }
    return "";
};

const auth = async (req, res, next) => {
    try {
        const authHeader = req.header("Authorization");
        const token = authHeader
            ? (authHeader.startsWith("Bearer ")
                ? authHeader.slice(7).trim()
                : authHeader.trim())
            : getCookieToken(req);

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Authentication required"
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET, {
            algorithms: ["HS256"]
        });

        const user = await User.findById(decoded.id).select(
            "_id tokenVersion isAdmin plan isSuspended"
        );

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired session"
            });
        }

        if (user.isSuspended) {
            return res.status(403).json({
                success: false,
                message: "This account has been suspended. Contact support."
            });
        }

        const currentVersion = user.tokenVersion || 0;
        const tokenVersion = decoded.tokenVersion || 0;

        if (tokenVersion !== currentVersion) {
            return res.status(401).json({
                success: false,
                message: "Session expired. Please login again."
            });
        }

        req.user = {
            id: user._id.toString(),
            tokenVersion: currentVersion,
            isAdmin: Boolean(user.isAdmin),
            plan: user.plan || "free"
        };

        next();
    } catch (err) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired session"
        });
    }
};

module.exports = auth;
