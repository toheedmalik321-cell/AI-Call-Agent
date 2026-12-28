const express = require("express");
const { WebSocketServer } = require("ws");

const router = express.Router();

const auth = require("../middlewares/auth");
const { apiLimiter, callLimiter, rateLimiter } = require("../middlewares/rateLimiter");
const telnyxWebhook = require("../middlewares/telnyxWebhook");
const controller = require("../controllers/telnyxController");
const telnyx = require("../services/telnyxService");
const Call = require("../models/call");
const recordingService = require("../services/recordingService");

// ==========================================
// Routes
// ==========================================

// Browser UI -> start an outbound Telnyx call
router.post("/telnyx/start-call", auth, callLimiter, controller.startCall);

router.post("/telnyx/voice-preview", auth, callLimiter, controller.voicePreview);

// Instant in-browser voice sample (no phone call / no call credits).
// TTS is a paid Telnyx API, so cap unique synthesis requests per user.
const voiceSampleLimiter = rateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: "Too many voice samples requested. Please try again later."
});
router.get("/api/telnyx/voice-sample", auth, voiceSampleLimiter, controller.voiceSample);

// Live voice catalog from the user's own Telnyx account
router.get("/api/telnyx/voices", auth, controller.getVoices);

// Browser UI -> live delivery status and reason for recent call attempts
router.get("/telnyx/call-status", auth, controller.callStatus);

// Read-only spending cap status (global + current user)
router.get("/api/spend-guard", auth, controller.spendStatus);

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
        let tailChunks = []; // customer speech captured while AI was still speaking
        let tailTimer = null;
        let releaseTimer = null;
        // Fast endpointing (~2.5s total response gap): 250ms silence after the
        // customer stops, with a release-confirm check so buffered speech never
        // fires while the customer is still talking.
        const ENDPOINT_MS = 250;
        let lastVoiceAt = 0;
        let silenceStartedAt = 0;
        let processing = false;
        let pendingFlush = false;
        let ended = false;
        let mediaFrames = 0;
        let codec = ""; // resolved from start.media_format or first frame
        let sampleRate = 8000; // from start.media_format when available
        let turnStartedAt = 0;
        let noiseFloor = 320; // adaptive line-noise baseline
        let voiceFrames = 0;
        let debug = [];
        const startedAt = Date.now();
        // Fallback recording: capture inbound (customer) PCM so we still have
        // audio if Telnyx native recording is unavailable. Capped to stay safe.
        const recordChunks = [];
        let recordBytes = 0;
        const RECORD_MAX = 12 * 1024 * 1024;

        const dbg = (msg) => {
            const line = "+" + (Date.now() - startedAt) + "ms " + String(msg);
            console.log("[telnyx-stream]", line);
            debug.push(line);
            if (debug.length > 40) debug.shift();
        };

        const persistDebug = async () => {
            try {
                if (ctx && ctx.callId && debug.length) {
                    await Call.findByIdAndUpdate(ctx.callId, { streamDebug: debug });
                }
            } catch (_) {
                // Diagnostics must never affect the call.
            }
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

        // Telnyx media_format reported PCMA (A-law) on live calls. Canonical
        // ITU-T G.711 A-law -> 16-bit linear PCM table.
        const ALAW_DECODE = (() => {
            const t = new Int16Array(256);
            for (let i = 0; i < 256; i++) {
                let a = i ^ 0x55;
                let v = (a & 0x0f) << 4;
                const seg = (a & 0x70) >> 4;
                if (seg === 0) v += 8;
                else if (seg === 1) v += 0x108;
                else v = ((v + 0x108) << (seg - 1));
                t[i] = (a & 0x80) ? v : -v;
            }
            return t;
        })();

        const decodeALaw = (buf) => {
            const out = Buffer.alloc(buf.length * 2);
            for (let i = 0; i < buf.length; i++) out.writeInt16LE(ALAW_DECODE[buf[i]], i * 2);
            return out;
        };

        const rms16 = (buf) => {
            if (!buf || buf.length < 2) return 0;
            let sum = 0;
            const n = Math.floor(buf.length / 2);
            for (let i = 0; i < n; i++) sum += Math.abs(buf.readInt16LE(i * 2));
            return sum / n;
        };

        let tailVoiceFrames = 0;
        const TAIL_MAX_CHUNKS = 300; // ~6s at 20ms/frame; keep start of barge-in

        const resetTurnState = () => {
            if (tailTimer) { clearTimeout(tailTimer); tailTimer = null; }
            if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
            chunks = [];
            tailChunks = [];
            tailVoiceFrames = 0;
            voiceFrames = 0;
            silenceStartedAt = 0;
            turnStartedAt = 0;
            lastVoiceAt = 0;
            pendingFlush = false;
        };

        // Once buffered customer speech is released, require a short silence
        // confirmation before generating a reply. Previously this flushed
        // immediately on 6 voice frames (~240ms), so the AI started speaking
        // while the customer was still mid-sentence.
        const scheduleReleaseFlush = (waitMs = ENDPOINT_MS) => {
            if (releaseTimer || ended || controller.isEnded(ctx)) return;
            releaseTimer = setTimeout(() => {
                releaseTimer = null;
                if (ended || controller.isEnded(ctx)) { resetTurnState(); return; }
                if (controller.isSpeaking(ctx)) {
                    scheduleReleaseFlush(Math.max(100, (ctx.speakingUntil || 0) - Date.now() + 100));
                    return;
                }
                const quietMs = lastVoiceAt ? (Date.now() - lastVoiceAt) : 0;
                if (quietMs < ENDPOINT_MS) {
                    scheduleReleaseFlush(ENDPOINT_MS - quietMs);
                    return;
                }
                if (chunks.length >= 4 && voiceFrames >= 6) {
                    dbg("released speech confirmed silent " + quietMs + "ms");
                    flushTurn("after-speech").catch(() => {});
                }
            }, Math.max(100, waitMs));
        };

        // Customer speech captured while the AI was speaking is NEVER dropped.
        // Wait for the AI's speak window to end, then feed those frames back
        // into normal turn detection so barge-in / fast replies still work.
        const scheduleTailFlush = (waitMs) => {
            if (tailTimer || tailVoiceFrames < 6) return;
            tailTimer = setTimeout(() => {
                tailTimer = null;
                if (ended || controller.isEnded(ctx)) { resetTurnState(); return; }
                if (controller.isSpeaking(ctx)) {
                    scheduleTailFlush(Math.max(100, (ctx.speakingUntil || 0) - Date.now() + 100));
                    return;
                }
                if (tailVoiceFrames < 6) { tailChunks = []; tailVoiceFrames = 0; return; }
                const merged = tailChunks.concat(chunks)
                    .sort((a, b) => (a.seq - b.seq) || (a.ts - b.ts))
                    .slice(-TAIL_MAX_CHUNKS);
                chunks = merged;
                voiceFrames = Math.max(voiceFrames, Math.min(TAIL_MAX_CHUNKS, tailVoiceFrames));
                tailChunks = [];
                tailVoiceFrames = 0;
                lastVoiceAt = Date.now();
                silenceStartedAt = Date.now();
                dbg("buffered customer speech released chunks=" + chunks.length);
                scheduleReleaseFlush();
            }, Math.max(100, waitMs));
        };

        const flushTurn = async (reason) => {
            if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
            if (ended || controller.isEnded(ctx)) {
                resetTurnState();
                return;
            }
            // Serialize turns: never let two STT/LLM/speak pipelines overlap on
            // the same call (Telnyx rejects overlapping speak with 90045).
            if (processing) {
                pendingFlush = true;
                if (chunks.length > 200) chunks = chunks.slice(-200);
                return;
            }
            if (!ctx || chunks.length < 4 || voiceFrames < 6) {
                dbg("skip flush " + reason + " chunks=" + chunks.length + " voiced=" + voiceFrames + " ctx=" + !!ctx);
                chunks = [];
                silenceStartedAt = 0;
                voiceFrames = 0;
                pendingFlush = false;
                return;
            }

            // Telnyx does not guarantee media frame order. Sort before building
            // the WAV so STT hears words in the right sequence.
            const ordered = chunks.slice().sort(
                (a, b) => (a.seq - b.seq) || (a.ts - b.ts)
            );
            // Drop long trailing silence (keep <= 200ms) so STT processes only
            // the customer's actual speech instead of up to 9s of line hiss.
            let lastVoiced = -1;
            for (let i = ordered.length - 1; i >= 0; i--) {
                if (rms16(ordered[i].buf) > 240) { lastVoiced = i; break; }
            }
            const trimmed = lastVoiced >= 0 ? ordered.slice(0, Math.min(ordered.length, lastVoiced + 11)) : ordered;
            const pcm = trimmed.map((f) => f.buf);
            chunks = [];
            silenceStartedAt = 0;
            turnStartedAt = 0;
            voiceFrames = 0;
            processing = true;
            pendingFlush = false;

            try {
                dbg("turn " + reason + " chunks=" + pcm.length + " frames=" + mediaFrames);
                const sttStartedAt = Date.now();
                const text = await telnyx.transcribeGemini(pcm, sampleRate);
                const sttMs = Date.now() - sttStartedAt;
                if (text) {
                    // Never persist raw customer speech in streamDebug (it is
                    // returned by /api/calls). Keep timing + length only.
                    dbg("stt " + sttMs + "ms chars=" + text.length);
                    await controller.processTurn(text, ctx);
                } else {
                    dbg("stt empty " + sttMs + "ms");
                }
            } catch (err) {
                console.error("Telnyx turn error:", err.message);
                dbg("turn error: " + err.message);
            } finally {
                processing = false;
                await persistDebug();
                if (ended || controller.isEnded(ctx)) { resetTurnState(); return; }
                // Anything captured during STT/LLM/TTS belongs to the next turn.
                if (controller.isSpeaking(ctx)) {
                    tailChunks = chunks.concat(tailChunks).slice(-TAIL_MAX_CHUNKS);
                    tailVoiceFrames = Math.min(TAIL_MAX_CHUNKS, tailVoiceFrames + voiceFrames);
                    chunks = [];
                    voiceFrames = 0;
                    pendingFlush = false;
                    scheduleTailFlush(Math.max(100, (ctx.speakingUntil || 0) - Date.now() + 100));
                } else if (pendingFlush && chunks.length >= 4 && voiceFrames >= 6 && lastVoiceAt) {
                    const debounce = Math.max(0, ENDPOINT_MS - (Date.now() - lastVoiceAt));
                    setTimeout(() => {
                        if (!ended && !controller.isEnded(ctx) && !controller.isSpeaking(ctx)) {
                            flushTurn("queued").catch(() => {});
                        }
                    }, debounce);
                } else {
                    chunks = [];
                    voiceFrames = 0;
                    silenceStartedAt = 0;
                    pendingFlush = false;
                }
            }
        };

        ws.on("message", async (raw) => {
            let event = null;
            try {
                event = JSON.parse(raw.toString());
            } catch (_) {
                return;
            }

            const eventSid =
                event.stream_id ||
                (event.payload && event.payload.stream_id) ||
                (event.stream && event.stream.stream_id) ||
                (event.start && event.start.stream_id);

            // IMPORTANT: Telnyx sends its own UUID as stream_id in frames. Do not
            // overwrite our signed `ai-<callId>` stream id with it. Context is
            // already resolved from the signed query string at connect time.
            if (!ctx && eventSid) {
                const mapped = controller.activeCalls.get(eventSid) || null;
                if (mapped) {
                    ctx = mapped;
                    streamId = eventSid;
                    dbg("ctx resolved from event stream_id");
                } else {
                    const state =
                        (event.start && event.start.client_state) ||
                        (event.payload && event.payload.client_state) ||
                        event.client_state;
                    if (typeof state === "string" && state) {
                        try {
                            const decoded = JSON.parse(Buffer.from(state, "base64").toString("utf8"));
                            if (decoded && decoded.callId) {
                                for (const [key, value] of controller.activeCalls.entries()) {
                                    if (String(value.callId) === String(decoded.callId)) {
                                        ctx = value;
                                        streamId = key;
                                        dbg("ctx resolved from client_state callId");
                                        break;
                                    }
                                }
                            }
                        } catch (_) {
                            // Defensive: client_state is attacker-influenced.
                        }
                    }
                }
            }

            const evt = String(event.event || "").toLowerCase();

            if (evt === "connected" || evt === "start") {
                const mf = event.start && event.start.media_format;
                if (mf && mf.encoding) {
                    codec = String(mf.encoding).toLowerCase();
                    const rate = Number(mf.sample_rate);
                    if (Number.isFinite(rate) && rate >= 8000 && rate <= 48000) sampleRate = rate;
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
                        const asAlaw = rms16(decodeALaw(buf));
                        if (!codec) {
                            if (asPcm > 6000 && asAlaw < asMu) codec = "pcma";
                            else if (asPcm > 6000 && asMu < 4000) codec = "pcmu";
                            else codec = "l16";
                        }
                        dbg("first frame codec=" + codec + " asPcm=" + Math.round(asPcm) + " asMu=" + Math.round(asMu) + " asAlaw=" + Math.round(asAlaw) + " bytes=" + buf.length);
                    }
                    if (codec.indexOf("pcma") !== -1 || codec.indexOf("alaw") !== -1) {
                        buf = decodeALaw(buf);
                    } else if (codec.indexOf("pcmu") !== -1 || codec.indexOf("mulaw") !== -1) {
                        buf = decodeMuLaw(buf);
                    }
                    mediaFrames++;

                    const mediaObj = event.media || event.audio || {};
                    const track = String(mediaObj.track || "").toLowerCase();
                    const seq = Number(mediaObj.sequence_number != null ? mediaObj.sequence_number : (event.sequence_number != null ? event.sequence_number : 0)) || 0;
                    const ts = Number(mediaObj.timestamp != null ? mediaObj.timestamp : (event.timestamp != null ? event.timestamp : 0)) || 0;

                    if (mediaFrames <= 2) {
                        dbg("frame " + mediaFrames + " track=" + track + " rms=" + Math.round(rms16(buf)));
                    }
                    // Only customer (inbound) audio goes to STT and fallback
                    // recording. If Telnyx falls back to both_tracks, outbound
                    // TTS would otherwise be transcribed as fake customer turns.
                    if (track === "outbound") return;

                    if (recordBytes < RECORD_MAX) {
                        recordChunks.push(Buffer.from(buf));
                        recordBytes += buf.length;
                    }

                    // Adaptive energy gate on decoded 16-bit PCM. Line hiss and
                    // background noise raise the floor, so noise never becomes a
                    // fake customer turn while real speech still passes easily.
                    const level = rms16(buf);
                    const now = Date.now();
                    if (level < 600) {
                        noiseFloor = Math.min(500, Math.max(120, Math.min(noiseFloor, level) * 0.995 + level * 0.005));
                    }
                    // Lower gate so soft Urdu/Roman Urdu consonants are not
                    // dropped before STT while line hiss (~8 rms) stays muted.
                    const voiceThreshold = Math.max(260, noiseFloor * 2.2);
                    const isVoice = level > voiceThreshold;

                    // Buffer customer speech during AI audio instead of dropping
                    // it. Once call.speak.ended (or the fallback timer) clears
                    // the mute, those words are replayed into turn detection.
                    if (controller.isSpeaking(ctx)) {
                        if (isVoice) {
                            if (tailChunks.length < 180) tailChunks.push({ seq, ts, buf });
                            tailVoiceFrames++;
                            scheduleTailFlush(Math.max(100, (ctx.speakingUntil || 0) - now + 100));
                        } else if (tailChunks.length && tailChunks.length < 180) {
                            tailChunks.push({ seq, ts, buf }); // trailing silence
                        }
                        return;
                    }
                    if (controller.isEnded(ctx)) return;

                    if (isVoice) {
                        if (!lastVoiceAt) {
                            turnStartedAt = now;
                            voiceFrames = 0;
                        }
                        lastVoiceAt = now;
                        silenceStartedAt = 0;
                        voiceFrames++;
                        if (chunks.length < 300) chunks.push({ seq, ts, buf });
                    } else if (lastVoiceAt) {
                        if (!silenceStartedAt) silenceStartedAt = now;
                        if (chunks.length < 300) chunks.push({ seq, ts, buf }); // trailing silence
                    }

                    // Short, time-based cap. The old byte cap was ~24s for 8-bit
                    // G.711 and made Gemini hallucinate from long silent buffers.
                    if (turnStartedAt && now - turnStartedAt > 8000) {
                        await flushTurn("max-duration");
                        return;
                    }

                    // 250ms endpointing keeps the AI's reply gap near ~2.5s.
                    // The release-confirm timer prevents buffered tail speech
                    // from firing while the customer is still speaking.
                    const silenceMs = silenceStartedAt ? (now - silenceStartedAt) : 0;
                    if (chunks.length >= 4 && voiceFrames >= 6 && lastVoiceAt && silenceMs > ENDPOINT_MS) {
                        await flushTurn("silence");
                    }
                }
                return;
            }

            if (evt.includes("vad") && (evt.includes("stop") || evt.includes("speech_end"))) {
                // A VAD stop can fire on a brief mid-sentence pause. Only flush
                // when the customer has actually been quiet past the endpoint.
                if (controller.isSpeaking(ctx)) return;
                if (lastVoiceAt && (Date.now() - lastVoiceAt) < ENDPOINT_MS) return;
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
            dbg("socket closed code=" + code + " frames=" + mediaFrames);
            // Mark ended BEFORE flushing so a hangup webhook that already
            // cleared activeCalls cannot trigger a stale post-hangup turn.
            ended = true;
            await flushTurn("close").catch(() => {});
            resetTurnState();

            // Fallback: if Telnyx native recording never arrived, save the
            // inbound (customer) audio we captured from the media stream.
            try {
                if (ctx && ctx.callId && ctx.userId && recordChunks.length) {
                    const call = await Call.findById(ctx.callId).select("hasRecording").lean();
                    if (call && !call.hasRecording) {
                        const wavBase64 = telnyx.buildWavBase64(recordChunks, sampleRate);
                        await recordingService.saveRecordingBuffer({
                            callId: ctx.callId,
                            userId: ctx.userId,
                            buffer: Buffer.from(wavBase64, "base64"),
                            format: "wav",
                            source: "media-stream-fallback"
                        });
                        dbg("fallback recording saved");
                    }
                }
            } catch (recErr) {
                console.error("Fallback recording save error:", recErr.message);
                dbg("fallback recording error: " + recErr.message);
            }

            await persistDebug();
            chunks = [];
            recordChunks.length = 0;
            ended = true;
        });
    });
};

module.exports = { router, attachWebSocket };