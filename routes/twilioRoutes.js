const auth = require("../middlewares/auth");
const twilioWebhook = require("../middlewares/twilioWebhook");
const express = require("express");

const router = express.Router();

const {

    startCall,

    incomingCall,

    processSpeech

} = require("../controllers/twilioController");

router.post("/start-call", auth, startCall);

// Incoming voice webhook - Twilio posts to /voice (signature-verified)
router.route("/voice").post(twilioWebhook, incomingCall);

// Speech callback from Twilio Gather (signature-verified)
router.post("/process-speech", twilioWebhook, processSpeech);

module.exports = router;