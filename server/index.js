import express from 'express';
import rateLimit from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.js';

const app = express();
app.use('/api/analyze', rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, message: { error: 'Too many requests. Please try again in a few minutes.' } }));
app.use(express.json({ limit: '100kb' }));
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

app.get('/api/health', (_req, res) => res.json({ ok: true, ai: Boolean(process.env.ANTHROPIC_API_KEY) }));
app.post('/api/analyze', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (text.length < 20 || text.length > 20000) {
    return res.status(400).json({ error: 'Paste between 20 and 20,000 characters of text.' });
  }
  res.json(await analyze(text));
});

app.use((err, _req, res, _next) => res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? 'Invalid request.' : 'Server error.' }));

const port = process.env.PORT || 3000;
app.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`SideNote running on http://localhost:${port}`));
