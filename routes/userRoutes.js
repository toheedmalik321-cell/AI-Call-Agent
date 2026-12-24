const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const adminOnly = require("../middlewares/admin");
const validateObjectId = require("../middlewares/validateObjectId");

const {
  validateRegister,
  validateLogin,
  validateResetToken,
  validateNewPassword,
} = require("../validators/authValidator");

const {
  register,
  login,
  forgotPassword,
  resetPassword,
  getUsers,
  getUserById,
  updateUser,
  deleteUser,
  verifyEmail,
  resendVerificationEmail,
  logout
} = require("../controllers/userController");


// Public Routes

const { authLimiter, emailLimiter } = require("../middlewares/rateLimiter");

router.post("/register", authLimiter, validateRegister, register);
router.post("/login", authLimiter, validateLogin, login);
router.post("/forgot-password", emailLimiter, forgotPassword);
router.post(
    "/reset-password/:token",
    authLimiter,
    validateResetToken,
    validateNewPassword,
    resetPassword
);
router.post("/resend-verification", emailLimiter, resendVerificationEmail);

// Page routes
router.get("/forgot-password", (req, res) => {
    res.render("forgot-password");
});
router.get("/reset-password/:token", (req, res) => {
    res.render("reset-password", {
        token: req.params.token
    });
});
router.get("/verify-email/:token", verifyEmail);

router.post("/api/logout", logout);

// Admin-only user management (also used by /admin UI via /api/admin/*)
router.get("/users", auth, adminOnly, getUsers);
router.get("/users/:id", auth, adminOnly, validateObjectId(), getUserById);
router.put("/users/:id", auth, adminOnly, validateObjectId(), updateUser);
router.delete("/users/:id", auth, adminOnly, validateObjectId(), deleteUser);

module.exports = router;
