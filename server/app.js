import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.js';

export function createApp() {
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
