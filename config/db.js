const mongoose = require("mongoose");

const connectDB = async () => {
  try {
    // Fail fast instead of hanging on an unreachable Atlas cluster / bad URI.
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000
    });

    console.log("✅ MongoDB Connected Successfully!");
  } catch (err) {
    console.log("❌ MongoDB Connection Failed!");
    console.log(err.message);
    process.exit(1);
  }
};

module.exports = connectDB;