const multer = require("multer");
const path = require("path");
const crypto = require("crypto");

const storage = multer.diskStorage({

    destination: (req, file, cb) => {
        cb(null, path.join(__dirname, "..", "uploads"));
    },

    filename: (req, file, cb) => {
        // Never trust the client filename: strip directories and unsafe
        // characters, keep only the extension, and add a random id.
        const ext = path.extname(file.originalname || "").toLowerCase();
        const safeExt = [".pdf", ".docx", ".txt"].includes(ext) ? ext : "";
        cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${safeExt}`);
    }

});

const fileFilter = (req, file, cb) => {

    const allowedTypes = [

        "application/pdf",
        "application/x-pdf",
        "application/octet-stream",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/msword",
        "text/plain"

    ];

    if (allowedTypes.includes(file.mimetype)) {

        cb(null, true);

    } else {

        const error = new Error("Only PDF, DOCX and TXT files are allowed.");
        error.statusCode = 400;
        cb(error, false);

    }

};

const upload = multer({

    storage,

    fileFilter,

    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB
    }

});

module.exports = upload;
