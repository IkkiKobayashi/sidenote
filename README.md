# SideNote

**Understand Before You Sign.**

SideNote is a stateless web application that helps students, renters, job seekers, and everyday readers understand leases, contracts, employment agreements, school forms, and other formal documents before signing. It explains clauses in plain language, flags potentially concerning wording, surfaces missing details and potential inconsistencies, and suggests practical questions to ask.

> **Educational notice:** SideNote is **not** a legal adviser and does not provide legal advice or definitive legal conclusions. A **LOW — Generally Clear** rating does not mean a clause is legally safe.

## Features

- **Document Upload & Text Input:** Paste 20–20,000 characters or drag-and-drop **PDF**, **DOCX**, or **TXT** files (up to 5 MB). Files are validated by extension and magic bytes, staged temporarily, and deleted immediately in a `finally` block.
- **Four-Tier Risk Classification:** Rates each clause as `LOW — Generally Clear`, `MODERATE — Worth Checking`, `HIGH — Look Closely`, or `CRITICAL — Important Warning` with rationale, potential implications, and a suggested question.
- **Document Overview:** Summarizes document type, clause count, risk distribution, financial obligations, deadlines/restrictions, renewal/termination terms, and overall findings—displaying `"Not specified in the document"` instead of inventing missing details.
- **Important Conditions Detector:** Highlights automatic renewals, extra fees, penalties, exit restrictions, broad liability, vague duties, and unilateral change rights.
- **Missing Information Detector:** Flags commonly omitted details by document type as practical reading prompts (never framed as legal requirements).
- **Potential Inconsistencies Detector:** Cross-checks clauses for conflicting refundability, notice periods, exit vs. lock-in wording, fixed vs. unilateral changes, extra fees, dispute forums, due dates, and ownership terms.
- **Categorized Questions:** Groups follow-up questions under **Financial**, **Termination**, **Responsibilities**, and **Clarification** with single-item and copy-all controls.
- **Ask SideNote (Session-Only Q&A):** Document-aware chat that cites real clause IDs, separates explicit document wording from reading interpretation, identifies missing details, and refuses to fabricate absent terms.
- **PDF & TXT Report Exports:** Generates downloadable `.txt` and multi-page `.pdf` reports with zero extra dependencies, including only actual analysis results, optional session Q&A turns, and the educational disclaimer.
- **AI + Rule-Based Reliability:** Uses the Anthropic Messages API when `ANTHROPIC_API_KEY` is configured and automatically validates responses or falls back to deterministic local rules when offline, rate-limited, or unconfigured.
- **Dark & Light Paper Themes:** Dark-first charcoal canvas (`#131512`) with cream ink and yellow/olive accents, plus a Light paper toggle and responsive desktop/mobile layout.

## Tech Stack

- **Backend:** Node.js, Express (`^4.21.2`), ES Modules, stateless (no database or authentication)
- **PDF Extraction:** `unpdf` (`^3.1.0`)
- **DOCX & PDF Export:** Built-in `node:zlib` (no external XML or PDF writer packages)
- **Rate Limiting:** `express-rate-limit` (`^8.7.6`)
- **Frontend:** Vanilla HTML, CSS, and ES Module JavaScript (`textContent` rendering only)
- **Testing:** Built-in `node:test` runner

## Quick Start

```bash
npm install
npm start
```

Open `http://localhost:3000`.

### Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | Bind host |
| `ANTHROPIC_API_KEY` | *(unset)* | Optional Anthropic API key to enable AI-assisted explanations and Q&A |
| `SIDENOTE_MODEL` | `claude-sonnet-4-5` | Optional Anthropic model override |

SideNote runs fully without an API key using its built-in rule-based engine.

### Running Tests

```bash
npm test
```

## API Endpoints

| Method & Path | Purpose | Rate Limit (15 min) |
| --- | --- | --- |
| `GET /api/health` | Service status and whether AI mode is configured | — |
| `POST /api/analyze` | Analyze 20–20,000 characters of document text | 20 requests |
| `POST /api/extract` | Extract text from an uploaded PDF, DOCX, or TXT (max 5 MB) | 30 requests |
| `POST /api/ask` | Ask a question about the current document (session history optional) | 40 requests |
| `POST /api/report` | Download a PDF or TXT report from an analysis payload | 30 requests |

## Security & Privacy

- Strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy` headers.
- `Cache-Control: no-store` on all `/api/*` responses.
- Prompt-injection resistance via randomized XML nonce delimiters, anti-downgrade safeguards, unsafe legal-claim filtering, and clause ID validation.
- Safe DOM rendering via `textContent` (no `innerHTML` or dynamic HTML injection).
- Input size caps, DOCX zip-bomb inflation cap (12 MB), XML entity validation, filename sanitization, and immediate temporary upload cleanup (plus startup and shutdown cleanup).

## License

Private portfolio project.
