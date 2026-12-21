import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, basicAnalyze, splitClauses } from '../server/analyze.js';

test('splits paragraphs into numbered clauses', () => {
  assert.equal(splitClauses('One is here.\n\nTwo is here.\n\nThree is here.').length, 3);
});
test('flags auto-renewal as high risk and lists a question', () => {
  const r = basicAnalyze('This lease renews automatically unless you give 60 days notice.');
  assert.equal(r.clauses[0].risk, 'high');
  assert.equal(r.questions.length, 1);
});
test('plain clauses stay low risk', () => {
  assert.equal(basicAnalyze('The tenant will keep the garden tidy at all times.').clauses[0].risk, 'low');
});
test('two numbered paragraphs stay two clauses', () => {
  assert.equal(splitClauses('1. Renewal. This lease renews automatically.\n\n2. Garden. Tenant keeps it tidy.').length, 2);
});

const stub = (fn) => { const real = globalThis.fetch; globalThis.fetch = fn; return () => { globalThis.fetch = real; }; };
const reply = (text) => async () => ({ json: async () => ({ content: [{ text }] }) });
const LEASE = 'This lease renews automatically unless you give notice.';

test('a valid AI reply is validated and used', async () => {
  const restore = stub(reply('[{"id":1,"risk":"high","plain":"Plain.","question":"Q?"}]'));
  const r = await analyze(LEASE, 'key'); restore();
  assert.equal(r.mode, 'ai'); assert.equal(r.clauses[0].risk, 'high');
});
test('a bad AI reply falls back to basic checks', async () => {
  const restore = stub(reply('not json'));
  const r = await analyze(LEASE, 'key'); restore();
  assert.equal(r.mode, 'basic'); assert.match(r.note, /AI was unavailable/);
});
test('very long documents skip the AI call', async () => {
  const restore = stub(async () => { throw new Error('should not be called'); });
  const text = Array.from({ length: 50 }, (_, i) => `${i + 1}. Clause number ${i + 1} text here.`).join('\n\n');
  const r = await analyze(text, 'key'); restore();
  assert.match(r.note, /Long document/);
});
test('abbreviations do not split a sentence', () => {
  assert.equal(splitClauses('Fee is Rs. 5,000 payable monthly. Mr. Cruz agrees. Pay on time.').length, 3);
});
