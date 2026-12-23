const mongoose = require("mongoose");
const Call = require("../models/call");

// ==========================================
// Call recording persistence (MongoDB)
// Telnyx recording_urls expire after 10 minutes, so every recording is
// downloaded immediately and stored privately as binary data, then served
// through an authenticated /api/calls/:id/recording endpoint.
// ==========================================

const COLLECTION = "callrecordings";
const MAX_BYTES = 14 * 1024 * 1024; // stay safely below MongoDB's 16 MB BSON limit

const collection = () => mongoose.connection.db.collection(COLLECTION);

const MIME_BY_FORMAT = {
    mp3: "audio/mpeg",
    wav: "audio/wav"
};

const normalizeFormat = (format, contentType) => {
    const raw = String(format || "").toLowerCase();
    if (MIME_BY_FORMAT[raw]) return raw;
    if (String(contentType || "").includes("mpeg")) return "mp3";
    if (String(contentType || "").includes("wav")) return "wav";
    return "wav";
};

// Only allow Telnyx's S3 recorder buckets / public recording hosts.
// Webhook payloads are signature-verified, but an allowlist still prevents
// arbitrary URL fetches (SSRF) if a payload is ever replayed or malformed.
const isAllowedRecordingUrl = (raw) => {
    try {
        const u = new URL(String(raw || ""));
        if (u.protocol !== "https:") return false;
        const host = u.hostname.toLowerCase();
        return (
            host === "s3.amazonaws.com" ||
            /^[a-z0-9-]+\.s3\.amazonaws\.com$/.test(host) ||
            /^[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(host) ||
            host === "api.telnyx.com" ||
            host.endsWith(".telnyx.com")
        );
    } catch (_) {
        return false;
    }
};

const saveRecordingBuffer = async ({ callId, userId, buffer, format, source }) => {
    if (!callId || !userId || !Buffer.isBuffer(buffer) || !buffer.length) {
        throw new Error("Invalid recording payload");
    }
    if (buffer.length > MAX_BYTES) {
        throw new Error("Recording exceeds storage limit");
    }
    if (!mongoose.Types.ObjectId.isValid(callId) || !mongoose.Types.ObjectId.isValid(userId)) {
        throw new Error("Invalid recording ownership");
    }

    const recFormat = normalizeFormat(format);
    const callObjectId = new mongoose.Types.ObjectId(callId);
    const userObjectId = new mongoose.Types.ObjectId(userId);

    const doc = {
        callId: callObjectId,
        userId: userObjectId,
        data: buffer,
        contentType: MIME_BY_FORMAT[recFormat],
        format: recFormat,
        size: buffer.length,
        source: String(source || "telnyx"),
        createdAt: new Date()
    };

    const col = collection();
    // Replace an earlier recording (e.g. fallback overwritten by Telnyx audio).
    await col.deleteMany({ callId: callObjectId });
    const inserted = await col.insertOne(doc);
    const recordingId = inserted.insertedId.toString();

    await Call.findByIdAndUpdate(callId, {
        recordingId,
        recordingUrl: "/api/calls/" + callId + "/recording",
        recordingFormat: recFormat,
        recordingSource: doc.source,
        hasRecording: true
    });

    console.log("Call recording persisted:", {
        callId,
        recordingId,
        format: recFormat,
        bytes: buffer.length,
        source: doc.source
    });
    return { recordingId, contentType: doc.contentType, size: buffer.length };
};

const downloadAndSaveRecording = async ({ url, callId, userId, format, recordingId, source }) => {
    if (!isAllowedRecordingUrl(url)) {
        console.error("Blocked recording URL host for call:", callId);
        return null;
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error("Recording download failed (" + res.status + ")");

    const contentLength = Number(res.headers.get("content-length") || 0);
    if (contentLength && contentLength > MAX_BYTES) {
        throw new Error("Recording exceeds storage limit");
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) throw new Error("Recording download was empty");

    const saved = await saveRecordingBuffer({
        callId,
        userId,
        buffer,
        format: format || (String(url).toLowerCase().endsWith(".mp3") ? "mp3" : "wav"),
        source: source || "telnyx"
    });
    if (recordingId) {
        await Call.findByIdAndUpdate(callId, { telnyxRecordingId: String(recordingId) });
    }
    return saved;
};

const getRecording = async ({ callId, userId }) => {
    if (!mongoose.Types.ObjectId.isValid(callId) || !mongoose.Types.ObjectId.isValid(userId)) {
        return null;
    }
    return collection().findOne({
        callId: new mongoose.Types.ObjectId(callId),
        userId: new mongoose.Types.ObjectId(userId)
    });
};

const deleteRecordingsForCalls = async (callIds, userId) => {
    const ids = (callIds || [])
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
    if (!ids.length || !mongoose.Types.ObjectId.isValid(userId)) return;
    await collection().deleteMany({
        callId: { $in: ids },
        userId: new mongoose.Types.ObjectId(userId)
    });
};

module.exports = {
    MAX_BYTES,
    MIME_BY_FORMAT,
    isAllowedRecordingUrl,
    saveRecordingBuffer,
    downloadAndSaveRecording,
    getRecording,
    deleteRecordingsForCalls
};
