'use strict';

/**
 * testFileGenerator.js
 * ────────────────────
 * Generates appropriate test files on-the-fly for upload steps.
 * Based on the step description and test data, creates the correct file type:
 * - Valid PDF (small, valid structure)
 * - Invalid file (JPG/PNG/DOC when PDF expected)
 * - Oversized file (>5MB)
 * - Wrong document type (valid PDF but wrong content)
 */

const fs = require('fs');
const path = require('path');

const TEST_FILES_DIR = path.resolve(__dirname, '../../configs/tmp/test-files');

// Ensure test files directory exists
fs.mkdirSync(TEST_FILES_DIR, { recursive: true });

/**
 * Generate a minimal valid PDF file.
 * @param {string} content - Text content to embed in the PDF
 * @param {number} [sizeKB] - Approximate target size in KB (for oversized tests)
 * @returns {string} Path to generated PDF file
 */
function generatePDF(content = 'Test Document', sizeKB = 1) {
  const filename = `test-${Date.now()}.pdf`;
  const filePath = path.join(TEST_FILES_DIR, filename);

  // Minimal valid PDF structure
  let pdfContent = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj

2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj

3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj

4 0 obj
<< /Length ${content.length + 44} >>
stream
BT
/F1 12 Tf
100 700 Td
(${content}) Tj
ET
endstream
endobj

5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj

xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000266 00000 n 
0000000${String(300 + content.length).padStart(3, '0')} 00000 n 

trailer
<< /Size 6 /Root 1 0 R >>
startxref
${350 + content.length}
%%EOF`;

  // If oversized, pad with comments to reach target size
  if (sizeKB > 10) {
    const targetBytes = sizeKB * 1024;
    const padding = '% ' + 'X'.repeat(1000) + '\n';
    while (Buffer.byteLength(pdfContent) < targetBytes) {
      pdfContent += padding;
    }
  }

  fs.writeFileSync(filePath, pdfContent);
  return filePath;
}

/**
 * Generate a minimal JPEG file (actually just bytes with JPEG header).
 * @returns {string} Path to generated JPG file
 */
function generateJPG() {
  const filename = `test-${Date.now()}.jpg`;
  const filePath = path.join(TEST_FILES_DIR, filename);

  // Minimal JPEG: SOI marker + JFIF header + minimal data + EOI
  const jpegHeader = Buffer.from([
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
  ]);
  // Add some body data and EOI marker
  const body = Buffer.alloc(100, 0x00);
  const eoi = Buffer.from([0xFF, 0xD9]);

  fs.writeFileSync(filePath, Buffer.concat([jpegHeader, body, eoi]));
  return filePath;
}

/**
 * Generate a minimal PNG file.
 * @returns {string} Path to generated PNG file
 */
function generatePNG() {
  const filename = `test-${Date.now()}.png`;
  const filePath = path.join(TEST_FILES_DIR, filename);

  // Minimal 1x1 pixel PNG
  const pngData = Buffer.from([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, // IHDR chunk
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, // 8-bit RGB
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, // IDAT chunk
    0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00, // compressed data
    0x00, 0x00, 0x02, 0x00, 0x01, 0xE2, 0x21, 0xBC,
    0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, // IEND chunk
    0x44, 0xAE, 0x42, 0x60, 0x82
  ]);

  fs.writeFileSync(filePath, pngData);
  return filePath;
}

/**
 * Generate a DOC-like file (plain text with .doc extension).
 * @returns {string} Path to generated DOC file
 */
function generateDOC() {
  const filename = `test-${Date.now()}.doc`;
  const filePath = path.join(TEST_FILES_DIR, filename);
  fs.writeFileSync(filePath, 'This is a test document file, not a PDF.');
  return filePath;
}

/**
 * Determine the appropriate test file to generate based on step description and test data.
 *
 * @param {string} stepDescription - The raw step text (e.g., "Upload JPG/PNG/DOC file")
 * @param {string} testData - Test data field value
 * @returns {{ filePath: string, mimeType: string } | null} Generated file info or null if not an upload step
 */
function generateTestFile(stepDescription, testData) {
  const desc = (stepDescription || '').toLowerCase();
  const data = (testData || '').toLowerCase();

  // Oversized PDF (>5MB)
  if (desc.includes('>') && desc.includes('5mb') || desc.includes('over 5mb') || desc.includes('large') || data.includes('> 5mb') || data.includes('>5mb')) {
    return { filePath: generatePDF('Oversized test document for size validation', 5200), mimeType: 'application/pdf' };
  }

  // Wrong file type — needs to be non-PDF (JPG/PNG/DOC)
  if (desc.includes('jpg') || desc.includes('png') || desc.includes('doc') || desc.includes('non-pdf') || desc.includes('image')) {
    if (desc.includes('jpg') || desc.includes('jpeg')) {
      return { filePath: generateJPG(), mimeType: 'image/jpeg' };
    }
    if (desc.includes('png')) {
      return { filePath: generatePNG(), mimeType: 'image/png' };
    }
    if (desc.includes('doc')) {
      return { filePath: generateDOC(), mimeType: 'application/msword' };
    }
    // Default non-PDF: use JPG
    return { filePath: generateJPG(), mimeType: 'image/jpeg' };
  }

  // Wrong document type (valid PDF but wrong content, e.g., membership cert instead of IEC)
  if (desc.includes('wrong') || desc.includes('membership') || desc.includes('epc') || desc.includes('sepc') || desc.includes('not an iec')) {
    return { filePath: generatePDF('EPC Membership Certificate - NOT an IEC document'), mimeType: 'application/pdf' };
  }

  // Default: valid small PDF
  if (desc.includes('pdf') || desc.includes('upload') || desc.includes('certificate') || desc.includes('file')) {
    return { filePath: generatePDF('IEC Certificate - Test Document A1B2C3D4E5'), mimeType: 'application/pdf' };
  }

  return null;
}

/**
 * Clean up generated test files older than 1 hour.
 */
function cleanupTestFiles() {
  try {
    const files = fs.readdirSync(TEST_FILES_DIR);
    const oneHourAgo = Date.now() - 3600000;
    for (const file of files) {
      const filePath = path.join(TEST_FILES_DIR, file);
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs < oneHourAgo) {
        fs.unlinkSync(filePath);
      }
    }
  } catch {}
}

module.exports = { generateTestFile, generatePDF, generateJPG, generatePNG, generateDOC, cleanupTestFiles, TEST_FILES_DIR };
