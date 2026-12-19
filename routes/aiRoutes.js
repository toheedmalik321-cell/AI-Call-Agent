const express = require("express");
const router = express.Router();


const auth = require("../middlewares/auth");
const validateObjectId = require("../middlewares/validateObjectId");
const { aiLimiter } = require("../middlewares/rateLimiter");
const {
  chatWithAI,
  getChatHistory,
  deleteChat,
} = require("../controllers/aiController");
router.delete("/ai/history/:id", auth, validateObjectId(), deleteChat);

// AI Chat Route
router.post("/ai/chat", auth, aiLimiter, chatWithAI);
router.get("/ai/history", auth, getChatHistory);
module.exports = router;