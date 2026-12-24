const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const adminOnly = require("../middlewares/admin");
const validateObjectId = require("../middlewares/validateObjectId");

const {
  getOverview,
  getUsers,
  getFailures,
  getRecordings,
} = require("../controllers/adminController");
const { updateUser, deleteUser } = require("../controllers/userController");

// Only /api/admin/* is admin-gated; other routers (e.g. /api/logs) remain
// available to their own scoped users.
router.use("/api/admin", auth, adminOnly);

router.get("/api/admin/overview", getOverview);
router.get("/api/admin/users", getUsers);
router.patch("/api/admin/users/:id", validateObjectId(), updateUser);
router.delete("/api/admin/users/:id", validateObjectId(), deleteUser);
router.get("/api/admin/failures", getFailures);
router.get("/api/admin/recordings", getRecordings);

module.exports = router;
