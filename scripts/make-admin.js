// =============================================================================
// make-admin.js - Grant admin access to an existing user.
//
// Usage:
//   node scripts/make-admin.js user@example.com
//
// The /users management API is protected by req.user.isAdmin, but new accounts
// are regular users by default. Run this once from the server (or locally with
// the production MONGO_URI) to promote the first administrator.
// =============================================================================

require("dotenv").config();

const mongoose = require("mongoose");
const User = require("../models/user");

async function main() {
  const email = (process.argv[2] || "").trim().toLowerCase();

  if (!email) {
    console.error("Usage: node scripts/make-admin.js <email>");
    process.exit(1);
  }

  if (!process.env.MONGO_URI) {
    console.error("MONGO_URI is not set. Add it to your .env file.");
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGO_URI);

  const user = await User.findOne({ email });

  if (!user) {
    console.error(`No user found with email: ${email}`);
    await mongoose.disconnect();
    process.exit(1);
  }

  if (user.isAdmin) {
    console.log(`${email} is already an admin.`);
  } else {
    user.isAdmin = true;
    await user.save();
    console.log(`${email} is now an admin.`);
  }

  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("Failed to update user:", err.message);
  try {
    await mongoose.disconnect();
  } catch (_) {
    // ignore
  }
  process.exit(1);
});
