const fs = require("fs");

// =============================================================================
// fileSignature.js - Verify the real file type from its magic bytes.
//
// Browsers send inconsistent Content-Type values for PDFs/Word files, and the
// browser-supplied mimetype can be spoofed. Detect from bytes instead, then
// require that the client extension agrees with the detected type.
// =============================================================================

const PDF_MAGIC = Buffer.from("%PDF-");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b]); // DOCX is a ZIP archive

const MIME_TYPES = {
    "application/pdf": "pdf",
    "application/x-pdf": "pdf",
    "application/octet-stream": null, // resolved from bytes/extension
    "": null,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/msword": "docx",
    "text/plain": "txt",
    "text/rtf": null
};

const EXT_TYPES = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".txt": "txt"
};

const typeFromMimetype = (mimetype) =>
    Object.prototype.hasOwnProperty.call(MIME_TYPES, String(mimetype || "").toLowerCase())
        ? MIME_TYPES[String(mimetype).toLowerCase()]
        : null;

const typeFromExtension = (name) => EXT_TYPES[String(pathExt(name))] || null;

function pathExt(name) {
    const raw = String(name || "");
    const dot = raw.lastIndexOf(".");
    return dot === -1 ? "" : raw.slice(dot).toLowerCase();
}

async function detectFileType(filePath) {
    const handle = await fs.promises.open(filePath, "r");
    try {
        const buffer = Buffer.alloc(1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytesRead);

        if (head.indexOf(PDF_MAGIC) !== -1) return "pdf";
        if (head[0] === ZIP_MAGIC[0] && head[1] === ZIP_MAGIC[1]) return "docx";
        if (!head.includes(0)) return "txt";
        return null;
    } finally {
        await handle.close();
    }
}

async function verifyFileSignature(filePath, mimetype) {
    const detected = await detectFileType(filePath);
    if (!detected) return false;
    const expected = typeFromMimetype(mimetype);
    // null means "unknown/octet-stream": trust the byte detection in that case.
    return expected === null || expected === detected;
}

module.exports = {
    detectFileType,
    typeFromMimetype,
    typeFromExtension,
    verifyFileSignature
};
