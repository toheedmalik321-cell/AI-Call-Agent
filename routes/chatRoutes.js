const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const validateObjectId = require("../middlewares/validateObjectId");
const { aiLimiter } = require("../middlewares/rateLimiter");

const {
    chatWithAI,
    getChatHistory,
    createChatSession,
    getChatSessions,
    getSingleChatHistory,
    deleteChatSession
} = require("../controllers/aiController");

// ===============================
// Chat Sessions
// ===============================

// Create New Chat
router.post("/api/chat/session", auth, createChatSession);

// Get All Chats
router.get("/api/chat/sessions", auth, getChatSessions);

// Get One Chat History
router.get("/api/chat/history/:sessionId", auth, validateObjectId("sessionId"), getSingleChatHistory);
// Delete Chat Session
router.delete("/api/chat/session/:sessionId", auth, validateObjectId("sessionId"), deleteChatSession);

// ===============================
// AI Chat
// ===============================

router.post("/api/chat", auth, aiLimiter, chatWithAI);

// Old History (temporary)
router.get("/ai/history", auth, getChatHistory);

module.exports = router;