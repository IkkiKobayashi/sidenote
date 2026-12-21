import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.js';
import { askDocument } from './ask.js';
import {
  cleanupStaleTempFiles,
  extractDocumentFromBuffer,
  ExtractionError,
  MAX_FILE_BYTES,
} from './extract.js';
import { generateReport, ReportError } from './report.js';

const MAX_MULTIPART_OVERHEAD = 65536; // 64 KB for multipart boundaries & headers

function readRawRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.resume();
        reject(
          new ExtractionError(
            413,
            'FILE_TOO_LARGE',
            'File exceeds the 5 MB limit. Upload a smaller document or paste the text directly.'
          )
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createApp() {
  cleanupStaleTempFiles();

  const app = express();
  const publicDir = fileURLToPath(new URL('../public', import.meta.url));

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.use(
    '/api/analyze',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many requests. Please try again in a few minutes.' },
    })
  );

  app.use(
    '/api/extract',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many upload requests. Please try again in a few minutes.' },
    })
  );

  app.use(
    '/api/ask',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 40,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many questions. Please wait a few minutes and try again.' },
    })
  );

  app.use(
    '/api/report',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many report downloads. Please wait a few minutes and try again.' },
    })
  );

  app.post('/api/extract', async (req, res, next) => {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      return res.status(400).json({ error: 'Upload a file using multipart/form-data.' });
    }

    try {
      const rawBody = await readRawRequestBody(req, MAX_FILE_BYTES + MAX_MULTIPART_OVERHEAD);
      const webReq = new Request('http://localhost/api/extract', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: rawBody,
      });

      const form = await webReq.formData();
      const uploaded = form.get('file');
      if (!uploaded || typeof uploaded.arrayBuffer !== 'function') {
        return res.status(400).json({ error: 'No file was attached to the upload.' });
      }

      const buffer = Buffer.from(await uploaded.arrayBuffer());
      const result = await extractDocumentFromBuffer({
        buffer,
        filename: uploaded.name || 'document',
        mimeType: uploaded.type || '',
      });
      res.json(result);
    } catch (err) {
      if (err instanceof ExtractionError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      if (err?.name === 'TypeError' && /multipart|form/i.test(String(err.message))) {
        return res.status(400).json({ error: 'Invalid file upload request.' });
      }
      next(err);
    }
  });

  app.post('/api/report', express.json({ limit: '512kb' }), (req, res, next) => {
    try {
      const report = generateReport(req.body);
      res.setHeader('Content-Type', report.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(report.buffer);
    } catch (err) {
      if (err instanceof ReportError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      next(err);
    }
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(publicDir));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      ai: Boolean(process.env.ANTHROPIC_API_KEY),
      model: process.env.ANTHROPIC_API_KEY ? process.env.SIDENOTE_MODEL || 'claude-sonnet-4-5' : null,
    });
  });

  app.post('/api/analyze', async (req, res, next) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (text.length < 20 || text.length > 20000) {
        return res.status(400).json({ error: 'Paste between 20 and 20,000 characters of text.' });
      }
      const result = await analyze(text);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ask', async (req, res, next) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (text.length < 20 || text.length > 20000) {
        return res.status(400).json({
          error: 'Analyze a document between 20 and 20,000 characters first.',
        });
      }
      if (question.length < 2 || question.length > 500) {
        return res.status(400).json({
          error: 'Enter a question between 2 and 500 characters.',
        });
      }

      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const history = rawHistory
        .filter(
          (item) =>
            item &&
            (item.role === 'user' || item.role === 'assistant') &&
            typeof item.content === 'string' &&
            item.content.trim()
        )
        .slice(-8)
        .map((item) => ({ role: item.role, content: item.content.trim().slice(0, 800) }));

      const reply = await askDocument({ text, question, history });
      res.json(reply);
    } catch (err) {
      next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    const isClientError = err?.status === 400 || err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large';
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request is too large. Please keep text under 20,000 characters.' });
    }
    res.status(isClientError ? 400 : 500).json({
      error: isClientError ? 'Invalid request.' : 'Server error.',
    });
  });

  return app;
}
