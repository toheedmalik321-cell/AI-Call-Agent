const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const { realtimeLimiter } = require("../middlewares/rateLimiter");

const {
    createRealtimeSession
} = require("../controllers/realtimeController");

// Requires login + per-user rate limit: this endpoint spends OpenAI credits.
router.get("/api/realtime-session", auth, realtimeLimiter, createRealtimeSession);

module.exports = router;
