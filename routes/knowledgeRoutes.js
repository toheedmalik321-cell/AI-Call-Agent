const express = require("express");
const router = express.Router();

const auth = require("../middlewares/auth");
const upload = require("../middlewares/upload");
const validateObjectId = require("../middlewares/validateObjectId");
const {
    uploadKnowledge,
    getKnowledge,
    getKnowledgeById,
    deleteKnowledge,
    makeActiveKnowledge,
    makeInactiveKnowledge
} = require("../controllers/knowledgeController");

// Upload PDF
router.post("/api/knowledge", auth, upload.single("file"), uploadKnowledge);

// Get all documents (metadata only)
router.get("/api/knowledge", auth, getKnowledge);

// Get one document (full text for the view page)
router.get("/api/knowledge/:id", auth, validateObjectId(), getKnowledgeById);

// Delete PDF
router.delete("/api/knowledge/:id", auth, validateObjectId(), deleteKnowledge);
// Make Active PDF
router.put("/api/knowledge/:id/active", auth, validateObjectId(), makeActiveKnowledge);
// Make Inactive PDF
router.put("/api/knowledge/:id/inactive", auth, validateObjectId(), makeInactiveKnowledge);
module.exports = router;
