import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  extractDocumentFromBuffer,
  ExtractionError,
  getTempUploadDir,
  MAX_FILE_BYTES,
} from '../server/extract.js';
import { buildDocx, buildPdf, buildZip } from './fixtures.js';

function countTempFiles() {
  const dir = getTempUploadDir();
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length;
}

test('extracts UTF-8 TXT document cleanly', async () => {
  const text = '1. Monthly Rent. Tenant pays monthly rent due on the 5th of each month.';
  const res = await extractDocumentFromBuffer({
    buffer: Buffer.from(text, 'utf8'),
    filename: 'lease.txt',
  });
  assert.equal(res.fileType, 'txt');
  assert.equal(res.filename, 'lease.txt');
  assert.equal(res.truncated, false);
  assert.match(res.text, /Tenant pays monthly rent/);
});

test('extracts UTF-16LE BOM TXT document cleanly', async () => {
  const bom = Buffer.from([0xff, 0xfe]);
  const content = Buffer.from('1. Deposit. Refundable security deposit after move-out inspection.', 'utf16le');
  const res = await extractDocumentFromBuffer({
    buffer: Buffer.concat([bom, content]),
    filename: 'utf16-notes.txt',
  });
  assert.match(res.text, /Refundable security deposit/);
});

test('rejects binary data disguised as .txt', async () => {
  const fake = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: fake, filename: 'fake.txt' }),
    (err) => err instanceof ExtractionError && err.status === 422 && err.code === 'BINARY_TXT'
  );
});

test('extracts paragraphs and XML entities from a real DOCX buffer', async () => {
  const docx = buildDocx([
    '1. Rent &amp; Deposit. Tenant pays PHP 12,000 monthly.',
    '2. Renewal. Lease renews automatically with 60 days notice.',
  ]);
  const res = await extractDocumentFromBuffer({
    buffer: docx,
    filename: 'contract.docx',
  });
  assert.equal(res.fileType, 'docx');
  assert.match(res.text, /Rent & Deposit/);
  assert.match(res.text, /renews automatically/);
});

test('rejects non-Word ZIP disguised as .docx and rejects legacy .doc', async () => {
  const plainZip = buildZip([{ name: 'notes.txt', data: 'just a zip file not a docx' }]);
  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: plainZip, filename: 'fake.docx' }),
    (err) => err instanceof ExtractionError && err.status === 422
  );

  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: Buffer.from('legacy doc bytes'), filename: 'old.doc' }),
    (err) => err instanceof ExtractionError && err.status === 415 && err.code === 'UNSUPPORTED_DOC'
  );
});

test('extracts text from a real text-based PDF via unpdf', async () => {
  const pdf = buildPdf([
    '1. Monthly Rent. Tenant pays PHP 12500 monthly rent.',
    '2. Late Fee. A penalty of 10 percent applies after 3 days.',
  ]);
  const res = await extractDocumentFromBuffer({
    buffer: pdf,
    filename: 'lease.pdf',
  });
  assert.equal(res.fileType, 'pdf');
  assert.equal(res.pageCount, 1);
  assert.match(res.text, /Monthly Rent/);
  assert.match(res.text, /Late Fee/);
});

test('rejects empty/scanned PDF gracefully without OCR', async () => {
  const scannedPdf = buildPdf([]);
  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: scannedPdf, filename: 'scanned.pdf' }),
    (err) =>
      err instanceof ExtractionError &&
      err.status === 422 &&
      err.code === 'SCANNED_OR_EMPTY_PDF' &&
      /scanned|OCR/i.test(err.message)
  );
});

test('rejects corrupted PDF gracefully', async () => {
  const badPdf = Buffer.from('%PDF-1.4\nnot a real pdf structure at all', 'latin1');
  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: badPdf, filename: 'broken.pdf' }),
    (err) => err instanceof ExtractionError && err.status === 422
  );
});

test('rejects oversized files (>5 MB) and truncates text over 20,000 characters', async () => {
  const huge = Buffer.alloc(MAX_FILE_BYTES + 10, 0x41);
  await assert.rejects(
    () => extractDocumentFromBuffer({ buffer: huge, filename: 'huge.txt' }),
    (err) => err instanceof ExtractionError && err.status === 413 && err.code === 'FILE_TOO_LARGE'
  );

  const longTxt = Array.from({ length: 420 }, (_, i) => `${i + 1}. Sample clause line describing obligations clearly.`).join('\n');
  assert.ok(longTxt.length > 20000);
  const res = await extractDocumentFromBuffer({
    buffer: Buffer.from(longTxt, 'utf8'),
    filename: 'long.txt',
  });
  assert.equal(res.truncated, true);
  assert.ok(res.charCount <= 20000);
  assert.match(res.warning, /20,000 characters/);
});

test('cleans up all temporary upload files after success and failure', () => {
  assert.equal(countTempFiles(), 0);
});
