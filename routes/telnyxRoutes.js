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

    wss.on("connection", (ws, req) => {
        let streamId = null;
        let ctx = null;
        let chunks = [];
        let lastVoiceAt = 0;
        let silenceStartedAt = 0;
        let processing = false;
        let ended = false;
        let mediaFrames = 0;
        let codec = "pcmu"; // Telnyx default; auto-adjusted from first frame
        let debug = [];

        const dbg = (msg) => {
            const line = String(msg);
            console.log("[telnyx-stream]", line);
            debug.push(line);
            if (debug.length > 20) debug.shift();
        };

        // Prefer the signed stream id from the URL (available immediately),
        // not just from message payloads.
        try {
            const u = new URL(req.url, "http://localhost");
            streamId = u.searchParams.get("stream") || null;
            if (streamId) {
                ctx = controller.activeCalls.get(streamId) || null;
                dbg("connected stream=" + streamId + " ctx=" + !!ctx);
            } else {
                dbg("connected but no stream param");
            }
        } catch (_) {
            dbg("connected url-parse-error");
        }

        const MULAW_DECODE = (() => {
            const t = new Int16Array(256);
            for (let i = 0; i < 256; i++) {
                let mu = ~i & 0xff;
                const sign = mu & 0x80;
                const exponent = (mu >> 4) & 0x07;
                const mantissa = mu & 0x0f;
                let sample = ((mantissa << 3) + 0x84) << exponent;
                sample -= 0x84;
                t[i] = sign ? -sample : sample;
            }
            return t;
        })();

        const decodeMuLaw = (buf) => {
            const out = Buffer.alloc(buf.length * 2);
            for (let i = 0; i < buf.length; i++) out.writeInt16LE(MULAW_DECODE[buf[i]], i * 2);
            return out;
        };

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
                dbg("skip flush " + reason + " chunks=" + chunks.length + " ctx=" + !!ctx);
                chunks = [];
                silenceStartedAt = 0;
                return;
            }

            const pcm = chunks;
            chunks = [];
            silenceStartedAt = 0;
            processing = true;

            try {
                dbg("turn " + reason + " chunks=" + pcm.length + " frames=" + mediaFrames);
                const text = await telnyx.transcribeGemini(pcm);
                if (text) {
                    dbg("stt: " + text);
                    await controller.processTurn(text, ctx);
                } else {
                    dbg("stt: empty");
                }
            } catch (err) {
                console.error("Telnyx turn error:", err.message);
                dbg("turn error: " + err.message);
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
                const mf = event.start && event.start.media_format;
                if (mf && mf.encoding) {
                    codec = String(mf.encoding).toLowerCase();
                    dbg("media_format encoding=" + mf.encoding + " rate=" + (mf.sample_rate || "") + " ch=" + (mf.channels || ""));
                } else {
                    dbg("event " + evt + " keys=" + Object.keys(event).join(","));
                }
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
                    let buf = Buffer.from(payload, "base64");
                    if (mediaFrames === 0) {
                        const asPcm = rms16(buf);
                        const asMu = rms16(decodeMuLaw(buf));
                        if (codec !== "l16" && asPcm > 6000 && asMu < 4000) codec = "pcmu";
                        dbg("first frame codec=" + codec + " asPcm=" + Math.round(asPcm) + " asMu=" + Math.round(asMu) + " bytes=" + buf.length);
                    }
                    if (codec.indexOf("pcmu") !== -1 || codec.indexOf("mulaw") !== -1) {
                        buf = decodeMuLaw(buf);
                    }
                    mediaFrames++;

                    if (mediaFrames <= 2) {
                        dbg("frame " + mediaFrames + " track=" + String((event.media && event.media.track) || "") + " rms=" + Math.round(rms16(buf)));
                    }
                    chunks.push(buf);

                    // Simple energy-based end-of-turn detection (works even if VAD
                    // event names differ). Threshold tuned for decoded 16-bit PCM.
                    const level = rms16(buf);
                    const now = Date.now();
                    if (level > 500) {
                        lastVoiceAt = now;
                        silenceStartedAt = 0;
                    } else if (lastVoiceAt && !silenceStartedAt) {
                        silenceStartedAt = now;
                    }

                    // ~12s safety cap
                    const total = chunks.reduce((n, c) => n + c.length, 0);
                    if (total > 192000) {
                        await flushTurn("max-buffer");
                        return;
                    }

                    const speechMs = lastVoiceAt ? (now - lastVoiceAt) : 0;
                    const silenceMs = silenceStartedAt ? (now - silenceStartedAt) : 0;
                    if (chunks.length >= 8 && lastVoiceAt && silenceMs > 1200 && speechMs > 350) {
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