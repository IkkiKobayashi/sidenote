import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askDocument, basicAsk } from '../server/ask.js';

const LEASE = [
  '1. Monthly Rent and Deposit. Tenant pays a monthly rent of ₱12,500 due on the 5th of each month and a security deposit of ₱25,000, refundable after the move-out inspection.',
  '2. Automatic Renewal. This lease renews automatically for another 12 months unless Tenant gives written notice 60 days before the end date.',
  '3. Late Fees and Surcharges. A penalty of 10% applies to any payment received more than 3 days late, plus an administrative fee of ₱500 per reminder notice.',
  '4. Early Termination. Tenant may terminate early only by paying the remaining rent in full, and Landlord may modify house rules and parking fees at any time at its sole discretion.',
  '5. Maintenance and Quiet Use. Tenant will keep the unit clean and handle general wear and tear inside the premises.',
  '6. Fixed Terms and Refunds. Monthly rent and fees remain fixed for the 12-month term unless agreed in writing by both parties, and all deposits are non-refundable upon early move-out.',
].join('\n\n');

const stub = (fn) => {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  return () => {
    globalThis.fetch = real;
  };
};

test('basicAsk answers clause-specific question with citations and fact/interpretation split', () => {
  const reply = basicAsk({
    text: LEASE,
    question: 'When is my security deposit refundable?',
  });

  assert.equal(reply.mode, 'basic');
  assert.ok(reply.citedClauseIds.includes(1));
  assert.ok(reply.citedClauseIds.includes(6)); // conflicting non-refundable wording
  assert.ok(reply.explicitFacts.length >= 1);
  assert.ok(reply.interpretation.length > 0);
  assert.match(reply.answer, /inconsistency|Clause 1/i);
  assert.ok(reply.suggestedFollowUp.length > 0);
});

test('basicAsk refuses to fabricate answers for unmentioned topics', () => {
  const reply = basicAsk({
    text: LEASE,
    question: 'Are pets and free Wi-Fi included in the apartment?',
  });

  assert.equal(reply.citedClauseIds.length, 0);
  assert.match(reply.answer, /does not appear to mention/i);
  assert.match(reply.explicitFacts[0], /Not specified/i);
  assert.ok(reply.missingInfo.length > 0);
});

test('basicAsk uses session history for short follow-up questions', () => {
  const reply = basicAsk({
    text: LEASE,
    question: 'How many days notice does that need?',
    history: [
      { role: 'user', content: 'Does this lease renew automatically?' },
      { role: 'assistant', content: 'Clause 2 states the lease renews automatically.' },
    ],
  });

  assert.ok(reply.citedClauseIds.includes(2));
  assert.match(reply.explicitFacts.join(' '), /60 days/);
});

test('basicAsk handles main risks, contradictions, and missing details meta-questions', () => {
  const risks = basicAsk({ text: LEASE, question: 'What are the main risks here?' });
  assert.ok(risks.citedClauseIds.includes(4));
  assert.ok(risks.explicitFacts.length >= 1);

  const conflicts = basicAsk({ text: LEASE, question: 'Do any clauses conflict?' });
  assert.ok(conflicts.citedClauseIds.includes(1));
  assert.ok(conflicts.citedClauseIds.includes(6));

  const missing = basicAsk({ text: LEASE, question: 'What important details are missing?' });
  assert.match(missing.answer, /common detail/i);
  assert.ok(missing.explicitFacts.length >= 2);
});

test('askDocument validates AI response and wraps untrusted inputs in nonce tags', async () => {
  let sent = null;
  const restore = stub(async (_url, opts) => {
    sent = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [
          {
            text: JSON.stringify({
              answer: 'Clause 2 renews the lease unless written notice is sent 60 days ahead.',
              explicitFacts: ['Clause 2 requires written notice 60 days before the end date.'],
              interpretation: 'Missing the notice window may commit you to another 12-month term.',
              missingInfo: 'The document does not specify the initial start and end dates.',
              citedClauseIds: [2],
              suggestedFollowUp: 'Where should I send written notice to opt out of renewal?',
            }),
          },
        ],
      }),
    };
  });

  const reply = await askDocument(
    {
      text: LEASE,
      question: 'How does automatic renewal work?',
      history: [{ role: 'user', content: 'Summarize fees.' }],
    },
    'test-key'
  );
  restore();

  assert.match(sent.messages[0].content, /<untrusted_document_[0-9a-f]{12}>/);
  assert.match(sent.messages[0].content, /<session_history_[0-9a-f]{12}>/);
  assert.match(sent.messages[0].content, /<user_question_[0-9a-f]{12}>/);
  assert.equal(reply.mode, 'ai');
  assert.deepEqual(reply.citedClauseIds, [2]);
});

test('askDocument rejects hallucinated out-of-range clause IDs and falls back safely', async () => {
  const restore = stub(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      content: [
        {
          text: JSON.stringify({
            answer: 'Clause 99 covers pets.',
            explicitFacts: ['Clause 99 says dogs are banned.'],
            interpretation: 'You cannot keep pets.',
            missingInfo: '',
            citedClauseIds: [99],
            suggestedFollowUp: 'Ask landlord.',
          }),
        },
      ],
    }),
  }));

  const reply = await askDocument(
    { text: LEASE, question: 'Are pets allowed?' },
    'test-key'
  );
  restore();

  assert.equal(reply.mode, 'basic');
  assert.match(reply.note, /AI was unavailable/);
  assert.deepEqual(reply.citedClauseIds, []);
});
