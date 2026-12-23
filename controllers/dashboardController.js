const mongoose = require("mongoose");
const Call = require("../models/call");
const Chat = require("../models/chat");
const Agent = require("../models/agent");
const Knowledge = require("../models/knowledge");
const User = require("../models/user");
const usageService = require("../services/usageService");

// ===============================
// Dashboard
// ===============================

const getDashboard = async (req, res) => {

    try {

        // ===========================
        // Summary
        // ===========================

        const activeAgents = await Agent.countDocuments({
            user: req.user.id,
            isActive: true
        });

        const totalCalls = await Call.countDocuments({
            user: req.user.id
        });

        const totalChats = await Chat.countDocuments({
            user: req.user.id
        });

        const totalAgents = await Agent.countDocuments({
            user: req.user.id
        });

        const totalKnowledge = await Knowledge.countDocuments({
            user: req.user.id
        });

        // ===========================
        // Recent Calls
        // ===========================

        const recentCalls = await Call.find({

            user: req.user.id

        })

        .select("customerName phoneNumber status duration createdAt customerInterest orderCount orderDetails callSummary failureReason")

        .sort({

            createdAt: -1

        })

        .limit(5);

        // ===========================
        // Recent Chats
        // ===========================

        const recentChats = await Chat.find({

            user: req.user.id

        })

        .select("message createdAt")

        .sort({

            createdAt: -1

        })

        .limit(5);

        // ===========================
        // Recent Agents
        // ===========================

        const recentAgents = await Agent.find({

            user: req.user.id

        })

        .select("companyName role isActive")

        .sort({

            createdAt: -1

        })

        .limit(5);

        // ===========================
        // Recent Knowledge
        // ===========================

        const recentKnowledge = await Knowledge.find({

            user: req.user.id

        })

        .select("title createdAt")

        .sort({

            createdAt: -1

        })

        .limit(5);

        // ===========================
// Today's Calls
// ===========================

const today = new Date();

today.setHours(0, 0, 0, 0);

const todayCalls = await Call.countDocuments({

    user: req.user.id,

    createdAt: {

        $gte: today

    }

});

// ===========================
// Today's Chats
// ===========================

const todayChats = await Chat.countDocuments({

    user: req.user.id,

    createdAt: {

        $gte: today

    }

});

// ===========================
// Average Call Duration
// ===========================

const durationResult = await Call.aggregate([
{
    $match: {
    user: new mongoose.Types.ObjectId(req.user.id)
        }

    },

    {

        $group: {

            _id: null,

            avgDuration: {

                $avg: "$duration"

            }

        }

    }

]);

const averageDuration =

durationResult.length > 0

? Math.round(durationResult[0].avgDuration)

: 0;


// ===========================
// Last 7 days call volume
// ===========================

const weekData = [];

for (let i = 6; i >= 0; i--) {

    const day = new Date();

    day.setHours(0, 0, 0, 0);

    day.setDate(day.getDate() - i);

    const next = new Date(day);

    next.setDate(next.getDate() + 1);

    const count = await Call.countDocuments({

        user: req.user.id,

        createdAt: {
            $gte: day,
            $lt: next
        }

    });

    const label = day.toLocaleDateString("en-US", { weekday: "short" });

    weekData.push({ label, count });

}


// ===========================
// Call status distribution
// ===========================

const statusDist = await Call.aggregate([
    { $match: { user: new mongoose.Types.ObjectId(req.user.id) } },
    {
        $group: {
            _id: "$status",
            count: { $sum: 1 }
        }
    }
]);

const statusData = statusDist.map(s => ({
    status: s._id,
    count: s.count
}));

// ===========================
// Confirmed orders from AI calls
// ===========================

const orderResult = await Call.aggregate([
    { $match: { user: new mongoose.Types.ObjectId(req.user.id) } },
    {
        $group: {
            _id: null,
            orders: { $sum: { $ifNull: ["$orderCount", 0] } }
        }
    }
]);

const ordersFromCalls = orderResult.length > 0 ? (orderResult[0].orders || 0) : 0;

const productRequests = await Call.countDocuments({
    user: req.user.id,
    customerInterest: { $exists: true, $ne: "", $not: /^none mentioned/i }
});

// ===========================
// Monthly call-minute usage
// ===========================

const userDoc = await User.findById(req.user.id)
    .select("plan subscriptionStatus currentPeriodEnd")
    .lean();
const usage = await usageService.getUsage(req.user.id, userDoc);

      // ===========================
// Response
// ===========================

res.status(200).json({

    success: true,

    data: {

        activeAgents,

        totalCalls,

        totalChats,

        totalAgents,

        totalKnowledge,

        todayCalls,

        todayChats,

        averageDuration,

        weekData,

        statusData,

        ordersFromCalls,

        productRequests,

        usage,

        recentCalls,

        recentChats,

        recentAgents,

        recentKnowledge

    }

});

} catch (err) {

    console.error("[dashboard]", err && err.message ? err.message : err);

    res.status(500).json({
        success: false,
        message: "Unable to load dashboard data. Please try again."
    });

}

};
module.exports = {

    getDashboard

};