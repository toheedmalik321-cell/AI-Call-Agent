// =============================================================================
// admin.js - Admin-only guard (must run AFTER auth)
// =============================================================================

const adminOnly = (req, res, next) => {
    if (!req.user || !req.user.isAdmin) {
        return res.status(403).json({
            success: false,
            message: "Admin access required"
        });
    }

    next();
};

module.exports = adminOnly;
