
const mongoose = require("mongoose");
const Call = require("../models/call");
const Agent = require("../models/agent");
const { generateAIResponse, normalizeRole } = require("../services/aiService");
const recordingService = require("../services/recordingService");

// ===================================
// Create AI Call
// ===================================

const createCall = async (req, res) => {

    try {

        const {
            customerName,
            phoneNumber,
            customerMessage,
            agentId,
            outcome,
            status
        } = req.body;

        if (!customerMessage || !customerMessage.toString().trim()) {
            return res.status(400).json({
                success: false,
                message: "Customer message is required"
            });
        }

        // Paid AI generation: cap prompt size so a 1MB request cannot burn
        // unbounded Gemini/OpenAI tokens.
        if (customerMessage.toString().length > 4000) {
            return res.status(400).json({
                success: false,
                message: "Customer message is too long (max 4000 characters)"
            });
        }

        if (!phoneNumber || !phoneNumber.toString().trim()) {
            return res.status(400).json({
                success: false,
                message: "Phone number is required"
            });
        }

        // Manual records can pin an agent; otherwise use the active agent.
        let agent = null;
        if (agentId && mongoose.Types.ObjectId.isValid(agentId)) {
            agent = await Agent.findOne({ _id: agentId, user: req.user.id });
        }
        if (!agent) {
            agent = await Agent.findOne({ user: req.user.id, isActive: true });
        }

        if (!agent) {
            return res.status(404).json({
                success: false,
                message: "No agent found. Create/activate an agent first."
            });
        }

        // Call Start Time
        const startTime = new Date();

        // AI Reply (uses selected agent's role + active knowledge base)
        const aiReply = await generateAIResponse(
            customerMessage,
            agent.role,
            req.user.id,
            null,
            "",
            "call",
            agent._id.toString()
        );

        // Call End Time
        const endTime = new Date();

        // Duration (Seconds)
        const duration = Math.floor(
            (endTime - startTime) / 1000
        );

        // Transcript
        const transcript = `

Customer:
${customerMessage}

AI:
${aiReply}

`;

        // Summary
        const callSummary =
            customerMessage.length > 150
                ? customerMessage.substring(0, 150) + "..."
                : customerMessage;

        const safeStatus = ["pending", "calling", "completed", "failed"].includes(status)
            ? status
            : "completed";

        // Save
        const call = await Call.create({
            user: req.user.id,
            agent: agent._id,
            agentRole: normalizeRole(agent.role),
            agentVoice: agent.voice || "",
            customerName: (customerName || "Unknown Customer").toString().trim(),
            phoneNumber: phoneNumber.toString().trim(),
            customerMessage,
            aiReply,
            transcript,
            callSummary,
            outcome: (outcome || "").toString().trim().slice(0, 200),
            status: safeStatus,
            duration,
            startedAt: startTime,
            endedAt: endTime
        });

res.status(201).json({

    success: true,

    message: "AI Call Completed Successfully!",

    data: call

});
    }

    catch (err) {

        res.status(500).json({
            success: false,
            message: err.message
        });

    }

};
// ===================================
// Get All Calls
// ===================================

const getCalls = async (req, res) => {

    try {

        const calls = await Call.find({

            user: req.user.id

        })

        .populate("agent", "companyName role")

        .sort({

            createdAt: -1

        });

        res.status(200).json({

            success: true,

            totalCalls: calls.length,

            data: calls

        });

    }

    catch (err) {

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

};

// ===================================
// Recent Dialed Numbers (one-click redial)
// Returns distinct phone numbers from the signed-in user's call history,
// newest first, so customers don't have to retype the number on every call.
// ===================================

const getRecentNumbers = async (req, res) => {

    try {

        const rows = await Call.aggregate([

            {
                $match: {
                    user: new mongoose.Types.ObjectId(req.user.id),
                    phoneNumber: { $type: "string", $ne: "" }
                }
            },

            { $sort: { createdAt: -1 } },

            {
                $group: {
                    _id: "$phoneNumber",
                    customerName: { $first: "$customerName" },
                    lastCalledAt: { $first: "$createdAt" },
                    callCount: { $sum: 1 }
                }
            },

            { $sort: { lastCalledAt: -1 } },

            { $limit: 8 },

            {
                $project: {
                    _id: 0,
                    phoneNumber: "$_id",
                    customerName: 1,
                    lastCalledAt: 1,
                    callCount: 1
                }
            }

        ]);

        res.status(200).json({ success: true, data: rows });

    } catch (err) {

        res.status(500).json({ success: false, message: err.message });

    }

};

// ===================================
// Get Single Call
// ===================================

const getCallById = async (req, res) => {

    try {

        const call = await Call.findOne({

            _id: req.params.id,

            user: req.user.id

        })

        .populate("agent", "companyName role voice");

        if (!call) {

            return res.status(404).json({

                success: false,

                message: "Call not found"

            });

        }

        res.status(200).json({

            success: true,

            data: call

        });

    }

    catch (err) {

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

};

// ===================================
// Update Call
// ===================================

const updateCall = async (req, res) => {

    try {

        // Whitelisted fields only - never pass req.body straight into the
        // update or a caller could reassign the call to another user/agent.
        const allowed = [
            "customerName",
            "phoneNumber",
            "customerMessage",
            "aiReply",
            "transcript",
            "callSummary",
            "outcome",
            "status",
            "duration"
        ];

        const updates = {};

        for (const field of allowed) {
            if (req.body[field] !== undefined) {
                updates[field] = req.body[field];
            }
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({
                success: false,
                message: "No valid fields to update"
            });
        }

        const call = await Call.findOneAndUpdate(

            {

                _id: req.params.id,

                user: req.user.id

            },

            updates,

            {

                new: true,

                runValidators: true

            }

        );

        if (!call) {

            return res.status(404).json({

                success: false,

                message: "Call not found"

            });

        }

        res.status(200).json({

            success: true,

            message: "Call Updated Successfully!",

            data: call

        });

    }

    catch (err) {

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

};

// ===================================
// Delete Call
// ===================================

const deleteCall = async (req, res) => {

    try {

        const call = await Call.findOneAndDelete({

            _id: req.params.id,

            user: req.user.id

        });

        if (!call) {

            return res.status(404).json({

                success: false,

                message: "Call not found"

            });

        }

        await recordingService.deleteRecordingsForCalls([call._id], req.user.id).catch(() => {});

        res.status(200).json({

            success: true,

            message: "Call Deleted Successfully!"

        });

    }

    catch (err) {

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

};

// ===================================
// Delete All Calls (current user only)
// ===================================

const deleteAllCalls = async (req, res) => {

    try {

        const calls = await Call.find({ user: req.user.id }).select("_id").lean();
        const ids = calls.map((c) => c._id);
        const result = await Call.deleteMany({ user: req.user.id });
        await recordingService.deleteRecordingsForCalls(ids, req.user.id).catch(() => {});

        res.status(200).json({

            success: true,

            deletedCount: result.deletedCount || 0,

            message: "All call records deleted."

        });

    }

    catch (err) {

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

};

// ===================================
// Stream Call Recording (authenticated)
// ===================================

const streamRecording = async (req, res) => {
    try {
        const call = await Call.findOne({
            _id: req.params.id,
            user: req.user.id
        }).select("_id hasRecording recordingFormat").lean();

        if (!call) {
            return res.status(404).json({ success: false, message: "Call not found" });
        }
        if (!call.hasRecording) {
            return res.status(404).json({ success: false, message: "No recording available for this call" });
        }

        const rec = await recordingService.getRecording({
            callId: req.params.id,
            userId: req.user.id
        });
        if (!rec || !rec.data) {
            return res.status(404).json({ success: false, message: "Recording file not found" });
        }

        const data = Buffer.isBuffer(rec.data)
            ? rec.data
            : (rec.data.buffer ? Buffer.from(rec.data.buffer) : Buffer.from(rec.data));
        const contentType = rec.contentType || "audio/mpeg";
        const total = data.length;
        const range = req.headers.range;

        if (range) {
            const m = /^bytes=(\d+)-(\d*)$/.exec(range);
            if (m) {
                const start = parseInt(m[1], 10);
                const end = m[2] ? parseInt(m[2], 10) : total - 1;
                if (start >= 0 && end < total && start <= end) {
                    res.status(206);
                    res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
                    res.setHeader("Accept-Ranges", "bytes");
                    res.setHeader("Content-Length", end - start + 1);
                    res.setHeader("Content-Type", contentType);
                    res.setHeader("Cache-Control", "private, no-store");
                    return res.end(data.slice(start, end + 1));
                }
            }
        }

        res.setHeader("Content-Type", contentType);
        res.setHeader("Content-Length", total);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "private, no-store");
        return res.end(data);
    } catch (err) {
        console.error("Stream recording error:", err.message);
        return res.status(500).json({ success: false, message: "Unable to load recording" });
    }
};

module.exports = {

    createCall,

    getCalls,

    getRecentNumbers,

    getCallById,

    updateCall,

    deleteCall,

    deleteAllCalls,

    streamRecording

};