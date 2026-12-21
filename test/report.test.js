import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractText } from 'unpdf';
import { basicAnalyze } from '../server/analyze.js';
import {
  buildReportFilename,
  generatePdfReport,
  generateTxtReport,
  ReportError,
  validateReportPayload,
} from '../server/report.js';

const SAMPLE_LEASE = [
  '1. Monthly Rent and Deposit. Tenant pays a monthly rent of ₱12,500 due on the 5th of each month and a security deposit of ₱25,000, refundable after the move-out inspection.',
  '2. Automatic Renewal. This lease renews automatically for another 12 months unless Tenant gives written notice 60 days before the end date.',
  '3. Late Fees and Surcharges. A penalty of 10% applies to any payment received more than 3 days late, plus an administrative fee of ₱500 per reminder notice.',
  '4. Early Termination. Tenant may terminate early only by paying the remaining rent in full, and Landlord may modify house rules and parking fees at any time at its sole discretion.',
  '5. Maintenance and Quiet Use. Tenant will keep the unit clean and handle general wear and tear inside the premises.',
  '6. Fixed Terms and Refunds. Monthly rent and fees remain fixed for the 12-month term unless agreed in writing by both parties, and all deposits are non-refundable upon early move-out.',
].join('\n\n');

const SAMPLE_CHAT_TURNS = [
  {
    question: 'What are the main risks here?',
    reply: {
      mode: 'basic',
      answer: 'The main flagged clauses are Clause 4, Clause 2, and Clause 3.',
      explicitFacts: [
        'Clause 4 states the landlord may modify house rules and parking fees at sole discretion.',
        'Clause 2 states the lease renews automatically unless written notice is given 60 days ahead.',
      ],
      interpretation: 'These terms could create unexpected costs or lock-in if you miss a deadline.',
      missingInfo: 'The deposit return timeline is not stated.',
      citedClauseIds: [2, 3, 4],
      suggestedFollowUp: 'Can the landlord remove the sole-discretion fee change clause?',
    },
  },
];

test('buildReportFilename produces safe filenames with no traversal or control chars', () => {
  const fixedDate = new Date('2026-12-22T00:00:00Z');
  assert.equal(
    buildReportFilename('Residential Lease / Rental Agreement', '../../evil\r\nlease(final).pdf', 'pdf', fixedDate),
    'sidenote-evil-lease-final-2026-12-22.pdf'
  );
  assert.equal(
    buildReportFilename('Employment / Work Agreement', '', 'txt', fixedDate),
    'sidenote-employment-work-agreement-2026-12-22.txt'
  );
  assert.equal(
    buildReportFilename('!!!', '///', 'pdf', fixedDate),
    'sidenote-document-2026-12-22.pdf'
  );
});

test('validateReportPayload rejects invalid formats, missing analysis, and empty clauses', () => {
  const analysis = basicAnalyze(SAMPLE_LEASE);
  assert.throws(
    () => validateReportPayload({ format: 'docx', analysis }),
    (err) => err instanceof ReportError && err.code === 'INVALID_FORMAT' && err.status === 400
  );
  assert.throws(
    () => validateReportPayload({ format: 'pdf' }),
    (err) => err instanceof ReportError && err.code === 'INVALID_ANALYSIS'
  );
  assert.throws(
    () => validateReportPayload({ format: 'txt', analysis: { clauses: [] } }),
    (err) => err instanceof ReportError && err.code === 'INVALID_ANALYSIS'
  );
});

test('generateTxtReport includes all required sections, preserves peso sign, and omits empty chat', () => {
  const analysis = basicAnalyze(SAMPLE_LEASE);
  const payload = validateReportPayload({
    format: 'txt',
    analysis,
    metadata: { filename: 'sample-lease.pdf', generatedAt: '2026-12-22T01:00:00Z' },
  });
  const txt = generateTxtReport(payload);

  assert.match(txt, /SIDENOTE — DOCUMENT UNDERSTANDING REPORT/);
  assert.match(txt, /Source file:\s+sample-lease\.pdf/);
  assert.match(txt, /1\. DOCUMENT OVERVIEW/);
  assert.match(txt, /2\. RISK SUMMARY/);
  assert.match(txt, /3\. IMPORTANT CONDITIONS/);
  assert.match(txt, /4\. POTENTIAL INCONSISTENCIES/);
  assert.match(txt, /5\. MISSING INFORMATION/);
  assert.match(txt, /6\. INDIVIDUAL CLAUSE ANALYSIS/);
  assert.match(txt, /7\. QUESTIONS TO ASK BEFORE YOU SIGN/);
  assert.doesNotMatch(txt, /8\. ASK SIDENOTE — SESSION Q&A/);
  assert.match(txt, /EDUCATIONAL DISCLAIMER/);
  assert.match(txt, /not a legal adviser/i);
  assert.match(txt, /does not mean a clause is legally safe/i);
  assert.match(txt, /₱12,500/);
  assert.match(txt, /CLAUSE #1/);
  assert.match(txt, /CLAUSE #6/);
});

test('generateTxtReport shows Not specified when overview fields are absent and includes chat turns when provided', () => {
  const minimalAnalysis = {
    mode: 'basic',
    clauses: [
      {
        id: 1,
        title: 'General Term',
        text: 'Both parties agree to meet at the office to confirm schedules.',
        risk: 'low',
        plain: 'Sets a meeting to confirm schedules.',
        reason: 'No warning terms were spotted.',
        implications: 'Low risk does not mean legally safe.',
        question: '',
        questionCategory: 'Clarification',
      },
    ],
  };

  const payload = validateReportPayload({
    format: 'txt',
    analysis: minimalAnalysis,
    chatTurns: SAMPLE_CHAT_TURNS,
    metadata: { generatedAt: '2026-12-22T01:00:00Z' },
  });
  const txt = generateTxtReport(payload);

  assert.match(txt, /Not specified in the document/);
  assert.match(txt, /8\. ASK SIDENOTE — SESSION Q&A/);
  assert.match(txt, /What are the main risks here\?/);
  assert.match(txt, /Referenced clauses: Clause 2, Clause 3, Clause 4/);
});

test('generatePdfReport produces a valid multi-page PDF parseable by unpdf', async () => {
  const analysis = basicAnalyze(SAMPLE_LEASE);
  const payload = validateReportPayload({
    format: 'pdf',
    analysis,
    chatTurns: SAMPLE_CHAT_TURNS,
    metadata: { filename: 'sample-lease.pdf', generatedAt: '2026-12-22T01:00:00Z' },
  });

  const pdfBuf = generatePdfReport(payload);
  assert.ok(Buffer.isBuffer(pdfBuf));
  assert.ok(pdfBuf.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));
  assert.match(pdfBuf.subarray(-32).toString('latin1'), /%%EOF/);

  const extracted = await extractText(Uint8Array.from(pdfBuf), { mergePages: false });
  assert.ok(extracted.totalPages >= 2, `Expected multi-page PDF, got ${extracted.totalPages} page(s)`);
  const fullText = extracted.text.join('\n');

  assert.match(fullText, /SideNote/);
  assert.match(fullText, /1\. Document overview/);
  assert.match(fullText, /2\. Risk summary/);
  assert.match(fullText, /3\. Important conditions/);
  assert.match(fullText, /4\. Potential inconsistencies/);
  assert.match(fullText, /5\. Missing information/);
  assert.match(fullText, /6\. Individual clause analysis/);
  assert.match(fullText, /7\. Questions to ask before you sign/);
  assert.match(fullText, /8\. Ask SideNote/);
  assert.match(fullText, /EDUCATIONAL DISCLAIMER/);
  assert.match(fullText, /not a legal adviser/i);
  assert.match(fullText, /PHP 12,500/);
  assert.match(fullText, /Page 1 of/);
  assert.match(fullText, /Page 2 of/);
  assert.doesNotMatch(fullText, /\u20B1/);
});
