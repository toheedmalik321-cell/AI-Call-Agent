const fs = require("fs");
const path = require("path");

const Knowledge = require("../models/knowledge");
const { extractText } = require("../services/pdfService");
const {
  detectFileType,
  typeFromExtension,
  typeFromMimetype
} = require("../services/fileSignature");

const UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");

const safeError = (res, err, context) => {
  console.error(`[${context}]`, err && err.message ? err.message : err);
  return res.status(500).json({
    success: false,
    message: "Something went wrong. Please try again.",
  });
};

const removeUploadedFile = async (filePath) => {
  if (!filePath) return;

  const resolved = path.resolve(filePath);

  // Only delete files that live inside our uploads directory.
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return;
  }

  try {
    await fs.promises.unlink(resolved);
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error("[knowledge] could not delete file:", err.message);
    }
  }
};

const publicKnowledge = (doc) => ({
  _id: doc._id,
  title: doc.title,
  fileName: doc.fileName,
  isActive: doc.isActive,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

// ==============================
// Upload PDF
// ==============================

const uploadKnowledge = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      success: false,
      message: "Please upload a PDF, DOCX or TXT file",
    });
  }

  const filePath = req.file.path;

  try {
    // Trust magic bytes, not the browser mimetype. The client extension and
    // mimetype (when known) must agree with what the file actually is.
    const detected = await detectFileType(filePath);
    const extType = typeFromExtension(req.file.originalname);
    const mimeType = typeFromMimetype(req.file.mimetype);

    if (
      !detected ||
      !extType ||
      detected !== extType ||
      (mimeType && mimeType !== detected)
    ) {
      await removeUploadedFile(filePath);
      return res.status(400).json({
        success: false,
        message: "File content does not match its type. Upload a real PDF, DOCX or TXT file.",
      });
    }

    const fileText = await extractText(filePath, detected);

    if (!fileText || !fileText.trim()) {
      await removeUploadedFile(filePath);
      return res.status(400).json({
        success: false,
        message: "No readable text was found in this file.",
      });
    }

    const title =
      typeof req.body.title === "string" && req.body.title.trim()
        ? req.body.title.trim().slice(0, 150)
        : path.basename(req.file.originalname || "Knowledge").slice(0, 150);

    // Multiple documents may stay active: the AI searches across all active
    // documents instead of only seeing whichever was uploaded last.
    const knowledge = await Knowledge.create({
      user: req.user.id,
      title,
      fileName: req.file.filename,
      filePath,
      content: fileText,
      isActive: true,
    });

    return res.status(201).json({
      success: true,
      message: "Knowledge Uploaded Successfully!",
      data: publicKnowledge(knowledge),
    });
  } catch (err) {
    // A failed parse must not leave an orphan file on disk.
    await removeUploadedFile(filePath);
    return safeError(res, err, "uploadKnowledge");
  }
};

// ==============================
// Get All Knowledge (metadata only)
// ==============================

const getKnowledge = async (req, res) => {
  try {
    const knowledge = await Knowledge.find({
      user: req.user.id,
    })
      .select("title fileName isActive createdAt updatedAt")
      .sort({
        createdAt: -1,
      });

    return res.status(200).json({
      success: true,
      totalFiles: knowledge.length,
      data: knowledge,
    });
  } catch (err) {
    return safeError(res, err, "getKnowledge");
  }
};

// ==============================
// Get Single Knowledge (full text for the view page)
// ==============================

const getKnowledgeById = async (req, res) => {
  try {
    const knowledge = await Knowledge.findOne({
      _id: req.params.id,
      user: req.user.id,
    }).select("title fileName content isActive createdAt updatedAt");

    if (!knowledge) {
      return res.status(404).json({
        success: false,
        message: "Knowledge not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: knowledge,
    });
  } catch (err) {
    return safeError(res, err, "getKnowledgeById");
  }
};

// ==============================
// Delete Knowledge
// ==============================

const deleteKnowledge = async (req, res) => {
  try {
    const knowledge = await Knowledge.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!knowledge) {
      return res.status(404).json({
        success: false,
        message: "Knowledge not found",
      });
    }

    const wasActive = knowledge.isActive;
    const filePath = knowledge.filePath;

    await knowledge.deleteOne();
    await removeUploadedFile(filePath);

    if (wasActive) {
      const latest = await Knowledge.findOne({
        user: req.user.id,
      }).sort({ createdAt: -1 });

      if (latest) {
        latest.isActive = true;
        await latest.save();
      }
    }

    return res.status(200).json({
      success: true,
      message: "Knowledge Deleted Successfully!",
    });
  } catch (err) {
    return safeError(res, err, "deleteKnowledge");
  }
};

// ==============================
// Activate Knowledge
// ==============================

const makeActiveKnowledge = async (req, res) => {
  try {
    const knowledge = await Knowledge.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!knowledge) {
      return res.status(404).json({
        success: false,
        message: "Knowledge not found",
      });
    }

    knowledge.isActive = true;
    await knowledge.save();

    return res.status(200).json({
      success: true,
      message: "Knowledge Activated Successfully!",
    });
  } catch (err) {
    return safeError(res, err, "makeActiveKnowledge");
  }
};

// ==============================
// Deactivate Knowledge
// ==============================

const makeInactiveKnowledge = async (req, res) => {
  try {
    const knowledge = await Knowledge.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!knowledge) {
      return res.status(404).json({
        success: false,
        message: "Knowledge not found",
      });
    }

    knowledge.isActive = false;
    await knowledge.save();

    return res.status(200).json({
      success: true,
      message: "Knowledge Deactivated Successfully!",
    });
  } catch (err) {
    return safeError(res, err, "makeInactiveKnowledge");
  }
};

module.exports = {
  uploadKnowledge,
  getKnowledge,
  getKnowledgeById,
  deleteKnowledge,
  makeActiveKnowledge,
  makeInactiveKnowledge,
};
