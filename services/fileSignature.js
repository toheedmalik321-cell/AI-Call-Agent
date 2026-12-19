const fs = require("fs");

// =============================================================================
// fileSignature.js - Verify the real file type from its magic bytes.
//
// The browser-supplied mimetype can be spoofed, so a ".exe" renamed to ".pdf"
// with a forged Content-Type would otherwise reach pdf-parse/mammoth.
// =============================================================================

const PDF_MAGIC = Buffer.from("%PDF-");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b]); // DOCX is a ZIP archive

async function verifyFileSignature(filePath, mimetype) {
    const handle = await fs.promises.open(filePath, "r");

    try {
        const buffer = Buffer.alloc(16);
        const { bytesRead } = await handle.read(buffer, 0, 16, 0);
        const head = buffer.subarray(0, bytesRead);

        if (mimetype === "application/pdf") {
            return head.subarray(0, 5).equals(PDF_MAGIC);
        }

        if (
            mimetype ===
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ) {
            return head[0] === ZIP_MAGIC[0] && head[1] === ZIP_MAGIC[1];
        }

        if (mimetype === "text/plain") {
            // Reject binary/NUL bytes pretending to be text.
            return !head.includes(0);
        }

        return false;
    } finally {
        await handle.close();
    }
}

module.exports = { verifyFileSignature };
