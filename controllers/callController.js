
const mongoose = require("mongoose");
const Call = require("../models/call");
const Agent = require("../models/agent");
const { generateAIResponse, normalizeRole } = require("../services/aiService");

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

        const result = await Call.deleteMany({ user: req.user.id });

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

module.exports = {

    createCall,

    getCalls,

    getCallById,

    updateCall,

    deleteCall,

    deleteAllCalls

};