const express = require("express");
const { WebSocketServer } = require("ws");

const router = express.Router();

const auth = require("../middlewares/auth");
const telnyxWebhook = require("../middlewares/telnyxWebhook");
const controller = require("../controllers/telnyxController");
const telnyx = require("../services/telnyxService");

// ==========================================
// Routes
// ==========================================

// Browser UI -> start an outbound Telnyx call
router.post("/telnyx/start-call", auth, controller.startCall);

// Webhook — Telnyx posts call events here (Ed25519 signature-verified)
router.post("/telnyx/incoming", telnyxWebhook, controller.webhook);

// ==========================================
// Media-stream WebSocket server
// Telnyx streams customer audio here, we transcribe -> AI -> speak
// ==========================================

const wss = new WebSocketServer({ noServer: true });

const attachWebSocket = (server) => {

    server.on("upgrade", (req, socket, head) => {

        let url = null;
        try {
            url = new URL(req.url, "http://localhost");
        } catch (_) {
            socket.destroy();
            return;
        }

        if (url.pathname === "/telnyx/media-stream") {
            // Only accept sockets whose signed stream token we generated.
            const streamId = url.searchParams.get("stream") || "";
            const token = url.searchParams.get("token") || "";

            if (!streamId || !telnyx.verifyMediaStreamToken(streamId, token)) {
                socket.destroy();
                return;
            }

            wss.handleUpgrade(req, socket, head, (ws) => {
                wss.emit("connection", ws, req);
            });
            return;
        }

        socket.destroy();
    });

    wss.on("connection", (ws) => {
        let streamId = null;
        let ctx = null;
        let chunks = [];
        let lastVoiceAt = 0;
        let silenceStartedAt = 0;
        let processing = false;
        let ended = false;

        console.log("Telnyx media-stream socket connected");

        const rms16 = (buf) => {
            if (!buf || buf.length < 2) return 0;
            let sum = 0;
            const n = Math.floor(buf.length / 2);
            for (let i = 0; i < n; i++) sum += Math.abs(buf.readInt16LE(i * 2));
            return sum / n;
        };

        const flushTurn = async (reason) => {
            if (processing || ended) return;
            if (!ctx || chunks.length < 4) {
                chunks = [];
                silenceStartedAt = 0;
                return;
            }

            const pcm = chunks;
            chunks = [];
            silenceStartedAt = 0;
            processing = true;

            try {
                console.log("Telnyx turn:", reason, "chunks=" + pcm.length);
                const text = await telnyx.transcribeGemini(pcm);
                if (text) {
                    console.log("Customer said (telnyx):", text);
                    await controller.processTurn(text, ctx);
                } else {
                    console.log("Telnyx STT: no speech recognized");
                }
            } catch (err) {
                console.error("Telnyx turn error:", err.message);
            } finally {
                processing = false;
            }
        };

        ws.on("message", async (raw) => {
            let event = null;
            try {
                event = JSON.parse(raw.toString());
            } catch (_) {
                return;
            }

            const sid =
                event.stream_id ||
                (event.payload && event.payload.stream_id) ||
                (event.stream && event.stream.stream_id) ||
                (event.start && event.start.stream_id);
            if (sid) {
                streamId = sid;
                ctx = controller.activeCalls.get(streamId) || null;
                if (!ctx) console.warn("Telnyx media-stream: no active call for", streamId);
            }

            const evt = String(event.event || "").toLowerCase();

            if (evt === "connected" || evt === "start") {
                console.log("Telnyx media-stream event:", evt, streamId || "");
                return;
            }

            if (evt.includes("vad") && (evt.includes("start") || evt.includes("speech_begin"))) {
                silenceStartedAt = 0;
                return;
            }

            if (evt === "media" || evt === "audio") {
                const payload =
                    (event.media && event.media.payload) ||
                    (event.audio && event.audio.payload) ||
                    event.payload;
                if (typeof payload === "string" && payload && ctx) {
                    const buf = Buffer.from(payload, "base64");
                    chunks.push(buf);

                    // Simple energy-based end-of-turn detection so we don't depend
                    // on a specific Telnyx VAD event name.
                    const level = rms16(buf);
                    const now = Date.now();
                    if (level > 250) {
                        lastVoiceAt = now;
                        silenceStartedAt = 0;
                    } else if (lastVoiceAt && !silenceStartedAt) {
                        silenceStartedAt = now;
                    }

                    // ~12s safety cap (8kHz 16-bit PCM ~ 16KB/sec, chunks vary)
                    const total = chunks.reduce((n, c) => n + c.length, 0);
                    if (total > 192000) {
                        await flushTurn("max-buffer");
                        return;
                    }

                    const speechMs = lastVoiceAt ? (now - lastVoiceAt) : 0;
                    const silenceMs = silenceStartedAt ? (now - silenceStartedAt) : 0;
                    if (chunks.length >= 8 && lastVoiceAt && silenceMs > 1200 && speechMs > 300) {
                        await flushTurn("silence");
                    }
                }
                return;
            }

            if (evt.includes("vad") && (evt.includes("stop") || evt.includes("speech_end"))) {
                await flushTurn("vad-stop");
                return;
            }

            if (evt === "stop" || evt === "disconnected") {
                await flushTurn(evt);
                ended = true;
            }
        });

        ws.on("error", (err) => {
            console.error("Telnyx media-stream ws error:", err.message);
        });
        ws.on("close", async (code) => {
            console.log("Telnyx media-stream socket closed", code, "stream=", streamId || "");
            await flushTurn("close").catch(() => {});
            chunks = [];
            ended = true;
        });
    });
};

module.exports = { router, attachWebSocket };