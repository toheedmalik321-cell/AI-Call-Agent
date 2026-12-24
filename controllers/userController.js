const sendMail = require("../services/emailService");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const User = require("../models/user");
const Agent = require("../models/agent");
const Knowledge = require("../models/knowledge");
const Chat = require("../models/chat");
const ChatSession = require("../models/chatSession");
const Call = require("../models/call");
const Usage = require("../models/usage");
const audit = require("../services/auditService");

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RESET_TTL_MS = 15 * 60 * 1000; // 15 minutes

const UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");

// Delete a knowledge upload from disk, but only if it lives inside uploads/.
// Guards against a tampered filePath escaping the directory.
const removeUploadedFile = async (filePath) => {
  if (!filePath) return;

  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return;

  try {
    await fs.promises.unlink(resolved);
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error("[deleteUser] file cleanup failed:", err.message);
    }
  }
};

// Public base URL: Render sets RENDER_EXTERNAL_URL automatically.
// Fallbacks: ngrok tunnel (dev) -> localhost.
const getBaseUrl = () =>
  process.env.APP_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  process.env.NGROK_URL ||
  `http://localhost:${process.env.PORT || 3000}`;

const senderEmail = () =>
  process.env.BREVO_SENDER_EMAIL ||
  process.env.EMAIL_USER ||
  "no-reply@ai-callhub.local";

const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

const safeError = (res, err, context) => {
  console.error(`[${context}]`, err && err.message ? err.message : err);
  return res.status(500).json({
    success: false,
    message: "Something went wrong. Please try again.",
  });
};

const signToken = (user) =>
  jwt.sign(
    {
      id: user._id,
      tokenVersion: user.tokenVersion || 0,
      // Used only for showing the Admin nav link; API authorization always
      // reloads isAdmin from the database in middlewares/auth.js.
      isAdmin: Boolean(user.isAdmin),
    },
    process.env.JWT_SECRET,
    { expiresIn: "2d", algorithm: "HS256" }
  );

// ===============================
// Register User
// ===============================
const register = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "Email already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const verificationToken = crypto.randomBytes(32).toString("hex");

    const user = await User.create({
      name,
      email,
      password: hashedPassword,
      verificationToken,
      verificationTokenExpire: new Date(Date.now() + VERIFICATION_TTL_MS),
      isVerified: false,
    });

    const verifyLink = `${getBaseUrl()}/verify-email/${verificationToken}`;

    let emailSent = true;

    // The account already exists at this point. A mail failure must not turn
    // a successful registration into a 500 that orphans the user.
    try {
      await sendMail({
        from: senderEmail(),
        to: email,
        subject: "Verify Your AI CallHub Account",
        html: `
        <h2>Welcome to AI CallHub</h2>
        <p>Please click the button below to verify your email. This link expires in 24 hours.</p>
        <a href="${verifyLink}" style="
            padding:12px 20px;
            background:#2563eb;
            color:white;
            text-decoration:none;
            border-radius:6px;
            display:inline-block;
        ">
            Verify Email
        </a>
        <p>If button doesn't work:</p>
        <p>${verifyLink}</p>
      `,
      });
    } catch (mailError) {
      emailSent = false;
      console.error("[register] verification email failed:", mailError.message);
    }

    return res.status(201).json({
      success: true,
      message: emailSent
        ? "Registration successful. Please check your email to verify your account."
        : "Account created, but the verification email could not be sent. Please use 'Resend verification email' on the login page.",
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (err) {
    return safeError(res, err, "register");
  }
};

// ===============================
// Verify Email
// ===============================
const verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;

    const user = await User.findOne({ verificationToken: token });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired verification token",
      });
    }

    if (
      user.verificationTokenExpire &&
      user.verificationTokenExpire.getTime() < Date.now()
    ) {
      return res.status(400).json({
        success: false,
        message: "Verification link has expired. Please request a new one.",
      });
    }

    user.isVerified = true;
    user.verificationToken = "";
    user.verificationTokenExpire = undefined;
    await user.save();

    return res.redirect("/login?verified=true");
  } catch (err) {
    return safeError(res, err, "verifyEmail");
  }
};

// ===============================
// Login User
// ===============================
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });

    // Always run a compare when the user exists, and return the exact same
    // message for "no such user" and "wrong password" (no account enumeration).
    const isMatch = user
      ? await bcrypt.compare(password, user.password)
      : false;

    if (!user || !isMatch) {
      audit.logEvent({
        user: user ? user._id : null,
        category: "auth",
        action: "AUTH_LOGIN_FAILED",
        level: "warn",
        message: "Failed sign-in attempt",
        details: { email: typeof email === "string" ? email.trim().toLowerCase() : "" },
        ip: audit.getClientIp(req)
      });
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // Only reveal "verify your email" after the password was proven correct.
    if (!user.isVerified) {
      audit.logEvent({
        user: user._id,
        category: "auth",
        action: "AUTH_LOGIN_UNVERIFIED",
        level: "info",
        message: "Sign-in blocked pending email verification",
        ip: audit.getClientIp(req)
      });
      return res.status(403).json({
        success: false,
        message: "Please verify your email first.",
      });
    }

    if (user.isSuspended) {
      audit.logEvent({
        user: user._id,
        category: "auth",
        action: "AUTH_LOGIN_SUSPENDED",
        level: "warn",
        message: "Sign-in blocked because the account is suspended",
        ip: audit.getClientIp(req)
      });
      return res.status(403).json({
        success: false,
        message: "This account has been suspended. Contact support.",
      });
    }

    const token = signToken(user);

    // HttpOnly session cookie lets browser page navigations (e.g. /admin) be
    // guarded server-side while JS keeps using the Bearer token for API calls.
    // Auth middleware only honours this cookie on GET/HEAD requests.
    res.cookie("ai_callhub_session", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 2 * 24 * 60 * 60 * 1000,
      path: "/",
    });

    audit.logEvent({
      user: user._id,
      category: "auth",
      action: "AUTH_LOGIN",
      level: "info",
      message: "User signed in",
      ip: audit.getClientIp(req)
    });

    return res.status(200).json({
      success: true,
      message: "Login Successful",
      token,
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: Boolean(user.isAdmin),
      },
    });
  } catch (err) {
    return safeError(res, err, "login");
  }
};

// ===============================
// Forgot Password
// ===============================
const forgotPassword = async (req, res) => {
  try {
    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const genericResponse = {
      success: true,
      message: "If that email is registered, a password reset link has been sent.",
    };

    if (!email) {
      return res.json(genericResponse);
    }

    const user = await User.findOne({ email });

    // Do not reveal whether the account exists.
    if (!user) {
      return res.json(genericResponse);
    }

    const resetToken = crypto.randomBytes(32).toString("hex");

    // Only the hash is stored, so a database leak cannot be used to reset accounts.
    user.resetPasswordToken = hashToken(resetToken);
    user.resetPasswordExpire = new Date(Date.now() + RESET_TTL_MS);
    await user.save();

    const resetLink = `${getBaseUrl()}/reset-password/${resetToken}`;

    try {
      await sendMail({
        from: senderEmail(),
        to: user.email,
        subject: "Reset Your Password",
        html: `
        <h2>AI CallHub Password Reset</h2>
        <p>Click below to reset your password. This link expires in 15 minutes.</p>
        <a href="${resetLink}" style="
          padding:12px 20px;
          background:#2563eb;
          color:white;
          text-decoration:none;
          border-radius:6px;
          display:inline-block;
        ">
          Reset Password
        </a>
        <p>If button doesn't work:</p>
        <p>${resetLink}</p>
      `,
      });
    } catch (mailError) {
      console.error("[forgotPassword] email failed:", mailError.message);
    }

    return res.json(genericResponse);
  } catch (err) {
    return safeError(res, err, "forgotPassword");
  }
};

// ===============================
// Reset Password
// ===============================
const resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    const user = await User.findOne({
      resetPasswordToken: hashToken(token),
      resetPasswordExpire: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired reset link",
      });
    }

    user.password = await bcrypt.hash(password, 10);
    user.resetPasswordToken = "";
    user.resetPasswordExpire = undefined;
    // Revoke every previously issued JWT for this account.
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    return res.status(200).json({
      success: true,
      message: "Password reset successful. You can now login.",
    });
  } catch (err) {
    return safeError(res, err, "resetPassword");
  }
};

// ===============================
// Get All Users (admin only)
// ===============================
const getUsers = async (req, res) => {
  try {
    const users = await User.find()
      .select(
        "name email phone company plan subscriptionStatus isVerified isAdmin createdAt"
      )
      .sort({ createdAt: -1 })
      .limit(500);

    return res.status(200).json({
      success: true,
      count: users.length,
      data: users,
    });
  } catch (err) {
    return safeError(res, err, "getUsers");
  }
};

// ===============================
// Get User By ID (admin only)
// ===============================
const getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select(
      "name email phone company plan subscriptionStatus isVerified isAdmin createdAt"
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: user,
    });
  } catch (err) {
    return safeError(res, err, "getUserById");
  }
};

// ===============================
// Update User (admin only)
// ===============================
const updateUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    const {
      name,
      email,
      phone,
      company,
      isAdmin,
      isVerified,
      isSuspended,
      plan,
      subscriptionStatus,
    } = req.body;

    const actingOnSelf = String(user._id) === String(req.user && req.user.id);
    const before = {
      isVerified: Boolean(user.isVerified),
      isSuspended: Boolean(user.isSuspended),
      isAdmin: Boolean(user.isAdmin),
      plan: user.plan,
      subscriptionStatus: user.subscriptionStatus,
    };

    if (typeof name === "string" && name.trim().length >= 2) {
      user.name = name.trim().slice(0, 80);
    }

    if (typeof email === "string" && email.trim()) {
      const normalised = email.trim().toLowerCase();

      if (normalised !== user.email) {
        const clash = await User.findOne({ email: normalised, _id: { $ne: user._id } });
        if (clash) {
          return res.status(400).json({
            success: false,
            message: "Email already exists",
          });
        }
        user.email = normalised;
        // Changing an email invalidates the old verification.
        user.isVerified = false;
        user.verificationToken = crypto.randomBytes(32).toString("hex");
        user.verificationTokenExpire = new Date(Date.now() + VERIFICATION_TTL_MS);
        user.tokenVersion = (user.tokenVersion || 0) + 1;
      }
    }

    if (typeof phone === "string") user.phone = phone.trim().slice(0, 30);
    if (typeof company === "string") user.company = company.trim().slice(0, 120);
    // Prevent an admin from locking themselves out or demoting themselves.
    if (actingOnSelf && isAdmin === false) {
      return res.status(400).json({
        success: false,
        message: "You cannot remove your own admin access",
      });
    }
    if (actingOnSelf && isSuspended === true) {
      return res.status(400).json({
        success: false,
        message: "You cannot suspend your own account",
      });
    }

    if (typeof isAdmin === "boolean") user.isAdmin = isAdmin;
    if (typeof isVerified === "boolean") user.isVerified = isVerified;
    if (typeof isSuspended === "boolean") user.isSuspended = isSuspended;

    if (typeof plan === "string" && ["free", "pro", "enterprise"].includes(plan)) {
      user.plan = plan;
    }
    if (
      typeof subscriptionStatus === "string" &&
      ["none", "trialing", "active", "past_due", "canceled", "unpaid", "incomplete"].includes(
        subscriptionStatus
      )
    ) {
      user.subscriptionStatus = subscriptionStatus;
    }

    await user.save();

    const changes = Object.keys(before).filter((k) => before[k] !== user[k]);
    const baseLog = {
      user: req.user && req.user.id,
      targetUser: user._id,
      category: "admin",
      ip: audit.getClientIp(req),
      details: { targetEmail: user.email, changes }
    };
    audit.logEvent({
      ...baseLog,
      action: "ADMIN_USER_UPDATED",
      level: "info",
      message: "Admin updated account " + user.email + (changes.length ? " (" + changes.join(", ") + ")" : ""),
    });
    if (before.plan !== user.plan) {
      audit.logEvent({
        ...baseLog,
        action: "ADMIN_PLAN_CHANGED",
        level: "info",
        message: "Plan for " + user.email + " changed from " + before.plan + " to " + user.plan,
        details: { targetEmail: user.email, from: before.plan, to: user.plan }
      });
    }
    if (before.isSuspended !== Boolean(user.isSuspended)) {
      audit.logEvent({
        ...baseLog,
        action: user.isSuspended ? "ADMIN_USER_SUSPENDED" : "ADMIN_USER_ACTIVATED",
        level: user.isSuspended ? "warn" : "info",
        message: user.isSuspended
          ? "Admin suspended account " + user.email
          : "Admin reactivated account " + user.email,
        details: { targetEmail: user.email }
      });
    }
    if (before.isAdmin !== Boolean(user.isAdmin)) {
      audit.logEvent({
        ...baseLog,
        action: "ADMIN_ROLE_CHANGED",
        level: "warn",
        message: "Admin " + (user.isAdmin ? "granted" : "revoked") + " admin access for " + user.email,
        details: { targetEmail: user.email, isAdmin: Boolean(user.isAdmin) }
      });
    }

    return res.status(200).json({
      success: true,
      message: "User updated successfully",
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        isVerified: user.isVerified,
        isSuspended: Boolean(user.isSuspended),
        plan: user.plan,
        subscriptionStatus: user.subscriptionStatus,
      },
    });
  } catch (err) {
    return safeError(res, err, "updateUser");
  }
};

// ===============================
// Delete User (admin only)
// ===============================
const deleteUser = async (req, res) => {
  try {
    if (req.params.id === req.user.id) {
      return res.status(400).json({
        success: false,
        message: "You cannot delete your own account",
      });
    }

    const user = await User.findByIdAndDelete(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    audit.logEvent({
      user: req.user.id,
      targetUser: user._id,
      category: "admin",
      action: "ADMIN_USER_DELETED",
      level: "warn",
      message: "Admin permanently deleted account " + user.email + " and its associated data",
      details: { targetEmail: user.email, plan: user.plan },
      ip: audit.getClientIp(req)
    });

    // Remove the user's uploaded knowledge files from disk before dropping the
    // database records, otherwise the files stay behind forever.
    const knowledgeDocs = await Knowledge.find({ user: user._id }).select(
      "filePath"
    );

    // Remove the user's data so orphaned records do not linger.
    await Promise.all([
      Agent.deleteMany({ user: user._id }),
      Knowledge.deleteMany({ user: user._id }),
      Chat.deleteMany({ user: user._id }),
      ChatSession.deleteMany({ user: user._id }),
      Call.deleteMany({ user: user._id }),
      Usage.deleteMany({ user: user._id }),
      ...knowledgeDocs.map((doc) => removeUploadedFile(doc.filePath)),
    ]);

    return res.status(200).json({
      success: true,
      message: "User deleted successfully",
    });
  } catch (err) {
    return safeError(res, err, "deleteUser");
  }
};

// ===============================
// Resend Verification Email
// ===============================
const resendVerificationEmail = async (req, res) => {
  try {
    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const genericResponse = {
      success: true,
      message: "If that email needs verification, a new link has been sent.",
    };

    if (!email) {
      return res.json(genericResponse);
    }

    const user = await User.findOne({ email });

    if (!user || user.isVerified) {
      return res.json(genericResponse);
    }

    const verificationToken = crypto.randomBytes(32).toString("hex");

    user.verificationToken = verificationToken;
    user.verificationTokenExpire = new Date(Date.now() + VERIFICATION_TTL_MS);
    await user.save();

    const verifyLink = `${getBaseUrl()}/verify-email/${verificationToken}`;

    try {
      await sendMail({
        from: senderEmail(),
        to: user.email,
        subject: "Verify Your AI CallHub Account",
        html: `
      <h2>Verify Your Email</h2>
      <p>This link expires in 24 hours.</p>
      <a href="${verifyLink}">Verify Email</a>
      <p>${verifyLink}</p>
      `,
      });
    } catch (mailError) {
      console.error("[resendVerification] email failed:", mailError.message);
    }

    return res.json(genericResponse);
  } catch (err) {
    return safeError(res, err, "resendVerificationEmail");
  }
};

// ===============================
// Logout (clears the HttpOnly page session cookie)
// ===============================
const logout = (req, res) => {
  res.clearCookie("ai_callhub_session", { path: "/" });
  audit.logEvent({
    user: req.user && req.user.id ? req.user.id : null,
    category: "auth",
    action: "AUTH_LOGOUT",
    level: "info",
    message: "User signed out",
    ip: audit.getClientIp(req)
  });
  return res.status(200).json({ success: true, message: "Logged out" });
};

module.exports = {
  register,
  login,
  logout,
  forgotPassword,
  resetPassword,
  verifyEmail,
  getUsers,
  getUserById,
  updateUser,
  deleteUser,
  resendVerificationEmail,
};
