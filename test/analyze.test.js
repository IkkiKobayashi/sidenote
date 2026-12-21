import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze,
  basicAnalyze,
  detectDocumentType,
  normalizeRisk,
  splitClauses,
} from '../server/analyze.js';

// ---- Original baseline tests (preserved) ----
test('splits paragraphs into numbered clauses', () => {
  assert.equal(splitClauses('One is here.\n\nTwo is here.\n\nThree is here.').length, 3);
});

test('flags auto-renewal as high risk and lists a question', () => {
  const r = basicAnalyze('This lease renews automatically unless you give 60 days notice.');
  assert.equal(r.clauses[0].risk, 'high');
  assert.equal(r.clauses[0].riskLabel, 'HIGH — Look Closely');
  assert.equal(r.questions.length, 1);
});

test('plain clauses stay low risk with non-legal-safety caution', () => {
  const r = basicAnalyze('The tenant will keep the garden tidy at all times.');
  assert.equal(r.clauses[0].risk, 'low');
  assert.equal(r.clauses[0].riskLabel, 'LOW — Generally Clear');
  assert.match(r.clauses[0].implications, /does not mean/i);
  assert.match(r.clauses[0].implications, /legally safe/i);
});

test('two numbered paragraphs stay two clauses', () => {
  const clauses = splitClauses(
    '1. Renewal. This lease renews automatically.\n\n2. Garden. Tenant keeps it tidy.'
  );
  assert.equal(clauses.length, 2);
  assert.equal(clauses[0].title, 'Renewal');
  assert.equal(clauses[1].title, 'Garden');
});

const stub = (fn) => {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  return () => {
    globalThis.fetch = real;
  };
};
const reply = (text, ok = true) => async () => ({
  ok,
  status: ok ? 200 : 503,
  json: async () => ({ content: [{ text }] }),
});
const LEASE = 'This lease renews automatically unless you give notice.';

test('a valid AI reply (legacy array shape) is validated and used', async () => {
  const restore = stub(reply('[{"id":1,"risk":"high","plain":"Plain.","question":"Q?"}]'));
  const r = await analyze(LEASE, 'key');
  restore();
  assert.equal(r.mode, 'ai');
  assert.equal(r.clauses[0].risk, 'high');
  assert.equal(r.clauses[0].plain, 'Plain.');
  assert.ok(r.overview);
  assert.ok(Array.isArray(r.hiddenConditions));
  assert.ok(r.categorizedQuestions);
});

test('a bad AI reply falls back to basic checks', async () => {
  const restore = stub(reply('not json'));
  const r = await analyze(LEASE, 'key');
  restore();
  assert.equal(r.mode, 'basic');
  assert.match(r.note, /AI was unavailable/);
});

test('very long documents skip the AI call', async () => {
  const restore = stub(async () => {
    throw new Error('should not be called');
  });
  const text = Array.from({ length: 50 }, (_, i) => `${i + 1}. Clause number ${i + 1} text here.`).join('\n\n');
  const r = await analyze(text, 'key');
  restore();
  assert.match(r.note, /Long document/);
});

test('abbreviations do not split a sentence', () => {
  assert.equal(splitClauses('Fee is Rs. 5,000 payable monthly. Mr. Cruz agrees. Pay on time.').length, 3);
});

// ---- Milestone 1 tests ----
test('normalizeRisk maps legacy medium to moderate and accepts 4 tiers', () => {
  assert.equal(normalizeRisk('low'), 'low');
  assert.equal(normalizeRisk('medium'), 'moderate');
  assert.equal(normalizeRisk('moderate'), 'moderate');
  assert.equal(normalizeRisk('HIGH'), 'high');
  assert.equal(normalizeRisk('critical'), 'critical');
  assert.equal(normalizeRisk('unknown'), null);
});

test('classifies critical conditions accurately', () => {
  const doc = [
    '1. Modifications. Landlord may modify fees and house rules at any time at its sole discretion.',
    '2. Early Exit. Tenant must pay the remaining rent in full to leave early.',
    '3. Liability. Participant irrevocably waives the right to sue for any claims.',
  ].join('\n\n');

  const r = basicAnalyze(doc);
  assert.equal(r.clauses[0].risk, 'critical');
  assert.equal(r.clauses[1].risk, 'critical');
  assert.equal(r.clauses[2].risk, 'critical');
  assert.equal(r.overview.riskDistribution.critical, 3);
  assert.ok(r.hiddenConditions.length >= 3);
  assert.ok(r.hiddenConditions.some((h) => h.category === 'Unilateral modification rights'));
  assert.ok(r.hiddenConditions.some((h) => h.category === 'Termination restrictions'));
  assert.ok(r.hiddenConditions.some((h) => h.category === 'Broad liability or rights waiver'));
});

test('detects document type and uses "Not specified in the document" when missing', () => {
  const simpleText = 'The member will keep the locker area neat and tidy during visits.';
  const r = basicAnalyze(simpleText);
  assert.equal(r.overview.documentType, 'General Agreement / Formal Document');
  assert.equal(r.overview.financialObligations, 'Not specified in the document');
  assert.equal(r.overview.deadlinesAndRestrictions, 'Not specified in the document');
  assert.equal(r.overview.renewalAndTermination, 'Not specified in the document');

  assert.equal(
    detectDocumentType('Tenant pays monthly rent and security deposit to Landlord under this lease.'),
    'Residential Lease / Rental Agreement'
  );
  assert.equal(
    detectDocumentType('Employee salary and benefits from Employer with other duties as assigned.'),
    'Employment / Work Agreement'
  );
});

test('captures multiple hidden conditions inside a single clause', () => {
  const text =
    'A penalty of 10% applies to late rent, plus an administrative fee of ₱500, and the Landlord reserves the right to change rules at any time.';
  const r = basicAnalyze(text);
  const categories = r.hiddenConditions.map((h) => h.category);
  assert.ok(categories.includes('Penalties & late fees'));
  assert.ok(categories.includes('Additional charges'));
  assert.ok(categories.includes('Unilateral modification rights'));
  assert.equal(r.hiddenConditions[0].clauseText, text);
});

test('categorizes questions into Financial, Termination, Responsibilities, and Clarification', () => {
  const doc = [
    '1. Late Fee. A penalty of 10% applies to late payments.',
    '2. Renewal. This lease renews automatically each year.',
    '3. Duties. Employee shall handle other duties as assigned.',
    '4. Changes. Company reserves the right to modify policies without prior notice.',
  ].join('\n\n');

  const r = basicAnalyze(doc);
  assert.ok(r.categorizedQuestions.Financial.length >= 1);
  assert.ok(r.categorizedQuestions.Termination.length >= 1);
  assert.ok(r.categorizedQuestions.Responsibilities.length >= 1);
  assert.ok(r.categorizedQuestions.Clarification.length >= 1);
  assert.equal(r.questions.length, 4);
});

test('enriched AI object reply is validated and prompt wraps untrusted document text', async () => {
  let capturedBody = null;
  const restore = stub(async (_url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [
          {
            text: JSON.stringify({
              documentType: 'Residential Lease',
              overview: {
                financialObligations: 'Deposit mentioned in Clause 1.',
                deadlinesAndRestrictions: 'Not specified in the document',
                renewalAndTermination: 'Not specified in the document',
                overallFindings: 'One deposit clause worth confirming.',
              },
              clauses: [
                {
                  id: 1,
                  risk: 'medium',
                  plain: 'You pay a refundable deposit upfront.',
                  reason: 'Involves upfront payment.',
                  implications: 'Return timing should be confirmed.',
                  question: 'When is the deposit returned?',
                  questionCategory: 'Financial',
                },
              ],
            }),
          },
        ],
      }),
    };
  });

  const r = await analyze('Tenant pays a security deposit before moving in.', 'key');
  restore();

  assert.match(capturedBody.messages[0].content, /<untrusted_document_clauses>/);
  assert.equal(r.mode, 'ai');
  assert.equal(r.overview.documentType, 'Residential Lease');
  assert.equal(r.clauses[0].risk, 'moderate');
  assert.equal(r.clauses[0].riskLabel, 'MODERATE — Worth Checking');
  assert.equal(r.categorizedQuestions.Financial.length, 1);
});

test('non-OK Anthropic HTTP status falls back safely to basic checks', async () => {
  const restore = stub(reply('{"error":"overloaded"}', false));
  const r = await analyze(LEASE, 'key');
  restore();
  assert.equal(r.mode, 'basic');
  assert.match(r.note, /AI was unavailable/);
});

test('incomplete AI reply missing a clause falls back safely to basic checks', async () => {
  const doc = '1. Rent. Monthly rent is ₱10,000.\n\n2. Garden. Keep the garden tidy.';
  const restore = stub(reply('[{"id":1,"risk":"moderate","plain":"Monthly rent.","question":"Due date?"}]'));
  const r = await analyze(doc, 'key');
  restore();
  assert.equal(r.mode, 'basic');
  assert.match(r.note, /AI was unavailable/);
});
