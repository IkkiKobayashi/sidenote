import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { extractText } from 'unpdf';

export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_EXTRACTED_CHARS = 20000;
export const MAX_DOCX_XML_BYTES = 12 * 1024 * 1024; // 12 MB zip-bomb ceiling
export const ALLOWED_EXTENSIONS = Object.freeze(['.pdf', '.docx', '.txt']);

const MIN_EXTRACTED_CHARS = 20;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CDH_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;

export class ExtractionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ExtractionError';
    this.status = status;
    this.code = code;
  }
}

export function getTempUploadDir() {
  return path.join(os.tmpdir(), 'sidenote-uploads');
}

export function cleanupStaleTempFiles(maxAgeMs = 5 * 60 * 1000) {
  const dir = getTempUploadDir();
  try {
    if (!fs.existsSync(dir)) return;
    const now = Date.now();
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.tmp')) continue;
      const fullPath = path.join(dir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) {
          fs.rmSync(fullPath, { force: true });
        }
      } catch {
        // Ignore single-file race or permission errors
      }
    }
  } catch {
    // Ignore directory read errors during startup cleanup
  }
}

function normalizeExtractedText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isValidXmlCodePoint(cp) {
  return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
}

function decodeXmlEntities(input) {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      return isValidXmlCodePoint(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      return isValidXmlCodePoint(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function hasPdfSignature(buf) {
  const head = buf.subarray(0, Math.min(1024, buf.length)).toString('latin1');
  return head.includes('%PDF-');
}

function hasZipSignature(buf) {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function hasKnownBinarySignature(buf) {
  if (hasPdfSignature(buf.subarray(0, 16))) return true;
  if (hasZipSignature(buf)) return true;
  // PNG: 89 50 4E 47
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // PE/EXE: MZ
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true;
  // GIF87a / GIF89a
  if (buf.length >= 4 && buf.subarray(0, 4).toString('latin1') === 'GIF8') return true;
  return false;
}

function extractTxt(buf) {
  if (hasKnownBinarySignature(buf)) {
    throw new ExtractionError(
      422,
      'BINARY_TXT',
      'This .txt file appears to contain binary data rather than readable text.'
    );
  }

  let decoded;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    decoded = new TextDecoder('utf-16le').decode(buf.subarray(2));
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    decoded = new TextDecoder('utf-16be').decode(buf.subarray(2));
  } else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    decoded = buf.subarray(3).toString('utf8');
  } else {
    decoded = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }

  if (decoded.includes('\u0000')) {
    throw new ExtractionError(
      422,
      'BINARY_TXT',
      'This .txt file appears to contain binary data rather than readable text.'
    );
  }

  const controlMatches = decoded.match(/[\x01-\x08\x0e-\x1f]/g);
  if (controlMatches && decoded.length > 0 && controlMatches.length / decoded.length > 0.01) {
    throw new ExtractionError(
      422,
      'BINARY_TXT',
      'This .txt file appears to contain binary data rather than readable text.'
    );
  }

  return { text: decoded, pageCount: null };
}

function findZipEndOfCentralDir(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) return i;
  }
  return -1;
}

function extractZipEntry(buf, entryName) {
  const eocdOffset = findZipEndOfCentralDir(buf);
  if (eocdOffset === -1) {
    throw new ExtractionError(
      422,
      'INVALID_DOCX',
      'This file does not appear to be a valid Word (.docx) document.'
    );
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== ZIP_CDH_SIG) break;

    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buf.length) break;
    const name = buf.subarray(cursor + 46, nameEnd).toString('utf8');

    if (name === entryName) {
      if (uncompressedSize > MAX_DOCX_XML_BYTES || compressedSize > buf.length) {
        throw new ExtractionError(
          413,
          'DOCX_TOO_LARGE',
          'Document content is too large to extract safely.'
        );
      }

      if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== ZIP_LFH_SIG) {
        throw new ExtractionError(
          422,
          'INVALID_DOCX',
          'This Word (.docx) file appears to be damaged.'
        );
      }

      const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > buf.length) {
        throw new ExtractionError(
          422,
          'INVALID_DOCX',
          'This Word (.docx) file appears to be truncated or damaged.'
        );
      }

      const slice = buf.subarray(dataStart, dataEnd);
      if (method === 0) return slice;
      if (method === 8) {
        try {
          return zlib.inflateRawSync(slice, { maxOutputLength: MAX_DOCX_XML_BYTES });
        } catch {
          throw new ExtractionError(
            422,
            'INVALID_DOCX',
            'Could not decompress the Word (.docx) document contents.'
          );
        }
      }

      throw new ExtractionError(
        422,
        'UNSUPPORTED_DOCX_COMPRESSION',
        'This Word (.docx) file uses an unsupported compression method.'
      );
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  return null;
}

function xmlToPlainText(xml) {
  const structured = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<\/w:tc>/g, ' ')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n\n')
    .replace(/<\/w:tr>/g, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(structured);
}

function extractDocx(buf) {
  if (!hasZipSignature(buf)) {
    throw new ExtractionError(
      422,
      'INVALID_DOCX',
      'This file does not appear to be a valid Word (.docx) document.'
    );
  }

  const xmlBuffer = extractZipEntry(buf, 'word/document.xml');
  if (!xmlBuffer) {
    throw new ExtractionError(
      422,
      'INVALID_DOCX',
      'This file is a ZIP archive, not a valid Word (.docx) document.'
    );
  }

  const text = xmlToPlainText(xmlBuffer.toString('utf8'));
  return { text, pageCount: null };
}

async function extractPdf(buf) {
  if (!hasPdfSignature(buf)) {
    throw new ExtractionError(
      422,
      'INVALID_PDF',
      'This file does not appear to be a valid PDF document.'
    );
  }

  let parsed;
  try {
    // Convert Node Buffer to a plain Uint8Array so pdf.js never rejects Buffer instances
    const uint8 = Uint8Array.from(buf);
    parsed = await extractText(uint8, { mergePages: false });
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/password/i.test(msg)) {
      throw new ExtractionError(
        422,
        'ENCRYPTED_PDF',
        'This PDF is password-protected. Please upload an unlocked PDF or paste the text directly.'
      );
    }
    throw new ExtractionError(
      422,
      'UNREADABLE_PDF',
      'Could not read this PDF—it may be password-protected or damaged. Try an unlocked PDF or paste the text directly.'
    );
  }

  const pages = Array.isArray(parsed?.text) ? parsed.text : [String(parsed?.text || '')];
  const totalPages = Number.isFinite(parsed?.totalPages) ? parsed.totalPages : pages.length;
  const joined = pages.join('\n\n');
  const compactLen = joined.replace(/\s+/g, '').length;

  if (totalPages >= 1 && compactLen < MIN_EXTRACTED_CHARS) {
    throw new ExtractionError(
      422,
      'SCANNED_OR_EMPTY_PDF',
      'No readable text could be extracted from this PDF. It may be a scanned image—SideNote does not include OCR yet. Paste the text directly or upload a text-based PDF, DOCX, or TXT file.'
    );
  }

  return { text: joined, pageCount: totalPages };
}

function truncateCleanly(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false, warning: null };
  const windowStart = Math.max(0, maxChars - 500);
  const candidate = text.slice(0, maxChars);
  const lastNewline = candidate.lastIndexOf('\n');
  const lastSpace = candidate.lastIndexOf(' ');
  const cutAt =
    lastNewline >= windowStart
      ? lastNewline
      : lastSpace >= windowStart
      ? lastSpace
      : maxChars;
  return {
    text: text.slice(0, cutAt).trimEnd(),
    truncated: true,
    warning: `Document exceeded ${maxChars.toLocaleString()} characters; loaded the first ${cutAt.toLocaleString()} characters for analysis.`,
  };
}

export async function extractDocumentFromBuffer({ buffer, filename, mimeType = '' }) {
  void mimeType;
  const safeName = typeof filename === 'string' ? path.basename(filename).trim() : '';
  if (!safeName) {
    throw new ExtractionError(400, 'MISSING_FILENAME', 'Uploaded file is missing a filename.');
  }

  const ext = path.extname(safeName).toLowerCase();
  if (ext === '.doc') {
    throw new ExtractionError(
      415,
      'UNSUPPORTED_DOC',
      'Legacy .doc files are not supported yet. Please save the file as .docx, .pdf, or .txt.'
    );
  }
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    throw new ExtractionError(
      415,
      'UNSUPPORTED_TYPE',
      'Unsupported file format. Upload a PDF, DOCX, or TXT document.'
    );
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The selected file is empty.');
  }
  if (buffer.length > MAX_FILE_BYTES) {
    throw new ExtractionError(
      413,
      'FILE_TOO_LARGE',
      'File exceeds the 5 MB limit. Upload a smaller document or paste the text directly.'
    );
  }

  const tempDir = getTempUploadDir();
  fs.mkdirSync(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, `${randomUUID()}.tmp`);

  try {
    await fs.promises.writeFile(tempPath, buffer, { mode: 0o600 });
    const stagedBuffer = await fs.promises.readFile(tempPath);

    let extracted;
    if (ext === '.txt') {
      extracted = extractTxt(stagedBuffer);
    } else if (ext === '.docx') {
      extracted = extractDocx(stagedBuffer);
    } else {
      extracted = await extractPdf(stagedBuffer);
    }

    const normalized = normalizeExtractedText(extracted.text);
    if (normalized.length < MIN_EXTRACTED_CHARS) {
      throw new ExtractionError(
        422,
        'TEXT_TOO_SHORT',
        'Extracted text is shorter than 20 characters. Upload a fuller document or paste more text.'
      );
    }

    const { text: finalText, truncated, warning } = truncateCleanly(normalized, MAX_EXTRACTED_CHARS);
    return {
      filename: safeName,
      fileType: ext.slice(1),
      byteSize: buffer.length,
      pageCount: extracted.pageCount,
      charCount: finalText.length,
      originalCharCount: normalized.length,
      truncated,
      text: finalText,
      warning,
    };
  } finally {
    await fs.promises.rm(tempPath, { force: true });
  }
}
