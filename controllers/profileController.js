const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const User = require("../models/user");
const { getPasswordError } = require("../utils/password");

const safeError = (res, err, context) => {
    console.error(`[${context}]`, err && err.message ? err.message : err);
    return res.status(500).json({
        success: false,
        message: "Something went wrong. Please try again."
    });
};

// ===============================
// Get Profile
// ===============================

const getProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select(
            "name email phone company profileImage plan subscriptionStatus currentPeriodEnd createdAt"
        );

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        return res.json({
            success: true,
            data: user
        });
    } catch (err) {
        return safeError(res, err, "getProfile");
    }
};

// ===============================
// Update Profile (whitelisted fields only)
// ===============================

const updateProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        const { name, phone, company, profileImage } = req.body;

        if (name !== undefined) {
            if (typeof name !== "string" || name.trim().length < 2) {
                return res.status(400).json({
                    success: false,
                    message: "Name must be at least 2 characters"
                });
            }
            user.name = name.trim().slice(0, 80);
        }

        if (phone !== undefined) {
            if (typeof phone !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid phone number"
                });
            }
            user.phone = phone.trim().slice(0, 30);
        }

        if (company !== undefined) {
            if (typeof company !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid company name"
                });
            }
            user.company = company.trim().slice(0, 120);
        }

        if (profileImage !== undefined) {
            if (typeof profileImage !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid profile image"
                });
            }

            const img = profileImage.trim();
            if (img) {
                let ok = false;
                try {
                    const u = new URL(img);
                    ok = (u.protocol === "https:" || u.protocol === "http:");
                } catch (e) {
                    ok = false;
                }

                if (!ok || img.length > 500) {
                    return res.status(400).json({
                        success: false,
                        message: "Profile image must be a valid http/https URL"
                    });
                }
            }

            user.profileImage = img.slice(0, 500);
        }

        await user.save();

        const safeUser = await User.findById(user._id).select(
            "name email phone company profileImage plan subscriptionStatus currentPeriodEnd createdAt"
        );

        return res.json({
            success: true,
            message: "Profile Updated Successfully",
            data: safeUser
        });
    } catch (err) {
        return safeError(res, err, "updateProfile");
    }
};

// ===============================
// Change Password
// ===============================

const changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;

        if (typeof currentPassword !== "string" || !currentPassword) {
            return res.status(400).json({
                success: false,
                message: "Current password is required"
            });
        }

        const passwordError = getPasswordError(newPassword);

        if (passwordError) {
            return res.status(400).json({
                success: false,
                message: passwordError
            });
        }

        const user = await User.findById(req.user.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        const match = await bcrypt.compare(currentPassword, user.password);

        if (!match) {
            return res.status(400).json({
                success: false,
                message: "Current Password is Incorrect"
            });
        }

        user.password = await bcrypt.hash(newPassword, 10);
        // Revoke all old sessions, then hand the caller a fresh token so the
        // current browser stays logged in.
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        await user.save();

        const token = jwt.sign(
            { id: user._id, tokenVersion: user.tokenVersion },
            process.env.JWT_SECRET,
            { expiresIn: "2d", algorithm: "HS256" }
        );

        return res.json({
            success: true,
            message: "Password Changed Successfully",
            token
        });
    } catch (err) {
        return safeError(res, err, "changePassword");
    }
};

module.exports = {
    getProfile,
    updateProfile,
    changePassword
};
