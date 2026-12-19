const express = require("express");

const router = express.Router();

const auth = require("../middlewares/auth");
const controller = require("../controllers/asteriskController");

// ==========================================
// Self-hosted Asterisk (ARI) routes
// Inactive (404 on action) until ASTERISK_ARI_* env vars are set.
// ==========================================

router.get("/api/asterisk/health", controller.health);

// Diagnostics reveal the internal ARI host/trunk, so require a login.
router.get("/api/asterisk/config", auth, controller.checkConfig);

// Browser UI -> originate an outbound call through the VM's trunk
router.post("/api/asterisk/start-outbound", auth, controller.startOutbound);

module.exports = router;
