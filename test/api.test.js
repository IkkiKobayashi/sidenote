import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { extractText } from 'unpdf';
import { buildDocx, buildPdf } from './fixtures.js';

async function withServer(fn) {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /api/health returns ok and security headers', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(typeof body.ai, 'boolean');
  });
});

test('POST /api/analyze rejects text shorter than 20 characters', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Too short.' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /20 and 20,000/);
  });
});

test('POST /api/analyze rejects text longer than 20,000 characters', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'a'.repeat(20001) }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /20 and 20,000/);
  });
});

test('POST /api/analyze rejects malformed JSON safely', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid json',
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'Invalid request.');
  });
});

test('POST /api/analyze returns complete Milestone 1 payload shape', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: '1. Rent. Tenant pays ₱12,000 monthly rent.\n\n2. Renewal. This lease renews automatically unless written notice is given 60 days ahead.',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'basic');
    assert.ok(body.overview);
    assert.equal(body.overview.clausesAnalyzed, 2);
    assert.ok(Array.isArray(body.hiddenConditions));
    assert.ok(Array.isArray(body.missingInformation));
    assert.ok(Array.isArray(body.contradictions));
    assert.equal(body.clauses.length, 2);
    assert.ok(body.categorizedQuestions);
    assert.ok(Array.isArray(body.questions));
  });
});

// ---- Milestone 3 upload API tests ----
test('POST /api/extract extracts valid TXT upload', async () => {
  await withServer(async (baseUrl) => {
    const fd = new FormData();
    fd.append(
      'file',
      new Blob(['1. Rent. Tenant pays monthly rent of PHP 12,000 due on the 5th.'], { type: 'text/plain' }),
      'lease.txt'
    );
    const res = await fetch(`${baseUrl}/api/extract`, { method: 'POST', body: fd });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.fileType, 'txt');
    assert.equal(body.filename, 'lease.txt');
    assert.match(body.text, /Tenant pays monthly rent/);
  });
});

test('POST /api/extract extracts valid PDF upload', async () => {
  await withServer(async (baseUrl) => {
    const pdfBuf = buildPdf([
      '1. Rent. Tenant pays PHP 12000 monthly rent.',
      '2. Renewal. Renews automatically unless notice is sent.',
    ]);
    const fd = new FormData();
    fd.append('file', new Blob([pdfBuf], { type: 'application/pdf' }), 'sample-lease.pdf');
    const res = await fetch(`${baseUrl}/api/extract`, { method: 'POST', body: fd });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.fileType, 'pdf');
    assert.equal(body.pageCount, 1);
    assert.match(body.text, /Renews automatically/);
  });
});

test('POST /api/extract extracts valid DOCX upload', async () => {
  await withServer(async (baseUrl) => {
    const docxBuf = buildDocx([
      '1. Rent. Tenant pays PHP 15,000 monthly.',
      '2. Late Fee. A penalty of 10% applies to late payments.',
    ]);
    const fd = new FormData();
    fd.append(
      'file',
      new Blob([docxBuf], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'sample-contract.docx'
    );
    const res = await fetch(`${baseUrl}/api/extract`, { method: 'POST', body: fd });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.fileType, 'docx');
    assert.match(body.text, /penalty of 10%/);
  });
});

test('POST /api/extract rejects unsupported extensions and missing files', async () => {
  await withServer(async (baseUrl) => {
    const badFd = new FormData();
    badFd.append('file', new Blob(['fake png bytes'], { type: 'image/png' }), 'photo.png');
    const badRes = await fetch(`${baseUrl}/api/extract`, { method: 'POST', body: badFd });
    assert.equal(badRes.status, 415);

    const emptyFd = new FormData();
    const emptyRes = await fetch(`${baseUrl}/api/extract`, { method: 'POST', body: emptyFd });
    assert.equal(emptyRes.status, 400);
  });
});

// ---- Milestone 4 Ask SideNote API tests ----
test('POST /api/ask answers document questions and validates inputs', async () => {
  await withServer(async (baseUrl) => {
    const sampleDoc =
      '1. Rent. Tenant pays PHP 12,000 monthly rent.\n\n2. Renewal. Lease renews automatically unless written notice is sent 60 days ahead.';

    const okRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: sampleDoc,
        question: 'How many days notice do I need to avoid renewal?',
        history: [{ role: 'user', content: 'Does this lease auto-renew?' }],
      }),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.mode, 'basic');
    assert.ok(Array.isArray(body.explicitFacts));
    assert.ok(body.citedClauseIds.includes(2));
    assert.ok(body.interpretation.length > 0);

    const shortQ = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: sampleDoc, question: '?' }),
    });
    assert.equal(shortQ.status, 400);

    const noDoc = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'short', question: 'What is the rent?' }),
    });
    assert.equal(noDoc.status, 400);
  });
});

// ---- Milestone 5 Report export API tests ----
test('POST /api/report generates downloadable TXT and PDF reports from real analysis', async () => {
  await withServer(async (baseUrl) => {
    const sampleDoc = [
      '1. Rent and Deposit. Tenant pays monthly rent of ₱12,500 and a ₱25,000 refundable deposit.',
      '2. Renewal. Renews automatically unless Tenant sends written notice 60 days ahead.',
      '3. Late Fee. A penalty of 10% applies to late payments plus ₱500 admin fee.',
      '4. Exit. Tenant may terminate early only by paying remaining rent in full, and Landlord may change fees at sole discretion.',
      '5. Fixed Terms. Rent stays fixed unless agreed in writing by both parties, and deposits are non-refundable upon early move-out.',
    ].join('\n\n');

    const analyzeRes = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: sampleDoc }),
    });
    assert.equal(analyzeRes.status, 200);
    const analysis = await analyzeRes.json();

    const txtRes = await fetch(`${baseUrl}/api/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        format: 'txt',
        analysis,
        metadata: { filename: 'my-lease.pdf' },
      }),
    });
    assert.equal(txtRes.status, 200);
    assert.equal(txtRes.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(txtRes.headers.get('content-disposition'), /^attachment; filename="sidenote-my-lease-\d{4}-\d{2}-\d{2}\.txt"$/);
    assert.equal(txtRes.headers.get('cache-control'), 'no-store');
    const txtBody = await txtRes.text();
    assert.match(txtBody, /SIDENOTE — DOCUMENT UNDERSTANDING REPORT/);
    assert.match(txtBody, /₱12,500/);
    assert.match(txtBody, /EDUCATIONAL DISCLAIMER/);

    const pdfRes = await fetch(`${baseUrl}/api/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        format: 'pdf',
        analysis,
        metadata: { filename: 'my-lease.pdf' },
      }),
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.match(pdfRes.headers.get('content-disposition'), /^attachment; filename="sidenote-my-lease-\d{4}-\d{2}-\d{2}\.pdf"$/);
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBytes.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));
    const extracted = await extractText(Uint8Array.from(pdfBytes), { mergePages: true });
    assert.match(extracted.text, /SideNote/);
    assert.match(extracted.text, /PHP 12,500/);
    assert.match(extracted.text, /EDUCATIONAL DISCLAIMER/);

    const badFmt = await fetch(`${baseUrl}/api/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'docx', analysis }),
    });
    assert.equal(badFmt.status, 400);

    const noAnalysis = await fetch(`${baseUrl}/api/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'pdf' }),
    });
    assert.equal(noAnalysis.status, 400);
  });
});
