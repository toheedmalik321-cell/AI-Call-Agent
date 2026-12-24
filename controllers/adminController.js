const User = require("../models/user");
const Call = require("../models/call");
const Usage = require("../models/usage");
const { getPeriodBounds } = require("../services/usageService");

const escapeRegex = (value) =>
  String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const attachOwners = async (calls) => {
  const ids = [...new Set(calls.map((c) => c.user && c.user.toString()).filter(Boolean))];
  if (!ids.length) return [];
  const users = await User.find({ _id: { $in: ids } })
    .select("name email plan isSuspended")
    .lean();
  const map = new Map(users.map((u) => [u._id.toString(), u]));
  return calls.map((c) => {
    const owner = map.get(c.user && c.user.toString());
    return {
      ...c,
      ownerName: owner ? owner.name : "Deleted account",
      ownerEmail: owner ? owner.email : "",
      ownerPlan: owner ? owner.plan : "",
    };
  });
};

// =========================================================================
// Platform overview (admin only)
// =========================================================================
const getOverview = async (req, res) => {
  try {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const period = getPeriodBounds({}).period;

    const [userFacet] = await User.aggregate([
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                verified: { $sum: { $cond: [{ $eq: ["$isVerified", true] }, 1, 0] } },
                suspended: { $sum: { $cond: [{ $eq: ["$isSuspended", true] }, 1, 0] } },
                admins: { $sum: { $cond: [{ $eq: ["$isAdmin", true] }, 1, 0] } },
              },
            },
          ],
          byPlan: [{ $group: { _id: "$plan", count: { $sum: 1 } } }],
          new30d: [
            { $match: { createdAt: { $gte: thirtyDaysAgo } } },
            { $count: "count" },
          ],
        },
      },
    ]);

    const [callFacet] = await Call.aggregate([
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
                failed: { $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] } },
                active: {
                  $sum: {
                    $cond: [{ $in: ["$status", ["pending", "calling"]] }, 1, 0],
                  },
                },
                answeredSeconds: { $sum: "$billedSeconds" },
                totalSeconds: { $sum: "$duration" },
                confirmedOrders: { $sum: "$orderCount" },
                recordings: {
                  $sum: { $cond: [{ $eq: ["$hasRecording", true] }, 1, 0] },
                },
              },
            },
          ],
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          last30d: [
            { $match: { createdAt: { $gte: thirtyDaysAgo } } },
            { $group: { _id: null, count: { $sum: 1 } } },
          ],
        },
      },
    ]);

    const [usageFacet] = await Usage.aggregate([
      { $match: { period } },
      {
        $group: {
          _id: null,
          seconds: { $sum: "$seconds" },
          calls: { $sum: "$calls" },
        },
      },
    ]);

    const [recordingFacet] = await Call.aggregate([
      { $match: { hasRecording: true } },
      {
        $facet: {
          bySource: [{ $group: { _id: "$recordingSource", count: { $sum: 1 } } }],
          byFormat: [{ $group: { _id: "$recordingFormat", count: { $sum: 1 } } }],
        },
      },
    ]);

    const recentFailuresRaw = await Call.find({ status: "failed" })
      .sort({ createdAt: -1 })
      .limit(10)
      .select("phoneNumber failureReason hangupCause lastEvent duration createdAt user")
      .lean();

    const recentRecordingsRaw = await Call.find({ hasRecording: true })
      .sort({ createdAt: -1 })
      .limit(10)
      .select(
        "phoneNumber recordingSource recordingFormat duration status createdAt user"
      )
      .lean();

    const [recentFailures, recentRecordings] = await Promise.all([
      attachOwners(recentFailuresRaw),
      attachOwners(recentRecordingsRaw),
    ]);

    const uTotals = (userFacet.totals && userFacet.totals[0]) || {};
    const cTotals = (callFacet.totals && callFacet.totals[0]) || {};
    const uMonth = (usageFacet && usageFacet[0]) || { seconds: 0, calls: 0 };

    return res.status(200).json({
      success: true,
      data: {
        users: {
          total: uTotals.total || 0,
          verified: uTotals.verified || 0,
          suspended: uTotals.suspended || 0,
          admins: uTotals.admins || 0,
          newLast30Days: userFacet.new30d[0] ? userFacet.new30d[0].count : 0,
          byPlan: userFacet.byPlan,
        },
        calls: {
          total: cTotals.total || 0,
          completed: cTotals.completed || 0,
          failed: cTotals.failed || 0,
          active: cTotals.active || 0,
          last30Days: callFacet.last30d[0] ? callFacet.last30d[0].count : 0,
          totalSeconds: cTotals.totalSeconds || 0,
          billedSeconds: cTotals.answeredSeconds || 0,
          billedMinutes: Math.round(((cTotals.answeredSeconds || 0) / 60) * 10) / 10,
          periodBilledSeconds: uMonth.seconds || 0,
          periodBilledCalls: uMonth.calls || 0,
          period,
          confirmedOrders: cTotals.confirmedOrders || 0,
          byStatus: callFacet.byStatus,
        },
        recordings: {
          total: cTotals.recordings || 0,
          bySource: recordingFacet.bySource,
          byFormat: recordingFacet.byFormat,
        },
        recentFailures,
        recentRecordings,
      },
    });
  } catch (err) {
    console.error("[admin.getOverview]", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load admin overview",
    });
  }
};

// =========================================================================
// User directory with per-user call usage (admin only)
// =========================================================================
const getUsers = async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const plan = typeof req.query.plan === "string" ? req.query.plan : "";
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);

    const filter = {};
    if (q) {
      const rx = new RegExp(escapeRegex(q), "i");
      filter.$or = [
        { name: rx },
        { email: rx },
        { phone: rx },
        { company: rx },
      ];
    }
    if (["free", "pro", "enterprise"].includes(plan)) filter.plan = plan;
    if (status === "suspended") filter.isSuspended = true;
    if (status === "active") filter.isSuspended = { $ne: true };
    if (status === "verified") filter.isVerified = true;
    if (status === "unverified") filter.isVerified = false;

    const period = getPeriodBounds({}).period;
    const total = await User.countDocuments(filter);
    const users = await User.find(filter)
      .select(
        "name email phone company plan subscriptionStatus isVerified isSuspended " +
          "isAdmin createdAt lastLoginAt"
      )
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const ids = users.map((u) => u._id);
    const [callStats, usageDocs] = await Promise.all([
      Call.aggregate([
        { $match: { user: { $in: ids } } },
        {
          $group: {
            _id: "$user",
            totalCalls: { $sum: 1 },
            completedCalls: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            failedCalls: { $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] } },
            billedSeconds: { $sum: "$billedSeconds" },
            confirmedOrders: { $sum: "$orderCount" },
            recordings: { $sum: { $cond: [{ $eq: ["$hasRecording", true] }, 1, 0] } },
          },
        },
      ]),
      Usage.find({ user: { $in: ids }, period }).select("user seconds calls").lean(),
    ]);

    const callMap = new Map(callStats.map((s) => [s._id.toString(), s]));
    const usageMap = new Map(usageDocs.map((u) => [u.user.toString(), u]));

    const data = users.map((u) => {
      const c = callMap.get(u._id.toString()) || {};
      const us = usageMap.get(u._id.toString()) || {};
      return {
        ...u,
        stats: {
          totalCalls: c.totalCalls || 0,
          completedCalls: c.completedCalls || 0,
          failedCalls: c.failedCalls || 0,
          totalBilledMinutes: Math.round(((c.billedSeconds || 0) / 60) * 10) / 10,
          periodMinutes: Math.round(((us.seconds || 0) / 60) * 10) / 10,
          periodCalls: us.calls || 0,
          confirmedOrders: c.confirmedOrders || 0,
          recordings: c.recordings || 0,
        },
      };
    });

    return res.status(200).json({ success: true, count: data.length, total, data });
  } catch (err) {
    console.error("[admin.getUsers]", err.message);
    return res.status(500).json({ success: false, message: "Unable to load users" });
  }
};

// =========================================================================
// Failed delivery log (admin only)
// =========================================================================
const getFailures = async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const raw = await Call.find({ status: "failed" })
      .sort({ createdAt: -1 })
      .limit(limit)
      .select(
        "phoneNumber failureReason hangupCause lastEvent duration createdAt user"
      )
      .lean();
    return res.status(200).json({
      success: true,
      count: raw.length,
      data: await attachOwners(raw),
    });
  } catch (err) {
    console.error("[admin.getFailures]", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load failed deliveries",
    });
  }
};

// =========================================================================
// Recording audit (admin only — metadata only, never private audio URLs)
// =========================================================================
const getRecordings = async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const raw = await Call.find({ hasRecording: true })
      .sort({ createdAt: -1 })
      .limit(limit)
      .select(
        "phoneNumber recordingSource recordingFormat duration status createdAt user"
      )
      .lean();
    return res.status(200).json({
      success: true,
      count: raw.length,
      data: await attachOwners(raw),
    });
  } catch (err) {
    console.error("[admin.getRecordings]", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load recording audit",
    });
  }
};

module.exports = {
  getOverview,
  getUsers,
  getFailures,
  getRecordings,
};
