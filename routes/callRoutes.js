const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const validateObjectId = require("../middlewares/validateObjectId");
const { aiLimiter } = require("../middlewares/rateLimiter");

const {
  createCall,
  getCalls,
  getRecentNumbers,
  getCallById,
  updateCall,
  deleteCall,
  deleteAllCalls,
  streamRecording,
} = require("../controllers/callController");

// ================================
// Existing Call Routes
// ================================
router.delete("/api/calls", auth, deleteAllCalls);
router.post("/api/calls", auth, aiLimiter, createCall);

router.get("/api/calls", auth, getCalls);

router.get("/api/calls/recent-numbers", auth, getRecentNumbers);

router.get("/api/calls/:id/recording", auth, validateObjectId(), streamRecording);

router.get("/api/calls/:id", auth, validateObjectId(), getCallById);

router.put("/api/calls/:id", auth, validateObjectId(), updateCall);

router.delete("/api/calls/:id", auth, validateObjectId(), deleteCall);

module.exports = router;