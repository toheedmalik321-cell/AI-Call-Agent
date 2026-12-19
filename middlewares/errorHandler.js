const errorHandler = (err, req, res, next) => {
  // Log the full error server-side; never send the stack to the client.
  console.error("[error]", err && err.stack ? err.stack : err);

  // Multer (file upload) errors
  if (err && err.name === "MulterError") {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "File is too large. Maximum size is 10MB."
        : "File upload failed. Please check the file and try again.";
    return res.status(400).json({ success: false, message });
  }

  // Mongoose validation errors
  if (err && err.name === "ValidationError") {
    return res.status(400).json({
      success: false,
      message: "Invalid input. Please check the submitted values.",
    });
  }

  // Mongoose duplicate key
  if (err && err.code === 11000) {
    return res.status(400).json({
      success: false,
      message: "That value is already in use.",
    });
  }

  const statusCode = err.statusCode || err.status || 500;

  const message =
    statusCode >= 500 && process.env.NODE_ENV === "production"
      ? "Internal Server Error"
      : err.message || "Internal Server Error";

  res.status(statusCode).json({
    success: false,
    message,
  });
};

module.exports = errorHandler;
