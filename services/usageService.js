const mongoose = require("mongoose");
const User = require("../models/user");
const Call = require("../models/call");
const Usage = require("../models/usage");
const { getPlanLimits } = require("../config/plans");

const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;

// Calendar-safe UTC month shift: clamping to the target month's last day avoids
// JS overflow where e.g. Jan 31 + 1 month becomes Mar 3.
const addMonthsUTC = (date, months) => {
    const day = date.getUTCDate();
    const shifted = new Date(Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth() + months,
        1,
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        date.getUTCMilliseconds()
    ));
    const lastDay = new Date(Date.UTC(
        shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0
    )).getUTCDate();
    shifted.setUTCDate(Math.min(day, lastDay));
    return shifted;
};

// Billing period start: aligned to the subscription's currentPeriodEnd when
// available, otherwise the UTC start of the current calendar month.
const getPeriodBounds = (user) => {
    const now = new Date();
    const calendarStart = () =>
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    let start;
    let end;

    if (user && user.currentPeriodEnd && new Date(user.currentPeriodEnd) > now) {
        end = new Date(user.currentPeriodEnd);
        start = addMonthsUTC(end, -1);
        // If a stale/far-future renewal date yields a period that has not
        // started yet, fall back to the current calendar month instead.
        if (start > now) {
            start = calendarStart();
            end = addMonthsUTC(start, 1);
        }
    } else {
        start = calendarStart();
        end = addMonthsUTC(start, 1);
    }

    return { start, end, period: start.toISOString().slice(0, 10) };
};

// Reconcile from Call history on first read so existing accounts immediately
// have accurate usage without a manual migration.
const ensureUsageDoc = async (userId, user, bounds) => {
    let doc = await Usage.findOne({ user: userId, period: bounds.period }).lean();
    if (doc) return doc;

    const aggregate = await Call.aggregate([
        {
            $match: {
                user: new mongoose.Types.ObjectId(userId),
                answeredAt: { $gte: bounds.start, $lt: bounds.end },
                $expr: { $gt: [{ $ifNull: ["$billedSeconds", "$duration"] }, 0] }
            }
        },
        {
            $group: {
                _id: null,
                seconds: { $sum: { $ifNull: ["$billedSeconds", "$duration"] } },
                calls: { $sum: 1 },
                callIds: { $push: "$_id" }
            }
        }
    ]);

    const seed = aggregate.length ? aggregate[0] : { seconds: 0, calls: 0, callIds: [] };
    try {
        doc = await Usage.findOneAndUpdate(
            { user: userId, period: bounds.period },
            {
                $setOnInsert: {
                    user: userId,
                    period: bounds.period,
                    seconds: seed.seconds,
                    calls: seed.calls,
                    billedCallIds: seed.callIds
                }
            },
            { upsert: true, new: true }
        ).lean();
        return doc;
    } catch (err) {
        // Concurrent request created it between find and update.
        if (err.code === 11000) {
            return Usage.findOne({ user: userId, period: bounds.period }).lean();
        }
        throw err;
    }
};

const getUsage = async (userId, userDoc) => {
    const user = userDoc || await User.findById(userId)
        .select("plan subscriptionStatus currentPeriodEnd")
        .lean();
    const plan = (user && user.plan) || "free";
    const limitMinutes = getPlanLimits(plan).monthlyMinutes;
    const unlimited = !Number.isFinite(limitMinutes);
    const bounds = getPeriodBounds(user);
    const doc = await ensureUsageDoc(userId, user, bounds);

    const usedSeconds = Number(doc && doc.seconds) || 0;
    const usedMinutes = round1(usedSeconds / 60);
    const limitSeconds = unlimited ? Infinity : limitMinutes * 60;
    const remainingMinutes = unlimited
        ? Infinity
        : round1(Math.max(0, limitSeconds - usedSeconds) / 60);
    const percent = unlimited
        ? 0
        : Math.min(100, Math.round((usedSeconds / Math.max(1, limitSeconds)) * 100));

    return {
        plan,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        limitMinutes,
        unlimited,
        usedSeconds,
        usedMinutes,
        remainingMinutes,
        percent,
        billedCalls: Number(doc && doc.calls) || 0
    };
};

const checkCallQuota = async (userId) => {
    const usage = await getUsage(userId);
    // Reserve a short allowance for calls currently in progress so several
    // parallel dials cannot bypass the monthly limit before hangup billing.
    const activeCount = await Call.countDocuments({
        user: userId,
        provider: "telnyx",
        status: "calling",
        startedAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) }
    });
    const reservedSeconds = activeCount * 180;

    if (usage.unlimited || usage.usedSeconds + reservedSeconds < usage.limitMinutes * 60) {
        return { allowed: true, usage };
    }
    return {
        allowed: false,
        usage,
        message:
            "You have used all " + usage.limitMinutes + " call minutes on your " +
            usage.plan.charAt(0).toUpperCase() + usage.plan.slice(1) +
            " plan for this billing period. Upgrade your plan to keep making AI calls."
    };
};

// Idempotent atomic billing of an answered call. Failed/unanswered calls are
// not billed (Telnyx bills answered conversation time).
const recordCompletedCall = async ({ userId, callId, seconds }) => {
    const billable = Math.max(0, Math.round(Number(seconds) || 0));
    if (!userId || !callId || !billable) return;

    const user = await User.findById(userId).select("currentPeriodEnd").lean();
    const bounds = getPeriodBounds(user);
    await ensureUsageDoc(userId, user, bounds);

    const res = await Usage.findOneAndUpdate(
        {
            user: userId,
            period: bounds.period,
            billedCallIds: { $ne: callId }
        },
        {
            $inc: { seconds: billable, calls: 1 },
            $addToSet: { billedCallIds: callId }
        }
    );
    if (!res) {
        console.log("Usage already billed for call:", callId);
    }
};

module.exports = {
    getPeriodBounds,
    getUsage,
    checkCallQuota,
    recordCompletedCall
};
