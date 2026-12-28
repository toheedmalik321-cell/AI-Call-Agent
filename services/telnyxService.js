const { GoogleGenAI } = require("@google/genai");
const OpenAI = require("openai");
const { toFile } = require("openai/uploads");
const crypto = require("crypto");

// ==========================================
// Telnyx Call Control / Voice API client
// ==========================================

const API_BASE = "https://api.telnyx.com/v2";

const getApiKey = () => process.env.TELNYX_API_KEY || "";
const getConnectionId = () => process.env.TELNYX_CONNECTION_ID || "";
const getBaseUrl = () => {
    const raw = (process.env.TELNYX_WEBHOOK_URL || "https://ai-call-agent-qlee.onrender.com").trim();
    // Accept either a base URL or a full /telnyx/incoming URL to avoid double-paths.
    return raw.replace(/\/+$/, "").replace(/\/telnyx\/incoming$/i, "");
};

const hasTelnyx = () => Boolean(getApiKey() && getConnectionId() && process.env.TELNYX_PHONE_NUMBER);

// Optional Telnyx SMS: requires TELNYX_SMS_ENABLED=true AND a Messaging Profile
// assigned to TELNYX_PHONE_NUMBER in the Telnyx dashboard (10DLC/A2P).
const hasMessaging = () =>
    Boolean(getApiKey() && process.env.TELNYX_PHONE_NUMBER && process.env.TELNYX_SMS_ENABLED === "true");

const formatE164 = (raw) => {
    let to = String(raw || "").replace(/[\s()\-]/g, "");
    if (to.startsWith("00")) to = "+" + to.slice(2);
    if (to && !to.startsWith("+")) {
        if (/^03\d{9}$/.test(to)) to = "+92" + to.slice(1);
        else if (/^3\d{9}$/.test(to)) to = "+92" + to;
        else if (/^1\d{10}$/.test(to)) to = "+1" + to;
        else to = "+" + to;
    }
    return /^\+[1-9]\d{6,14}$/.test(to) ? to : "";
};

// Send the order / appointment details by Telnyx SMS.
const sendSms = (to, text) => {
    const destination = formatE164(to);
    const sender = formatE164(process.env.TELNYX_PHONE_NUMBER);
    const body = String(text || "").trim().slice(0, 450);
    if (!destination || !sender || !body) return Promise.reject(new Error("Invalid SMS destination, sender or empty body"));
    return api("POST", "/messages", {
        from: sender,
        to: destination,
        text: body
    });
};

// ==========================================
// Media-stream URL auth
// The WebSocket endpoint is public by nature, so we sign the stream URL with
// an HMAC derived from JWT_SECRET. Telnyx echoes the query string back when it
// opens the socket, letting us reject unknown/forged connections.
// ==========================================

const streamToken = (streamId) => {
    const secret = process.env.JWT_SECRET || "";
    if (!secret || !streamId) return "";
    return crypto
        .createHmac("sha256", secret)
        .update("telnyx-media:" + streamId, "utf8")
        .digest("hex");
};

const mediaStreamUrl = (streamId) => {
    const base = getBaseUrl();
    const ws =
        (base.startsWith("https") ? "wss://" : "ws://") +
        base.replace(/^https?:\/\//, "") +
        "/telnyx/media-stream";
    return (
        ws +
        "?stream=" +
        encodeURIComponent(streamId) +
        "&token=" +
        encodeURIComponent(streamToken(streamId))
    );
};

const verifyMediaStreamToken = (streamId, token) => {
    // Development convenience: no secret configured -> allow (signature checks
    // are enforced once JWT_SECRET exists, which production requires).
    if (!process.env.JWT_SECRET) return true;

    const expected = streamToken(streamId);
    if (!expected || typeof token !== "string" || !token) return false;

    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(token, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const API_TIMEOUT_MS = 12000;

const api = async (method, path, body) => {
    let res;
    try {
        res = await fetch(API_BASE + path, {
            method,
            headers: {
                Authorization: "Bearer " + getApiKey(),
                "Content-Type": "application/json"
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(API_TIMEOUT_MS)
        });
    } catch (err) {
        const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
        const wrapped = new Error(
            timeout
                ? `Telnyx API timed out after ${API_TIMEOUT_MS}ms (${method} ${path})`
                : `Telnyx API request failed (${method} ${path}): ${err.message}`
        );
        wrapped.status = timeout ? 504 : 0;
        throw wrapped;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
        const first = json && json.errors && json.errors[0];
        const err = new Error((first && first.detail) || `Telnyx API ${res.status}`);
        if (first && first.code) err.code = String(first.code);
        err.status = res.status;
        throw err;
    }
    return json;
};

// ==========================================
// Outbound call (browser -> customer phone)
// ==========================================

const makeOutboundCall = async ({ to, from, userId, callId, agentId, previewVoice }) => {
    // Create Call (POST /v2/calls) does NOT accept `custom_headers` - that field
    // is only valid on call control commands (answer, refer, etc.). Telnyx
    // echoes `client_state` back on every webhook, so use a base64 JSON blob
    // to carry our user/call correlation instead.
    const state = {
        userId: String(userId || ""),
        callId: String(callId || ""),
        agentId: String(agentId || "")
    };
    if (previewVoice) {
        state.preview = true;
        state.voice = previewVoice;
    }
    const clientState = Buffer.from(JSON.stringify(state), "utf8").toString("base64");
    const normalizedTo = formatE164(to);
    const normalizedFrom = formatE164(from);
    if (!normalizedTo || !normalizedFrom) {
        throw new Error("Telnyx requires E.164 'to' and 'from' numbers (e.g. +923001234567)");
    }

    const body = {
        connection_id: getConnectionId(),
        to: normalizedTo,
        from: normalizedFrom,
        client_state: clientState,
        // We return a small JSON array so the call starts even before events
        webhook_url: getBaseUrl() + "/telnyx/incoming",
        webhook_url_method: "POST"
    };
    const json = await api("POST", "/calls", body);
    return (json && json.data) || {};
};

// ==========================================
// Call Control commands
// ==========================================

// Telnyx TTS is an English voice: digits and abbreviations are pronounced
// badly ("1,200" / "PKR"). Convert them to speakable English before sending.
const SPEECH_ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight",
    "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
    "sixteen", "seventeen", "eighteen", "nineteen"
];
const SPEECH_TENS = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
    "eighty", "ninety"
];

const numberToWords = (value) => {
    let n = Math.floor(Number(value));
    if (!Number.isFinite(n) || n < 0) return String(value);
    if (n === 0) return "zero";

    const under1000 = (x) => {
        const words = [];
        if (x >= 100) {
            words.push(SPEECH_ONES[Math.floor(x / 100)] + " hundred");
            x %= 100;
        }
        if (x >= 20) {
            const ten = SPEECH_TENS[Math.floor(x / 10)];
            words.push(x % 10 ? ten + "-" + SPEECH_ONES[x % 10] : ten);
        } else if (x > 0) {
            words.push(SPEECH_ONES[x]);
        }
        return words.join(" ");
    };

    const parts = [];
    const billion = Math.floor(n / 1e9); n %= 1e9;
    const million = Math.floor(n / 1e6); n %= 1e6;
    const thousand = Math.floor(n / 1e3); n %= 1e3;
    if (billion) parts.push(under1000(billion) + " billion");
    if (million) parts.push(under1000(million) + " million");
    if (thousand) parts.push(under1000(thousand) + " thousand");
    if (n) parts.push(under1000(n));
    return parts.join(" ");
};

const normalizeForSpeech = (text) =>
    String(text || "")
        .replace(/\bPKR\b/gi, "Pakistani rupees")
        .replace(/\bUSD\b/gi, "US dollars")
        .replace(/\$/g, "")
        .replace(/\b\d+(?:,\d{3})*(?:\.\d+)?\b/g, (m) => numberToWords(m.replace(/,/g, "")))
        .replace(/%/g, " percent")
        .replace(/[#*`_~\[\]<>{}|]/g, " ")
        .replace(/\s+/g, " ")
        .trim();

// === Voice configuration ===
// Modern Telnyx Ultra neural voices — natural, human-like, conversational
// speech (NOT legacy telecom/IVR franchise tones). All IDs are verified against
// the live /v2/text-to-speech/voices endpoint and produce real audio through
// both /text-to-speech/speech and Call Control /actions/speak.
const VOICE_STYLE = {
    // Casual, friendly, effortless modern American female
    female: "Telnyx.Ultra.1ac31ebd-9113-405b-9d80-4a4bbbeea91c",
    // Relaxed, natural, genuine modern American male
    male: "Telnyx.Ultra.17488b72-f815-44d8-bdd9-869971c3ec06"
};

// Legacy/generic aliases map to modern Ultra voices (preserving gender).
const VOICE_MAP = {
    // Female aliases
    alice: VOICE_STYLE.female,
    woman: VOICE_STYLE.female,
    female: VOICE_STYLE.female,
    cindy: "Telnyx.Ultra.0a9a5903-0a30-4d2e-b6b6-891f73d4b4e0",
    quinn: "Telnyx.Ultra.64b2a604-f0de-449f-9d90-255602357c05",
    "telnyx.kokorotts.af": VOICE_STYLE.female,

    // Male aliases
    man: VOICE_STYLE.male,
    male: VOICE_STYLE.male,
    nolan: VOICE_STYLE.male,
    graham: "Telnyx.Ultra.01fd7d67-d2a0-4e4e-8c48-42611c71a926",
    kurt: "Telnyx.Ultra.373e661a-f0ef-4e34-a09e-183184a443e6",
    "telnyx.kokorotts.am": VOICE_STYLE.male
};

// Known-broken IDs from older configs (bare model voice IDs are silent).
const INVALID_VOICE_IDS = new Set([
    "telnyx.kokorotts.af",
    "telnyx.kokorotts.am",
    "telnyx.ultra",
    "telnyx.kokorotts"
]);

// Any full <Provider>.<Model>.<VoiceId> hosted Telnyx ID (including all
// 1,271 Ultra UUID voices and the 36 KokoroTTS voices) is allowed through.
const VALID_HOSTED_VOICE_RE =
    /^Telnyx\.(?:Ultra|KokoroTTS|Bayan|Sukhan|LibriTTS|Qwen3TTS)\.[A-Za-z0-9_-]{2,}$/;

// Live Telnyx KokoroTTS voice catalog (36 hosted voices). Only these are
// allowed as pass-through so a stale/bad voice never silences a call again.
const VALID_KOKORO_VOICES = new Set([
    "Telnyx.KokoroTTS.af_alloy", "Telnyx.KokoroTTS.af_aoede",
    "Telnyx.KokoroTTS.af_bella", "Telnyx.KokoroTTS.af_heart",
    "Telnyx.KokoroTTS.af_jessica", "Telnyx.KokoroTTS.af_kore",
    "Telnyx.KokoroTTS.af_nova", "Telnyx.KokoroTTS.af_river",
    "Telnyx.KokoroTTS.af_sarah", "Telnyx.KokoroTTS.af_sky",
    "Telnyx.KokoroTTS.am_adam", "Telnyx.KokoroTTS.am_echo",
    "Telnyx.KokoroTTS.am_eric", "Telnyx.KokoroTTS.am_fenrir",
    "Telnyx.KokoroTTS.am_liam", "Telnyx.KokoroTTS.am_michael",
    "Telnyx.KokoroTTS.am_onyx", "Telnyx.KokoroTTS.am_puck",
    "Telnyx.KokoroTTS.am_santa",
    "Telnyx.KokoroTTS.bf_alice", "Telnyx.KokoroTTS.bf_emma",
    "Telnyx.KokoroTTS.bf_isabella", "Telnyx.KokoroTTS.bf_lily",
    "Telnyx.KokoroTTS.bm_daniel", "Telnyx.KokoroTTS.bm_fable",
    "Telnyx.KokoroTTS.bm_george", "Telnyx.KokoroTTS.bm_lewis",
    "Telnyx.KokoroTTS.ef_dora", "Telnyx.KokoroTTS.em_alex",
    "Telnyx.KokoroTTS.em_santa", "Telnyx.KokoroTTS.ff_siwis",
    "Telnyx.KokoroTTS.if_sara", "Telnyx.KokoroTTS.im_nicola",
    "Telnyx.KokoroTTS.pf_dora", "Telnyx.KokoroTTS.pm_alex",
    "Telnyx.KokoroTTS.pm_santa"
]);

// Resolve any saved voice value to a real, hosted Telnyx voice ID.
const resolveVoice = (voice) => {
    const raw = String(voice || process.env.TELNYX_TTS_VOICE || "").trim();
    if (!raw) return VOICE_STYLE.female;
    const lower = raw.toLowerCase();
    if (VOICE_MAP[lower]) return VOICE_MAP[lower];
    if (INVALID_VOICE_IDS.has(lower)) return VOICE_STYLE.female;
    if (VALID_KOKORO_VOICES.has(raw)) return raw;
    if (VALID_HOSTED_VOICE_RE.test(raw)) return raw;
    // Old provider IDs (Polly/NaturalHD/etc.): keep the intended gender.
    if (/matthew|male|nolan|graham|kurt|am_/i.test(raw)) return VOICE_STYLE.male;
    return VOICE_STYLE.female;
};

// Live catalog straight from Telnyx: GET /v2/text-to-speech/voices
// Used by the in-app Voice Library so users can see every hosted voice on
// their own Telnyx account (1,271 Ultra + 36 KokoroTTS + others).
let CATALOG_CACHE = null;
let CATALOG_CACHE_AT = 0;
const CATALOG_TTL_MS = 5 * 60 * 1000;

const fetchCatalog = async () => {
    if (CATALOG_CACHE && Date.now() - CATALOG_CACHE_AT < CATALOG_TTL_MS) {
        return CATALOG_CACHE;
    }
    const json = await api("GET", "/text-to-speech/voices?provider=telnyx");
    CATALOG_CACHE = Array.isArray(json && json.voices) ? json.voices : [];
    CATALOG_CACHE_AT = Date.now();
    return CATALOG_CACHE;
};

const listVoices = async ({ provider = "telnyx", language = "", modelId = "", search = "", limit = 1500 } = {}) => {
    const all = await fetchCatalog();
    const q = String(search || "").trim().toLowerCase();

    // The live endpoint returns the whole catalog (~1,436 voices) and ignores
    // filter params, so filter defensively on our side.
    const voices = all.filter((v) => {
        if (!v || !v.id || v.hosted === false || v.deprecated) return false;
        if (provider && String(v.provider || "") !== provider) return false;
        if (language && String(v.language || "") !== language) return false;
        if (modelId && String(v.model_id || "") !== modelId) return false;
        if (q) {
            return [v.id, v.name, v.label, v.accent, v.language, v.gender, v.model_id]
                .some((field) => String(field || "").toLowerCase().includes(q));
        }
        return true;
    });

    const max = Math.min(2000, Math.max(1, Number(limit) || 1500));
    return voices.slice(0, max).map((v) => ({
        id: String(v.id),
        name: String(v.name || v.id),
        label: String(v.label || ""),
        gender: String(v.gender || ""),
        language: String(v.language || ""),
        accent: String(v.accent || ""),
        modelId: String(v.model_id || ""),
        provider: String(v.provider || ""),
        kokoro: String(v.model_id || "") === "KokoroTTS"
    }));
};

// Instant browser voice sample — real Telnyx hosted audio over HTTP.
// POST /v2/text-to-speech/speech returns raw audio/mpeg bytes; no phone call
// and no call minutes are used, so users can preview any voice for free.
const VOICE_SAMPLE_CACHE = new Map();
const VOICE_SAMPLE_CACHE_MAX = 80;

const synthesizeSpeech = async (voice, text) => {
    const resolved = resolveVoice(voice);
    const payload = String(text || "Hello! This is how your AI voice will sound.").trim().substring(0, 180);
    const key = resolved + "\u0000" + payload;
    const cached = VOICE_SAMPLE_CACHE.get(key);
    if (cached) return cached;

    const MAX_SAMPLE_BYTES = 3 * 1024 * 1024;
    const res = await fetch(API_BASE + "/text-to-speech/speech", {
        method: "POST",
        headers: {
            Authorization: "Bearer " + getApiKey(),
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            voice: resolved,
            text: payload,
            output_type: "binary_output"
        }),
        signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        const first = json && json.errors && json.errors[0];
        const err = new Error((first && first.detail) || `Telnyx TTS ${res.status}`);
        err.status = res.status;
        throw err;
    }

    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_SAMPLE_BYTES) {
        throw new Error("Voice sample is too large to stream");
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_SAMPLE_BYTES) {
        throw new Error("Voice sample is too large to stream");
    }
    const result = {
        buffer,
        contentType: res.headers.get("content-type") || "audio/mpeg",
        voice: resolved
    };
    if (VOICE_SAMPLE_CACHE.size >= VOICE_SAMPLE_CACHE_MAX) {
        VOICE_SAMPLE_CACHE.delete(VOICE_SAMPLE_CACHE.keys().next().value);
    }
    VOICE_SAMPLE_CACHE.set(key, result);
    return result;
};

const sendSpeak = async (callControlId, text, voice) => {
    const payload = normalizeForSpeech(text).substring(0, 600);
    if (!payload) return { skipped: true };

    // Telnyx Call Control speak expects `payload` + `payload_type:"text"` and a
    // valid provider voice id. Do NOT pass stop:"current": an overlapping turn
    // would cancel the previous reply mid-sentence (callers heard cut-off AI
    // lines like "Good morning! It is great to have you with").
    const resolved = resolveVoice(voice);
    const body = {
        payload,
        payload_type: "text",
        voice: resolved
    };
    // Modern Ultra voices carry their own language/accent. Forcing en-US can
    // conflict with British/Indian Ultra voices or non-English catalog voices.
    if (!/^Telnyx\.Ultra\./i.test(resolved)) {
        body.language = process.env.TELNYX_TTS_LANGUAGE || "en-US";
    }

    let result = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            result = await api("POST", `/calls/${callControlId}/actions/speak`, body);
            break;
        } catch (err) {
            // 90045 / 409 = a previous TTS action is still in progress. Telnyx
            // rejects overlapping speak commands instead of queueing them; wait
            // up to ~2s (5 x 400ms) for the previous reply to finish.
            const busy =
                String(err.code) === "90045" ||
                err.status === 409 ||
                /in progress|already (?:in|being)|busy/i.test(err.message || "");
            if (attempt < 4 && busy) {
                console.warn("[telnyx] speak busy, retrying in 400ms:", err.message);
                await new Promise((r) => setTimeout(r, 400));
                continue;
            }
            throw err;
        }
    }
    console.log("Telnyx speak sent:", {
        callControlId,
        voice: body.voice,
        chars: payload.length
    });
    return result;
};

const sendHangup = (callControlId) => {
    return api("POST", `/calls/${callControlId}/actions/hangup`, {});
};

// Read authoritative call state / billed duration from Telnyx so the spend
// ledger never has to guess whether a webhook was lost or a call is still live.
const getCallDetails = async (callControlId) => {
    if (!callControlId || !getApiKey()) return null;
    try {
        const json = await api("GET", `/calls/${encodeURIComponent(callControlId)}`);
        return (json && json.data) || null;
    } catch (err) {
        console.error("Telnyx getCallDetails error:", err.message);
        return null;
    }
};

// Extract billed seconds from Telnyx call details when available.
const getBilledSeconds = (details) => {
    if (!details) return null;
    const direct = Number(details.billed_duration ?? details.billed_duration_secs);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    const start = Date.parse(details.start_time || "");
    const end = Date.parse(details.end_time || "");
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        return Math.round((end - start) / 1000);
    }
    return null;
};

const CALL_STATE_ENDED = new Set([
    "ended", "completed", "failed", "busy", "no-answer", "canceled", "cancelled", "rejected"
]);

const sendMediaStreamStart = async (callControlId, streamId, wsUrl) => {
    // Telnyx Call Control action is /actions/streaming_start.
    // Request linear PCM so Gemini STT gets clean audio. Fallback to defaults.
    const attempts = [
        {
            stream_url: wsUrl,
            stream_track: "inbound_track",
            // G.711 PCMU; Telnyx can transcode PCMA->PCMU. L16 is not a valid
            // streaming_start codec and caused a wasted first attempt.
            stream_codec: "PCMU"
        },
        {
            stream_url: wsUrl,
            stream_track: "inbound_track"
        },
        {
            stream_url: wsUrl,
            stream_track: "both_tracks"
        }
    ];

    let lastErr = null;
    for (const body of attempts) {
        try {
            const result = await api("POST", `/calls/${callControlId}/actions/streaming_start`, body);
            // Never log `body`: it contains the signed media-stream URL token.
            console.log("Telnyx streaming_start ok:", {
                callControlId, streamId,
                stream_track: body.stream_track,
                stream_codec: body.stream_codec || "default"
            });
            return result;
        } catch (err) {
            lastErr = err;
            console.error("Telnyx streaming_start failed:", err.message, {
                callControlId, stream_track: body.stream_track,
                stream_codec: body.stream_codec || "default"
            });
        }
    }
    throw lastErr || new Error("streaming_start failed");
};

// Start native Telnyx call recording BEFORE streaming_start: Telnyx rejects
// record_start with 90045 ("Media Streaming is used") if a stream is active.
// `recording_track: "both"` captures both the customer and the AI voice.
const startRecording = async (callControlId, state = {}) => {
    const clientState = Buffer.from(JSON.stringify(state), "utf8").toString("base64");
    const body = {
        format: "mp3",
        channels: "single",
        recording_track: "both",
        play_beep: false,
        client_state: clientState,
        command_id: "rec-" + callControlId
    };
    return api("POST", `/calls/${encodeURIComponent(callControlId)}/actions/record_start`, body);
};

const sendMediaStreamStop = (callControlId, streamId) => {
    return api("POST", `/calls/${callControlId}/actions/media_stream_stop`, {
        stream_id: streamId
    });
};

// ==========================================
// Transcribe audio (raw PCM chunks) via Gemini
// ==========================================

const buildWavBase64 = (pcmChunks, sampleRate = 8000) => {
    // Merge raw signed 16-bit PCM (mono) into a WAV file
    const pcm = Buffer.concat(pcmChunks);
    const channels = 1;
    const bits = 16;
    const dataSize = pcm.length;
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * channels * bits / 8, 28);
    header.writeUInt16LE(channels * bits / 8, 32);
    header.writeUInt16LE(bits, 34);
    header.write("data", 36);
    header.writeUInt32LE(dataSize, 40);
    return Buffer.concat([header, pcm]).toString("base64");
};

let geminiClient = null;
const getGemini = () => {
    const key = process.env.GEMINI_CALL_API_KEY || process.env.GEMINI_API_KEY;
    if (!key) return null;
    if (!geminiClient) {
        geminiClient = new GoogleGenAI({ apiKey: key });
    }
    return geminiClient;
};

const cleanTranscript = (text) => {
    const cleaned = String(text || "")
        .replace(/<[^>]{0,40}>/g, "")
        .replace(/\[[^\]]{0,40}\]/g, "")
        .trim();
    if (!/[\p{L}\p{N}]/u.test(cleaned) ||
        /^(?:inaudible|unintelligible|noise|static|silence|background noise|unclear)[.!?\s]*$/i.test(cleaned)) {
        return "";
    }
    return cleaned;
};

// Keep phone-call STT bounded so a slow provider never adds seconds of dead air.
const withTimeout = (promise, ms, label) => {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms);
        })
    ]);
};

// Telnyx usually streams 8kHz G.711 (narrowband). Most STT models are trained
// on 16kHz PCM; linear interpolation avoids narrowband resampling artifacts and
// makes Urdu/Roman Urdu consonants noticeably clearer. Works for any input rate.
const resampleTo16k = (pcm, inputRate = 8000) => {
    const frames = Math.floor(pcm.length / 2);
    if (!frames) return pcm;
    const rate = Number.isFinite(Number(inputRate)) && Number(inputRate) > 0 ? Number(inputRate) : 8000;
    if (rate === 16000) return pcm;
    const ratio = 16000 / rate;
    const outFrames = Math.max(1, Math.round(frames * ratio));
    const out = Buffer.alloc(outFrames * 2);
    for (let i = 0; i < outFrames; i++) {
        const pos = i / ratio;
        const lo = Math.min(frames - 1, Math.floor(pos));
        const hi = Math.min(frames - 1, lo + 1);
        const frac = pos - lo;
        const a = pcm.readInt16LE(lo * 2);
        const b = pcm.readInt16LE(hi * 2);
        out.writeInt16LE(Math.round(a + (b - a) * frac), i * 2);
    }
    return out;
};

// Roman Urdu / Urdu / Hindi phone-call hint for STT. Never force language=en:
// that makes the model hallucinate random English, Cyrillic or Arabic words
// when a Pakistani customer speaks Roman Urdu.
const STT_PROMPT =
    "Phone call from Pakistan. The caller may speak English, Roman Urdu (Urdu/Hindi in Latin letters), or a mix, e.g. " +
    "'salam', 'bataiye', 'kitne ka hai', 'mujhe laptop chahiye', 'appointment book karna hai', 'thoda ruk jaiye'. " +
    "Transcribe the caller's exact words in the same script they used. For Roman Urdu keep Latin letters exactly as spoken — " +
    "do NOT translate to English and do NOT use Cyrillic or Arabic script. Ignore the AI agent's voice. If no clear speech, output nothing.";

const isGarbledScript = (text) =>
    /[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F]/u.test(String(text || ""));

const transcribeGemini = async (pcmChunks, inputSampleRate = 8000) => {
    const startedAt = Date.now();
    const rawPcm = Buffer.concat(pcmChunks);
    // Energy gate: a Roman Urdu prompt can make STT hallucinate an example
    // phrase on pure line hiss. Never spend an API call on near-silent audio.
    let energySum = 0;
    const samples = Math.floor(rawPcm.length / 2);
    for (let i = 0; i < samples; i++) energySum += Math.abs(rawPcm.readInt16LE(i * 2));
    const minSamples = Math.round(160 * (Number(inputSampleRate) || 8000) / 8000);
    if (samples < minSamples || energySum / samples < 180) {
        console.log("Transcription: (silent) (energy gate)");
        return "";
    }
    const pcm16k = resampleTo16k(rawPcm, inputSampleRate);
    const wavBase64 = buildWavBase64([pcm16k], 16000);
    const wavBuffer = Buffer.from(wavBase64, "base64");

    // OpenAI transcription is low-latency and returns an empty string on line
    // hiss/background noise instead of inventing "<noise>" or IVR digits.
    // Auto-detect language + Roman Urdu prompt: language:"en" garbled customers'
    // Roman Urdu speech into nonsense ("Boleh mamu", "Игралок", "Tábabajdeći").
    let openaiText = "";
    const openaiKey = process.env.OPENAI_CALL_API_KEY || process.env.OPENAI_API_KEY;
    if (openaiKey) {
        try {
            const client = new OpenAI({ apiKey: openaiKey, timeout: 1500, maxRetries: 0 });
            const file = await toFile(wavBuffer, "call.wav", { type: "audio/wav" });
            const result = await client.audio.transcriptions.create({
                model: "gpt-4o-mini-transcribe",
                file,
                prompt: STT_PROMPT
            });
            openaiText = cleanTranscript(result && result.text);
            console.log("Transcription:", openaiText || "(silent)", "(" + (Date.now() - startedAt) + "ms, openai)");
            if (openaiText && !isGarbledScript(openaiText)) return openaiText;
        } catch (err) {
            console.warn("[stt] openai failed:", err.message);
        }
    }

    const ai = getGemini();
    if (!ai) return openaiText || "";

    const contents = [
        {
            role: "user",
            parts: [
                { text: STT_PROMPT },
                { inlineData: { mimeType: "audio/wav", data: wavBase64 } }
            ]
        }
    ];

    for (const model of ["gemini-2.5-flash"]) {
        try {
            const response = await withTimeout(
                ai.models.generateContent({ model, contents }),
                1500,
                "gemini stt"
            );
            const text = response?.candidates?.[0]?.content?.parts?.[0]?.text || "";
            const cleaned = cleanTranscript(text);
            console.log("Transcription:", cleaned || "(silent)", "(" + (Date.now() - startedAt) + "ms, " + model + ")");
            return cleaned && !isGarbledScript(cleaned) ? cleaned : (openaiText || "");
        } catch (err) {
            console.warn("[stt] model", model, "failed:", err.message);
        }
    }
    return openaiText || "";
};

// ==========================================
// Parse webhook body -> name the important bits
// ==========================================

const parseWebhook = (body) => {
    // v2: { data: { event_type, payload: {...} } }   /   v1: { payload: { event_type, ... , call_control_id } }
    const data = (body && body.data) || body || {};
    const rootPayload = (body && body.payload) || {};

    const eventType = data.event_type || rootPayload.event_type || "";
    const payload = data.payload || rootPayload;
    const callControlId = payload.call_control_id || "";
    const callSessionId = payload.call_session_id || "";
    const callLegId = payload.call_leg_id || "";
    const to = payload.to || "";
    const from = payload.from || "";
    const hangupCause = payload.hangup_cause || payload.cause || "";
    const ending = payload.ending || "";
    const recordingUrls = payload.recording_urls || payload.public_recording_urls || {};
    const recordingId = payload.recording_id || "";
    const recordingFormat = payload.format || "";
    const billedDuration = Number(
        payload.billed_duration ?? payload.billed_duration_secs ?? 0
    ) || 0;
    const startTime = payload.start_time || "";
    const endTime = payload.end_time || "";

    // Call Control commands (answer/refer) may still send custom SIP headers.
    // Keep reading them for backward compatibility.
    let customHeaders = {};
    if (Array.isArray(payload.custom_headers)) {
        payload.custom_headers.forEach((h) => {
            if (h && h.name) customHeaders[h.name] = h.value;
        });
    }

    // Outbound calls created via POST /v2/calls carry our correlation data in
    // `client_state` (base64-encoded JSON). Decode defensively - webhooks are
    // attacker-influenced, so never trust their shape.
    let clientState = {};
    if (typeof payload.client_state === "string" && payload.client_state) {
        try {
            const decoded = JSON.parse(
                Buffer.from(payload.client_state, "base64").toString("utf8")
            );
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                clientState = decoded;
            }
        } catch (err) {
            clientState = {};
        }
    }

    return {
        eventType,
        callControlId,
        callSessionId,
        callLegId,
        to,
        from,
        hangupCause,
        ending,
        recordingUrls,
        recordingId,
        recordingFormat,
        billedDuration,
        startTime,
        endTime,
        clientState,
        customHeaders
    };
};

module.exports = {
    DEFAULT_VOICE: VOICE_STYLE.female,
    API_BASE,
    getApiKey,
    getConnectionId,
    getBaseUrl,
    hasTelnyx,
    hasMessaging,
    formatE164,
    sendSms,
    mediaStreamUrl,
    verifyMediaStreamToken,
    api,
    makeOutboundCall,
    resolveVoice,
    sendSpeak,
    sendHangup,
    getCallDetails,
    getBilledSeconds,
    CALL_STATE_ENDED,
    startRecording,
    sendMediaStreamStart,
    sendMediaStreamStop,
    buildWavBase64,
    transcribeGemini,
    parseWebhook,
    listVoices,
    synthesizeSpeech
};