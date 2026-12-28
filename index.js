
require("dotenv").config();

// Render sets RENDER/RENDER_EXTERNAL_URL but not NODE_ENV. Promote to
// production automatically BEFORE loading modules that read NODE_ENV at import
// time, so HSTS, strict errors, webhook fail-closed, strong-JWT boot check and
// the mock-payment block all engage even if NODE_ENV was forgotten.
if (
    !process.env.NODE_ENV &&
    (process.env.RENDER === "true" || process.env.RENDER_EXTERNAL_URL)
) {
    process.env.NODE_ENV = "production";
}

const express = require("express");
const jwt = require("jsonwebtoken");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const morgan = require("morgan");
const compression = require("compression");

const connectDB = require("./config/db");
const spendGuard = require("./services/spendGuard");
const telnyxService = require("./services/telnyxService");

const userRoutes = require("./routes/userRoutes");
const callRoutes = require("./routes/callRoutes");
const aiRoutes = require("./routes/aiRoutes");
const agentRoutes = require("./routes/agentRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const knowledgeRoutes = require("./routes/knowledgeRoutes");
const chatRoutes = require("./routes/chatRoutes");
const profileRoutes = require("./routes/profileRoutes");
const subscriptionRoutes = require("./routes/subscriptionRoutes");
const telnyxWebRoutes = require("./routes/telnyxRoutes");
const { reconcileStaleCalls } = require("./controllers/telnyxController");
const adminRoutes = require("./routes/adminRoutes");
const logRoutes = require("./routes/logRoutes");

const User = require("./models/user");
const auth = require("./middlewares/auth");
const errorHandler = require("./middlewares/errorHandler");
const sendMail = require("./services/emailService");

const app = express();

// Public base URL used for SEO files and email links. Render sets
// RENDER_EXTERNAL_URL automatically; APP_URL overrides it on other hosts.
const BASE_URL =
    process.env.APP_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${process.env.PORT || 3000}`;

const CONTACT_EMAIL =
    process.env.CONTACT_EMAIL ||
    process.env.BREVO_SENDER_EMAIL ||
    "support@aicallhub.com";

const escapeHtml = (value) =>
    String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    }[ch]));

// ==============================
// Connect Database
// ==============================

if (!process.env.MONGO_URI) {
    console.log("❌ MONGO_URI Missing");
    process.exit(1);
}

// A weak/short JWT secret makes every session forgeable. Warn locally, and
// refuse to boot in production with one.
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    if (process.env.NODE_ENV === "production") {
        console.error("❌ JWT_SECRET must be a random string of at least 32 characters");
        process.exit(1);
    }
    console.warn("⚠️  JWT_SECRET is short/weak. Set a long random value before deploying.");
}

// Persistent spend-cap watchdog: survives restarts/cold starts and verifies
// active calls against Telnyx's own call state so lost webhooks can never
// leave a call running past the hard duration or leak the USD reserve.
const enforceSpendDeadlines = () => spendGuard.enforceDeadlines(telnyxService.sendHangup);
const verifySpendLedger = () => spendGuard.verifyUnsettled({
    sendHangupFn: telnyxService.sendHangup,
    getCallDetailsFn: telnyxService.getCallDetails,
    getBilledSecondsFn: telnyxService.getBilledSeconds,
    endedStates: telnyxService.CALL_STATE_ENDED
});

connectDB().then(() => {
    reconcileStaleCalls();
    enforceSpendDeadlines();
    verifySpendLedger();
});
// Reconcile lost-webhook call records and prune orphaned in-memory sessions.
setInterval(() => reconcileStaleCalls(), 5 * 60 * 1000).unref();
setInterval(enforceSpendDeadlines, spendGuard.GUARD_SWEEP_MS).unref();
setInterval(verifySpendLedger, spendGuard.VERIFY_SWEEP_MS).unref();

// ==============================
// View Engine
// ==============================

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "AI-CallHub", "views"));

// ==============================
// Perf / Security Basics
// ==============================

app.disable("x-powered-by");
app.set("trust proxy", 1); // Render/LB proxied HTTPS

// ==============================
// Security Headers (applied to every response, including static files)
// ==============================

// Content-Security-Policy with a per-request nonce.
// Every inline <script> in the EJS views carries nonce="<%= cspNonce %>".
// With a nonce present, browsers ignore 'unsafe-inline', so an injected
// <script>...</script> cannot execute. Tailwind is precompiled to static CSS,
// and fonts/AOS/Chart.js are self-hosted, so no external scripts or eval needed.
app.use((req, res, next) => {
    const nonce = crypto.randomBytes(16).toString("base64");
    res.locals.cspNonce = nonce;

    const csp = [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob: https:",
        "worker-src 'self' blob:",
        "connect-src 'self' https: wss: ws:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
        process.env.NODE_ENV === "production" ? "upgrade-insecure-requests" : "",
    ]
        .filter(Boolean)
        .join("; ");

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("X-XSS-Protection", "0");
    res.setHeader("Content-Security-Policy", csp);
    next();
});

// Locked-down CORS: same-origin by default, opt-in allowlist via env.
app.use(require("./middlewares/cors"));

// HSTS (only in production - breaks plain-http local dev)
if (process.env.NODE_ENV === "production") {
    app.use((req, res, next) => {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
        next();
    });
}

// ==============================
// Ensure uploads directory exists (Render/cloud has no persistent filesystem)
// ==============================

const UPLOADS_DIR = path.join(__dirname, "uploads");
if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// ==============================
// Static Files (cached + etag'd)
// ==============================

const ONE_MIN = 60 * 1000;
const ONE_DAY = 24 * 60 * ONE_MIN;

// Compress text assets (CSS/JS/HTML/JSON) at origin; must run BEFORE static.
app.use(compression());

// Cache versioned static assets longer; URLs carry ?v= cache-busters on deploy.
app.use("/css", express.static(path.join(__dirname, "AI-CallHub/css"), { maxAge: 7 * ONE_DAY, etag: true }));
app.use("/js", express.static(path.join(__dirname, "AI-CallHub/js"), { maxAge: 7 * ONE_DAY, etag: true }));
app.use("/assets", express.static(path.join(__dirname, "AI-CallHub/assets"), { maxAge: 30 * ONE_DAY, etag: true }));
const LIBS_DIR = path.join(__dirname, "AI-CallHub/libs");
if (fs.existsSync(LIBS_DIR)) {
    app.use("/libs", express.static(LIBS_DIR, { maxAge: 7 * ONE_DAY, etag: true }));
}

// ==============================
// Middleware
// ==============================

// Stripe webhook needs the RAW body before express.json() parses it
app.post(
    "/api/stripe/webhook",
    express.raw({ type: "application/json" }),
    subscriptionRoutes.stripeWebhook
);

// Safepay webhook needs the RAW body for HMAC signature check
app.post(
    "/api/safepay/webhook",
    express.raw({ type: "*/*" }),
    subscriptionRoutes.safepayWebhook
);

// Body size limits (block oversized-payload DoS).
// We also keep the raw body bytes so webhook providers (Telnyx Ed25519) can
// verify a signature over the exact payload they sent.
app.use(
    express.json({
        limit: "1mb",
        verify: (req, res, buf) => {
            if (buf && buf.length) req.rawBody = buf;
        },
    })
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// NoSQL-injection guard (strips $-operators / dotted keys from body/query/params)
const sanitize = require("./middlewares/sanitize");
app.use(sanitize);

// Log the path only (never the query string) because recording URLs and
// password-reset links carry sensitive tokens in the query.
morgan.token("safe-path", (req) => req.path);
app.use(morgan(":method :safe-path :status :response-time ms"));

// ==============================
// Rate Limiting (brute-force / abuse protection)
// ==============================

const { apiLimiter, emailLimiter } = require("./middlewares/rateLimiter");
app.use("/api", apiLimiter);
app.use("/agent", apiLimiter);
// Telnyx sends many signed webhook events (including one call.speak.ended per
// AI turn) from a handful of IPs. Do not let the browser API bucket drop them.
app.use("/telnyx", (req, res, next) => {
    if (req.method === "POST" && req.path === "/incoming") return next();
    return apiLimiter(req, res, next);
});

// ==============================
// Health check (used by Render / uptime monitors)
// ==============================

app.get("/health", (req, res) => {
    res.json({
        success: true,
        status: "ok",
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    });
});

// ==============================
// EJS Pages
// ==============================

// Show the Admin sidebar entry only when the browser presents a valid admin
// session cookie. Actual authorization is always enforced server-side by the
// auth + adminOnly middleware on /api/admin/* and the /admin page route.
app.use((req, res, next) => {
    res.locals.isAdmin = false;
    const cookieHeader = req.headers && req.headers.cookie;
    if (!cookieHeader) return next();
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        if (part.slice(0, idx).trim() !== "ai_callhub_session") continue;
        try {
            const decoded = jwt.verify(
                decodeURIComponent(part.slice(idx + 1).trim()),
                process.env.JWT_SECRET,
                { algorithms: ["HS256"] }
            );
            res.locals.isAdmin = Boolean(decoded && decoded.isAdmin === true);
        } catch (err) {
            res.locals.isAdmin = false;
        }
        break;
    }
    next();
});

// Current JWT payload only carries id/tokenVersion, so confirm isAdmin on the
// /admin page route via the full auth middleware (database-backed).
const adminPageGuard = (req, res, next) => {
    if (!req.user || !req.user.isAdmin) {
        return res.redirect("/dashboard");
    }
    res.locals.isAdmin = true;
    next();
};

app.get("/", (req, res) => {
    res.render("index");
});

app.get("/login", (req, res) => {
    res.render("login");
});

app.get("/register", (req, res) => {
    res.render("register");
});

app.get("/dashboard", (req, res) => {
    res.render("dashboard");
});

app.get("/admin", auth, adminPageGuard, (req, res) => {
    res.render("admin");
});

app.get("/logs", (req, res) => {
    res.render("logs");
});

// ---------- Agents ----------

app.get("/agents", (req, res) => {
    res.render("agents");
});

app.get("/add-agent", (req, res) => {
    res.render("addAgent");
});

app.get("/edit-agent", (req, res) => {
    res.render("editAgent");
});

// ---------- Knowledge ----------

app.get("/knowledge", (req, res) => {
    res.render("knowledge");
});

app.get("/add-knowledge", (req, res) => {
    res.render("addKnowledge");
});

app.get("/view-knowledge", (req, res) => {
    res.render("viewKnowledge");
});
// ---------- Calls ----------

app.get("/calls", (req, res) => {
    res.render("calls");
});

app.get("/call-details", (req, res) => {
    res.render("call-details");
});
app.get("/add-call", (req, res) => {
    res.render("addCall");
});
app.get("/edit-call", (req, res) => {
    res.render("editCall");
});

// ---------- Chat & Voice ----------

app.get("/chat", (req, res) => {
    res.render("chat");
});

app.get("/voice", (req, res) => {
    res.render("voice");
});

app.get("/verify-pending", (req, res) => {
    res.render("verify-pending");
});

// ==============================
// Other Routes
// ==============================

app.get("/about", (req, res) => {
    res.render("about");
});

app.get("/contact", (req, res) => {
    res.render("contact");
});

app.get("/privacy", (req, res) => {
    res.render("privacy");
});

app.get("/terms", (req, res) => {
    res.render("terms");
});

app.get("/profile", (req, res) => {
    res.render("profile");
});
app.get("/plans", (req, res) => {
    res.render("plans");
});
app.get("/security", (req, res) => {
    res.render("security");
});
app.get("/blog", (req, res) => {
    res.render("blog");
});

// ==============================
// SEO: robots + sitemap
// ==============================

app.get("/robots.txt", (req, res) => {
    res.type("text/plain").send(
        "User-agent: *\n" +
        "Allow: /$\n" +
        "Disallow: /api/\n" +
        "Disallow: /login\n" +
        "Disallow: /register\n" +
        "Disallow: /dashboard\n" +
        "Disallow: /admin\n" +
        "Disallow: /logs\n" +
        "Disallow: /agents\n" +
        "Disallow: /chat\n" +
        "Disallow: /calls\n" +
        `Sitemap: ${BASE_URL}/sitemap.xml\n`
    );
});

app.get("/sitemap.xml", (req, res) => {
    const base = BASE_URL;
    const pages = ["/", "/about", "/contact", "/plans", "/security", "/blog", "/privacy", "/terms", "/login", "/register"];
    const urls = pages
        .map((p) =>
            `  <url>\n    <loc>${base}${p}</loc>\n    <changefreq>${p === "/" ? "weekly" : "monthly"}</changefreq>\n    <priority>${p === "/" ? "1.0" : "0.7"}</priority>\n  </url>`
        )
        .join("\n");
    res.type("application/xml").send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
    );
});

// ==============================
// Landing page chat -> email
// ==============================

app.post("/api/landing-chat", emailLimiter, async (req, res) => {

    try {

        const { name, email, message } = req.body || {};

        const emailValue = typeof email === "string" ? email.trim() : "";
        const messageValue = typeof message === "string" ? message.trim() : "";

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailValue) || !messageValue) {
            return res.status(400).json({
                success: false,
                message: "A valid email and message are required"
            });
        }

        if (emailValue.length > 254 || messageValue.length > 5000 ||
            (name && String(name).length > 120)) {
            return res.status(400).json({
                success: false,
                message: "Input is too long"
            });
        }

        const displayName = (name && String(name).trim())
            ? String(name).trim()
            : "Website visitor";

        const html = `
            <div style="font-family:Arial,Helvetica,sans-serif;padding:20px;max-width:600px">
                <h2 style="color:#10b981;margin-bottom:16px">New inquiry from the website</h2>
                <p><strong>Name:</strong> ${escapeHtml(displayName)}</p>
                <p><strong>Email:</strong> ${escapeHtml(emailValue)}</p>
                <p style="margin-top:16px"><strong>Message:</strong></p>
                <p style="background:#f3f4f6;padding:12px;border-radius:8px">${escapeHtml(messageValue)}</p>
                <p style="color:#6b7280;margin-top:20px">Sent automatically from the AI CallHub website chat widget.</p>
            </div>
        `;

        await sendMail({
            from: process.env.BREVO_SENDER_EMAIL || CONTACT_EMAIL,
            to: CONTACT_EMAIL,
            replyTo: emailValue,
            subject: "Website chat: " + displayName.replace(/[\r\n]+/g, " "),
            html
        });

        return res.json({ success: true, message: "Thanks! We'll get back to you soon." });

    } catch (err) {

        console.error("landing-chat error:", err);

        return res.status(500).json({
            success: false,
            message: "Could not send your message. Please try again or email us directly."
        });

    }

});
// ==============================
// API Routes
// ==============================

app.use("/", userRoutes);
app.use("/", callRoutes);
app.use("/", aiRoutes);
app.use("/", agentRoutes);
app.use("/", dashboardRoutes);
app.use("/", knowledgeRoutes);
app.use("/", chatRoutes);
app.use("/", profileRoutes);
app.use("/", subscriptionRoutes);
app.use("/", telnyxWebRoutes.router);
app.use("/", adminRoutes);
app.use("/", logRoutes);
// ==============================
// 404 - Not Found
// ==============================

app.use((req, res) => {

    // API requests -> JSON error
    if (req.path.startsWith("/api")) {

        return res.status(404).json({
            success: false,
            message: "Route not found"
        });

    }

    // Page requests -> styled 404 page
    res.status(404).render("404");

});

// ==============================
// Error Handler
// ==============================

app.use(errorHandler);

// ==============================
// Start Server
// ==============================

const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, "0.0.0.0", () => {

    console.log(`🚀 Server running at http://localhost:${PORT}`);

});

// Attach the Telnyx media-stream WebSocket (noServer mode, same HTTP port)
telnyxWebRoutes.attachWebSocket(server);