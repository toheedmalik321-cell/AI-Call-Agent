const fs = require("fs");
const pdf = require("pdf-parse");
const mammoth = require("mammoth");

// Modern PDFs (xref streams, object streams) often fail with the old bundled
// parser. pdfjs-dist v6 is the primary parser; pdf-parse stays as fallback.
let pdfjsPromise = null;
const getPdfjs = () => {
    if (!pdfjsPromise) {
        pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
    }
    return pdfjsPromise;
};

const extractWithPdfjs = async (buffer) => {
    const pdfjs = await getPdfjs();
    const doc = await pdfjs.getDocument({
        data: new Uint8Array(buffer),
        useSystemFonts: true,
        disableFontFace: true,
        isEvalSupported: false
    }).promise;

    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        pages.push(content.items.map((item) => item.str || "").join(" "));
    }
    if (typeof doc.destroy === "function") await doc.destroy();
    else if (typeof doc.cleanup === "function") await doc.cleanup();
    return pages.join("\n\n");
};

const cleanText = (text) =>
    String(text || "")
        .replace(/[\uE000-\uF8FF]/g, " ") // private-use glyphs from embedded fonts
        .replace(/\u00a0/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

// ==============================
// Extract Text From Uploaded File
// Supports PDF, DOCX and TXT
// ==============================

const extractText = async (filePath, typeOrMimetype) => {
    try {
        const raw = String(typeOrMimetype || "").toLowerCase();
        const type =
            raw === "application/pdf" || raw === "application/x-pdf" ? "pdf" :
            raw === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || raw === "application/msword" ? "docx" :
            raw === "text/plain" ? "txt" : raw;

        // ==========================
        // PDF
        // ==========================

        if (type === "pdf") {
            const buffer = fs.readFileSync(filePath);
            try {
                return cleanText(await extractWithPdfjs(buffer));
            } catch (err) {
                console.warn("[pdfService] pdfjs failed, trying fallback:", err.message);
                const data = await pdf(buffer);
                return cleanText(data.text);
            }
        }

        // ==========================
        // DOCX
        // ==========================

        if (type === "docx") {
            const result = await mammoth.extractRawText({ path: filePath });
            return cleanText(result.value);
        }

        // ==========================
        // TXT
        // ==========================

        if (type === "txt") {
            return cleanText(fs.readFileSync(filePath, "utf8"));
        }

        throw new Error("Unsupported file type.");
    } catch (err) {
        console.error("[pdfService]", err && err.message ? err.message : err);
        throw err;
    }
};

module.exports = { extractText };
