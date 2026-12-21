import zlib from 'node:zlib';

export class ReportError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ReportError';
    this.status = status;
    this.code = code;
  }
}

const NOT_SPECIFIED = 'Not specified in the document';
const QUESTION_CATEGORIES = ['Financial', 'Termination', 'Responsibilities', 'Clarification'];
const RISK_ORDER = ['critical', 'high', 'moderate', 'low'];
const RISK_LABELS = {
  low: 'LOW — Generally Clear',
  moderate: 'MODERATE — Worth Checking',
  high: 'HIGH — Look Closely',
  critical: 'CRITICAL — Important Warning',
};
const RISK_SHORT_LABELS = {
  critical: 'Critical',
  high: 'High',
  moderate: 'Moderate',
  low: 'Low',
};

const EDUCATIONAL_DISCLAIMER = [
  'SideNote is not a legal adviser. This report is generated for educational and reading-support purposes only and does not constitute legal advice or definitive legal conclusions.',
  'A "LOW — Generally Clear" rating only means common warning wording was not flagged in isolation; it does not mean a clause is legally safe, fair, or complete.',
  'Automated checks can miss context-specific issues, local rules, or subtle wording. For binding, high-value, or disputed agreements, consult a qualified lawyer or trusted adviser before signing.',
];

// ---- Sanitization helpers ----
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function cleanText(value, fallback = '', maxLen = 4000) {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHAR_RE, '').trim();
  if (!normalized) return fallback;
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1).trimEnd()}…` : normalized;
}

function cleanInline(value, fallback = '', maxLen = 400) {
  const s = cleanText(value, fallback, maxLen);
  return s.replace(/\s+/g, ' ').trim() || fallback;
}

function normalizeRisk(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'medium') return 'moderate';
  if (RISK_ORDER.includes(raw)) return raw;
  return 'low';
}

function normalizeSourceFilename(raw) {
  if (typeof raw !== 'string') return '';
  const stripped = raw.replace(CONTROL_CHAR_RE, '').trim();
  if (!stripped) return '';
  const base = stripped.split(/[\\/]/).pop() || '';
  return base.slice(0, 120).trim();
}

function parseGeneratedAt(raw) {
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function formatDateIso(date) {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTimestamp(date) {
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function buildReportFilename(documentType, sourceFilename, format, date = new Date()) {
  const ext = format === 'pdf' ? 'pdf' : 'txt';
  const safeSource = normalizeSourceFilename(sourceFilename);
  const rawBase = safeSource ? safeSource.replace(/\.[^.]+$/, '') : String(documentType || 'document');
  const slug = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42)
    .replace(/-+$/g, '');
  const finalSlug = slug || 'document';
  const stamp = formatDateIso(date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date());
  return `sidenote-${finalSlug}-${stamp}.${ext}`;
}

export function validateReportPayload(body) {
  if (!body || typeof body !== 'object') {
    throw new ReportError(400, 'INVALID_PAYLOAD', 'Send a valid analysis payload to generate a report.');
  }

  const format = typeof body.format === 'string' ? body.format.trim().toLowerCase() : '';
  if (format !== 'pdf' && format !== 'txt') {
    throw new ReportError(400, 'INVALID_FORMAT', 'Choose either pdf or txt as the report format.');
  }

  const analysis = body.analysis;
  if (!analysis || typeof analysis !== 'object' || !Array.isArray(analysis.clauses)) {
    throw new ReportError(400, 'INVALID_ANALYSIS', 'Run a document analysis before downloading a report.');
  }

  if (analysis.clauses.length < 1 || analysis.clauses.length > 120) {
    throw new ReportError(
      400,
      'INVALID_ANALYSIS',
      'Analysis must contain between 1 and 120 clauses to generate a report.'
    );
  }

  const clauses = [];
  for (let i = 0; i < analysis.clauses.length; i += 1) {
    const c = analysis.clauses[i];
    if (!c || typeof c !== 'object') continue;
    const text = cleanText(c.text, '', 20000);
    if (!text) continue;
    const id = Number.isFinite(Number(c.id)) && Number(c.id) > 0 ? Math.floor(Number(c.id)) : i + 1;
    const risk = normalizeRisk(c.risk);
    const rawCat = cleanInline(c.questionCategory, 'Clarification', 40);
    const questionCategory = QUESTION_CATEGORIES.includes(rawCat) ? rawCat : 'Clarification';
    const flags = Array.isArray(c.flags)
      ? c.flags
          .filter((f) => typeof f === 'string' && f.trim())
          .slice(0, 8)
          .map((f) => cleanInline(f, '', 60))
          .filter(Boolean)
      : [];

    clauses.push({
      id,
      title: cleanInline(c.title, `Clause ${id}`, 120),
      text,
      risk,
      riskLabel: RISK_LABELS[risk],
      plain: cleanText(c.plain, 'Plain-language summary was not provided for this clause.', 2000),
      reason: cleanText(c.reason, NOT_SPECIFIED, 1000),
      implications: cleanText(c.implications, NOT_SPECIFIED, 1200),
      question: cleanText(c.question, '', 600),
      questionCategory,
      flags,
    });
  }

  if (clauses.length === 0) {
    throw new ReportError(400, 'INVALID_ANALYSIS', 'No valid clauses were found in the analysis payload.');
  }

  // Recompute distribution from normalized clauses so summary counts always match.
  const computedDist = { critical: 0, high: 0, moderate: 0, low: 0 };
  for (const c of clauses) computedDist[c.risk] += 1;

  const rawOverview = analysis.overview && typeof analysis.overview === 'object' ? analysis.overview : {};
  const documentType = cleanInline(rawOverview.documentType, 'General Agreement / Formal Document', 100);
  const overview = {
    documentType,
    clausesAnalyzed: clauses.length,
    riskDistribution: computedDist,
    financialObligations: cleanText(rawOverview.financialObligations, NOT_SPECIFIED, 1200),
    deadlinesAndRestrictions: cleanText(rawOverview.deadlinesAndRestrictions, NOT_SPECIFIED, 1200),
    renewalAndTermination: cleanText(rawOverview.renewalAndTermination, NOT_SPECIFIED, 1200),
    overallFindings: cleanText(
      rawOverview.overallFindings,
      'Review each clause and clarification question carefully before signing.',
      1200
    ),
  };

  const hiddenConditions = [];
  if (Array.isArray(analysis.hiddenConditions)) {
    for (const item of analysis.hiddenConditions.slice(0, 50)) {
      if (!item || typeof item !== 'object') continue;
      const clauseText = cleanText(item.clauseText, '', 4000);
      if (!clauseText) continue;
      const risk = normalizeRisk(item.risk);
      const clauseId = Number.isFinite(Number(item.clauseId)) ? Math.floor(Number(item.clauseId)) : 1;
      hiddenConditions.push({
        clauseId,
        category: cleanInline(item.category, 'Important Condition', 100),
        risk,
        riskLabel: RISK_LABELS[risk],
        clauseText,
        whyItMatters: cleanText(item.whyItMatters, NOT_SPECIFIED, 1000),
        whatToAsk: cleanText(item.whatToAsk, '', 600),
      });
    }
  }

  const contradictions = [];
  if (Array.isArray(analysis.contradictions)) {
    for (const item of analysis.contradictions.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const topic = cleanInline(item.topic, '', 140);
      const explanation = cleanText(item.explanation, '', 1000);
      if (!topic || !explanation) continue;
      const clauseIds = Array.isArray(item.clauseIds)
        ? [...new Set(item.clauseIds.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))]
        : [];
      contradictions.push({
        clauseIds,
        topic,
        explanation,
        question: cleanText(item.question, '', 600),
      });
    }
  }

  const missingInformation = [];
  if (Array.isArray(analysis.missingInformation)) {
    for (const item of analysis.missingInformation.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const topic = cleanInline(item.topic, '', 140);
      const whyItMatters = cleanText(item.whyItMatters, '', 1000);
      if (!topic || !whyItMatters) continue;
      missingInformation.push({
        topic,
        whyItMatters,
        question: cleanText(item.question, '', 600),
      });
    }
  }

  const categorizedQuestions = {
    Financial: [],
    Termination: [],
    Responsibilities: [],
    Clarification: [],
  };

  if (analysis.categorizedQuestions && typeof analysis.categorizedQuestions === 'object') {
    for (const cat of QUESTION_CATEGORIES) {
      const list = analysis.categorizedQuestions[cat];
      if (!Array.isArray(list)) continue;
      for (const qItem of list.slice(0, 40)) {
        if (!qItem || typeof qItem !== 'object') continue;
        const qText = cleanText(qItem.question, '', 600);
        if (!qText) continue;
        const risk = normalizeRisk(qItem.risk);
        const clauseId = Number.isFinite(Number(qItem.clauseId)) ? Math.floor(Number(qItem.clauseId)) : null;
        categorizedQuestions[cat].push({
          clauseId,
          risk,
          riskLabel: RISK_LABELS[risk],
          category: cat,
          question: qText,
        });
      }
    }
  } else if (Array.isArray(analysis.questions)) {
    for (const q of analysis.questions.slice(0, 40)) {
      const qText = cleanText(q, '', 600);
      if (!qText) continue;
      categorizedQuestions.Clarification.push({
        clauseId: null,
        risk: 'moderate',
        riskLabel: RISK_LABELS.moderate,
        category: 'Clarification',
        question: qText,
      });
    }
  }

  const chatTurns = [];
  if (Array.isArray(body.chatTurns)) {
    for (const turn of body.chatTurns.slice(0, 12)) {
      if (!turn || typeof turn !== 'object' || !turn.reply || typeof turn.reply !== 'object') continue;
      const question = cleanText(turn.question, '', 600);
      const answer = cleanText(turn.reply.answer, '', 2000);
      if (!question || !answer) continue;
      const explicitFacts = Array.isArray(turn.reply.explicitFacts)
        ? turn.reply.explicitFacts
            .filter((f) => typeof f === 'string' && f.trim())
            .slice(0, 8)
            .map((f) => cleanText(f, '', 600))
            .filter(Boolean)
        : [];
      const citedClauseIds = Array.isArray(turn.reply.citedClauseIds)
        ? [...new Set(turn.reply.citedClauseIds.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))]
        : [];
      chatTurns.push({
        question,
        reply: {
          mode: turn.reply.mode === 'ai' ? 'ai' : 'basic',
          answer,
          explicitFacts,
          interpretation: cleanText(turn.reply.interpretation, '', 1000),
          missingInfo: cleanText(turn.reply.missingInfo, '', 800),
          citedClauseIds,
          suggestedFollowUp: cleanText(turn.reply.suggestedFollowUp, '', 600),
        },
      });
    }
  }

  const rawMeta = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
  const sourceFilename = normalizeSourceFilename(rawMeta.filename);
  const generatedAt = parseGeneratedAt(rawMeta.generatedAt);

  return {
    format,
    mode: analysis.mode === 'ai' ? 'ai' : 'basic',
    note: cleanInline(analysis.note, '', 300),
    overview,
    hiddenConditions,
    contradictions,
    missingInformation,
    clauses,
    categorizedQuestions,
    chatTurns,
    metadata: {
      filename: sourceFilename,
      generatedAt,
    },
  };
}

// ---- Plain-text formatter ----
const TXT_WIDTH = 88;
const HEAVY_RULE = '='.repeat(TXT_WIDTH);
const THIN_RULE = '-'.repeat(TXT_WIDTH);

function wrapPlainText(text, width = TXT_WIDTH, indent = '') {
  const usable = Math.max(20, width - indent.length);
  const out = [];
  const paragraphs = String(text || '').split(/\n/);

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let line = '';
    for (const word of words) {
      if (!line) {
        if (word.length <= usable) {
          line = word;
        } else {
          let rest = word;
          while (rest.length > usable) {
            out.push(indent + rest.slice(0, usable));
            rest = rest.slice(usable);
          }
          line = rest;
        }
      } else if (line.length + 1 + word.length <= usable) {
        line += ` ${word}`;
      } else {
        out.push(indent + line);
        if (word.length <= usable) {
          line = word;
        } else {
          let rest = word;
          while (rest.length > usable) {
            out.push(indent + rest.slice(0, usable));
            rest = rest.slice(usable);
          }
          line = rest;
        }
      }
    }
    if (line) out.push(indent + line);
  }
  return out;
}

function pushLabeledTxt(lines, label, value, indent = '  ') {
  lines.push(`${label}:`);
  lines.push(...wrapPlainText(value, TXT_WIDTH, indent));
}

export function generateTxtReport(payload) {
  const { mode, note, overview, hiddenConditions, contradictions, missingInformation, clauses, categorizedQuestions, chatTurns, metadata } =
    payload;
  const dist = overview.riskDistribution;
  const modeText = mode === 'ai' ? 'AI-assisted explanation (Anthropic API)' : 'Rule-based check mode';

  const lines = [
    HEAVY_RULE,
    'SIDENOTE — DOCUMENT UNDERSTANDING REPORT',
    'Understand Before You Sign.',
    HEAVY_RULE,
    `Generated:        ${formatTimestamp(metadata.generatedAt)}`,
  ];

  if (metadata.filename) lines.push(`Source file:      ${metadata.filename}`);
  lines.push(`Document type:    ${overview.documentType}`);
  lines.push(`Analysis mode:    ${modeText}`);
  lines.push(`Clauses analyzed: ${overview.clausesAnalyzed}`);
  if (note) lines.push(`Note:             ${note}`);

  // 1. Overview
  lines.push('', HEAVY_RULE, '1. DOCUMENT OVERVIEW', THIN_RULE);
  pushLabeledTxt(lines, 'Financial obligations', overview.financialObligations);
  lines.push('');
  pushLabeledTxt(lines, 'Deadlines & restrictions', overview.deadlinesAndRestrictions);
  lines.push('');
  pushLabeledTxt(lines, 'Renewal & termination', overview.renewalAndTermination);
  lines.push('');
  pushLabeledTxt(lines, 'Overall findings', overview.overallFindings);

  // 2. Risk Summary
  lines.push('', HEAVY_RULE, '2. RISK SUMMARY', THIN_RULE);
  for (const level of RISK_ORDER) {
    lines.push(`  ${RISK_LABELS[level]}: ${dist[level] || 0}`);
  }
  lines.push('');
  lines.push(
    ...wrapPlainText(
      'Note: A "LOW — Generally Clear" label only means common warning wording was not spotted in isolation. It does not mean a clause is legally safe.',
      TXT_WIDTH
    )
  );

  // 3. Important Conditions
  lines.push('', HEAVY_RULE, '3. IMPORTANT CONDITIONS', THIN_RULE);
  if (hiddenConditions.length === 0) {
    lines.push(
      ...wrapPlainText(
        'No common hidden-condition patterns (automatic renewals, extra fees, penalties, exit restrictions, broad liability, vague duties, or unilateral changes) were flagged. Still review every clause carefully.'
      )
    );
  } else {
    hiddenConditions.forEach((item, idx) => {
      if (idx > 0) lines.push('');
      lines.push(`[${idx + 1}] ${item.category} — Clause ${item.clauseId} (${item.riskLabel})`);
      pushLabeledTxt(lines, '  Original wording', item.clauseText, '    ');
      pushLabeledTxt(lines, '  Why it matters', item.whyItMatters, '    ');
      if (item.whatToAsk) pushLabeledTxt(lines, '  What to ask', item.whatToAsk, '    ');
    });
  }

  // 4. Potential Inconsistencies
  lines.push('', HEAVY_RULE, '4. POTENTIAL INCONSISTENCIES', THIN_RULE);
  if (contradictions.length === 0) {
    lines.push(
      ...wrapPlainText(
        'No obvious conflicts between clauses were detected in this text. Still read clauses together to confirm that terms align.'
      )
    );
  } else {
    contradictions.forEach((item, idx) => {
      if (idx > 0) lines.push('');
      const refs = item.clauseIds.length ? ` (Clauses ${item.clauseIds.join(', ')})` : '';
      lines.push(`[${idx + 1}] ${item.topic}${refs}`);
      lines.push(...wrapPlainText(item.explanation, TXT_WIDTH, '  '));
      if (item.question) pushLabeledTxt(lines, '  Suggested clarification', item.question, '    ');
    });
  }

  // 5. Missing Information
  lines.push('', HEAVY_RULE, '5. MISSING INFORMATION', THIN_RULE);
  lines.push(
    ...wrapPlainText(
      'Practical reading prompts for details not spelled out in this document type. These are not claims about legal requirements.'
    )
  );
  lines.push('');
  if (missingInformation.length === 0) {
    lines.push(
      ...wrapPlainText(
        'Common key details for this document type appear to be mentioned. Still verify dates, amounts, and names match what you agreed to.'
      )
    );
  } else {
    missingInformation.forEach((item, idx) => {
      if (idx > 0) lines.push('');
      lines.push(`[${idx + 1}] ${item.topic} (Not specified)`);
      lines.push(...wrapPlainText(item.whyItMatters, TXT_WIDTH, '  '));
      if (item.question) pushLabeledTxt(lines, '  Question to ask', item.question, '    ');
    });
  }

  // 6. Individual Clause Analysis
  lines.push('', HEAVY_RULE, '6. INDIVIDUAL CLAUSE ANALYSIS', THIN_RULE);
  clauses.forEach((c, idx) => {
    if (idx > 0) lines.push('', THIN_RULE);
    lines.push(`CLAUSE #${c.id} — ${c.title}`);
    lines.push(`Risk level: ${c.riskLabel}`);
    if (c.flags.length > 0) lines.push(`Flags: ${c.flags.join(', ')}`);
    pushLabeledTxt(lines, 'Original wording', c.text);
    pushLabeledTxt(lines, 'Plain explanation', c.plain);
    pushLabeledTxt(lines, 'Why this rating', c.reason);
    pushLabeledTxt(lines, 'Potential implications', c.implications);
    if (c.question) pushLabeledTxt(lines, `Suggested question (${c.questionCategory})`, c.question);
  });

  // 7. Questions to Ask
  lines.push('', HEAVY_RULE, '7. QUESTIONS TO ASK BEFORE YOU SIGN', THIN_RULE);
  const totalQ = QUESTION_CATEGORIES.reduce((sum, cat) => sum + (categorizedQuestions[cat]?.length || 0), 0);
  if (totalQ === 0) {
    lines.push(
      ...wrapPlainText(
        'No risk-triggered questions were generated for this document. Still ask the other party about any terms that seem unclear or incomplete.'
      )
    );
  } else {
    for (const cat of QUESTION_CATEGORIES) {
      const list = categorizedQuestions[cat] || [];
      if (list.length === 0) continue;
      lines.push(`${cat.toUpperCase()} (${list.length})`);
      list.forEach((qItem) => {
        const prefix = qItem.clauseId ? `  - [Clause ${qItem.clauseId} · ${RISK_SHORT_LABELS[qItem.risk]}] ` : '  - ';
        lines.push(...wrapPlainText(`${prefix}${qItem.question}`, TXT_WIDTH, '    ').map((l, i) => (i === 0 ? l.trimStart().replace(/^-/, '  -') : l)));
      });
      lines.push('');
    }
    if (lines[lines.length - 1] === '') lines.pop();
  }

  // 8. Optional Session Q&A
  if (chatTurns.length > 0) {
    lines.push('', HEAVY_RULE, '8. ASK SIDENOTE — SESSION Q&A', THIN_RULE);
    chatTurns.forEach((turn, idx) => {
      if (idx > 0) lines.push('', THIN_RULE);
      const qLabel = turn.reply.mode === 'ai' ? 'AI-assisted answer' : 'Document lookup';
      pushLabeledTxt(lines, `Q${idx + 1}`, turn.question);
      pushLabeledTxt(lines, `Answer (${qLabel})`, turn.reply.answer);
      if (turn.reply.explicitFacts.length > 0) {
        lines.push('  Explicitly stated in document:');
        for (const fact of turn.reply.explicitFacts) {
          lines.push(...wrapPlainText(`- ${fact}`, TXT_WIDTH, '    '));
        }
      }
      if (turn.reply.interpretation) {
        pushLabeledTxt(lines, '  Reading interpretation (not legal advice)', turn.reply.interpretation, '    ');
      }
      if (turn.reply.missingInfo) {
        pushLabeledTxt(lines, '  Not specified / worth checking', turn.reply.missingInfo, '    ');
      }
      if (turn.reply.citedClauseIds.length > 0) {
        lines.push(`  Referenced clauses: ${turn.reply.citedClauseIds.map((id) => `Clause ${id}`).join(', ')}`);
      }
      if (turn.reply.suggestedFollowUp) {
        pushLabeledTxt(lines, '  Suggested follow-up question', turn.reply.suggestedFollowUp, '    ');
      }
    });
  }

  // Disclaimer
  lines.push('', HEAVY_RULE, 'EDUCATIONAL DISCLAIMER', THIN_RULE);
  EDUCATIONAL_DISCLAIMER.forEach((para, idx) => {
    if (idx > 0) lines.push('');
    lines.push(...wrapPlainText(para, TXT_WIDTH));
  });
  lines.push(HEAVY_RULE, '');

  return lines.join('\n');
}

// ---- WinAnsi encoding & PDF 1.4 generator ----
const CP1252_MAP = new Map([
  [0x20ac, 0x80], // €
  [0x201a, 0x82], // ‚
  [0x0192, 0x83], // ƒ
  [0x201e, 0x84], // „
  [0x2026, 0x85], // …
  [0x2020, 0x86], // †
  [0x2021, 0x87], // ‡
  [0x02c6, 0x88], // ˆ
  [0x2030, 0x89], // ‰
  [0x0160, 0x8a], // Š
  [0x2039, 0x8b], // ‹
  [0x0152, 0x8c], // Œ
  [0x017d, 0x8e], // Ž
  [0x2018, 0x91], // ‘
  [0x2019, 0x92], // ’
  [0x201c, 0x93], // “
  [0x201d, 0x94], // ”
  [0x2022, 0x95], // •
  [0x2013, 0x96], // –
  [0x2014, 0x97], // —
  [0x02dc, 0x98], // ˜
  [0x2122, 0x99], // ™
  [0x0161, 0x9a], // š
  [0x203a, 0x9b], // ›
  [0x0153, 0x9c], // œ
  [0x017e, 0x9e], // ž
  [0x0178, 0x9f], // Ÿ
]);

function normalizeForPdf(text) {
  return String(text || '')
    .replace(/\u20B1\s*/g, 'PHP ')
    .replace(/\u2212/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u00A0/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function pdfEscape(rawText) {
  const text = normalizeForPdf(rawText);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      i += 1; // skip surrogate pair low half
      out += '?';
      continue;
    }
    let byte;
    if (code >= 0x20 && code <= 0x7e) {
      byte = code;
    } else if (code >= 0xa0 && code <= 0xff) {
      byte = code;
    } else if (CP1252_MAP.has(code)) {
      byte = CP1252_MAP.get(code);
    } else {
      byte = 0x3f; // '?'
    }

    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x28) out += '\\(';
    else if (byte === 0x29) out += '\\)';
    else if (byte >= 0x80) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return out;
}

function estimateCharWidth(ch, fontKey) {
  const isBold = fontKey === 'F2' || fontKey === 'F3';
  const isSerif = fontKey === 'F3';
  if (ch === ' ') return 0.28;
  if ('iljtI.,:;!|\'"`'.includes(ch)) return isBold ? 0.28 : 0.25;
  if ('fr-()[]/\\'.includes(ch)) return 0.34;
  if ('mwMW@%&'.includes(ch)) return isBold ? 0.86 : 0.8;
  if (ch >= 'A' && ch <= 'Z') return isBold ? (isSerif ? 0.72 : 0.7) : 0.65;
  if (ch >= '0' && ch <= '9') return 0.56;
  if ('—–…'.includes(ch)) return 0.82;
  return isBold ? 0.56 : 0.52;
}

function estimateTextWidth(rawText, fontSize, fontKey = 'F1') {
  const text = normalizeForPdf(rawText);
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    units += estimateCharWidth(text[i], fontKey);
  }
  return units * fontSize * 1.04;
}

function wrapPdfText(rawText, maxWidth, fontSize, fontKey = 'F1') {
  const normalized = normalizeForPdf(rawText);
  const lines = [];
  const paragraphs = normalized.split(/\n/);

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    const pushLongWord = (word) => {
      let chunk = '';
      for (let i = 0; i < word.length; i += 1) {
        const next = chunk + word[i];
        if (chunk && estimateTextWidth(next, fontSize, fontKey) > maxWidth) {
          lines.push(chunk);
          chunk = word[i];
        } else {
          chunk = next;
        }
      }
      current = chunk;
    };

    for (const word of words) {
      if (!current) {
        if (estimateTextWidth(word, fontSize, fontKey) <= maxWidth) {
          current = word;
        } else {
          pushLongWord(word);
        }
      } else {
        const candidate = `${current} ${word}`;
        if (estimateTextWidth(candidate, fontSize, fontKey) <= maxWidth) {
          current = candidate;
        } else {
          lines.push(current);
          if (estimateTextWidth(word, fontSize, fontKey) <= maxWidth) {
            current = word;
          } else {
            pushLongWord(word);
          }
        }
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [''];
}

function hexRgb(hex) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

// SideNote Light Paper print palette
const PALETTE = {
  masthead: '#1B1E19',
  mastheadAccent: '#E5D174',
  mastheadInk: '#F3EFE4',
  mastheadMuted: '#CFC9B8',
  ink: '#1D201A',
  inkSoft: '#363B31',
  muted: '#5D6054',
  line: '#DDD6C5',
  paper: '#F6F2E8',
  note: '#F8EFC2',
  noteBorder: '#D9C97A',
  white: '#FFFFFF',
  risk: {
    low: { fg: '#1D643D', bg: '#E5F2EA', line: '#B4D8C2' },
    moderate: { fg: '#755B0B', bg: '#FBF2D1', line: '#E2CB80' },
    high: { fg: '#944411', bg: '#FCECD9', line: '#E7BE93' },
    critical: { fg: '#91241C', bg: '#FAE4E1', line: '#E4B1AA' },
  },
};

export function generatePdfReport(payload) {
  const { mode, note, overview, hiddenConditions, contradictions, missingInformation, clauses, categorizedQuestions, chatTurns, metadata } =
    payload;
  const dist = overview.riskDistribution;
  const modeText = mode === 'ai' ? 'AI-assisted explanation (Anthropic API)' : 'Rule-based check mode';

  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN_X = 50;
  const TOP_Y = 740;
  const BOTTOM_Y = 56;
  const CONTENT_W = PAGE_W - MARGIN_X * 2; // 512 pt

  const pages = [];
  let ops = [];
  let y = TOP_Y;

  const newPage = () => {
    if (ops.length > 0) pages.push(ops);
    ops = [];
    y = TOP_Y;
  };

  const ensureSpace = (neededHeight) => {
    if (y - neededHeight < BOTTOM_Y) newPage();
  };

  const fillRect = (x, rectY, w, h, colorHex) => {
    ops.push(`${hexRgb(colorHex)} rg ${x.toFixed(2)} ${rectY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };

  const strokeRect = (x, rectY, w, h, colorHex, lineWidth = 0.75) => {
    ops.push(
      `${lineWidth.toFixed(2)} w ${hexRgb(colorHex)} RG ${x.toFixed(2)} ${rectY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`
    );
  };

  const drawLine = (x1, y1, x2, y2, colorHex, lineWidth = 0.6) => {
    ops.push(
      `${lineWidth.toFixed(2)} w ${hexRgb(colorHex)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`
    );
  };

  const drawText = (text, x, baselineY, fontKey = 'F1', size = 10, colorHex = PALETTE.ink) => {
    ops.push(
      `BT /${fontKey} ${size.toFixed(1)} Tf ${hexRgb(colorHex)} rg 1 0 0 1 ${x.toFixed(2)} ${baselineY.toFixed(2)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawWrapped = (text, opts = {}) => {
    const {
      x = MARGIN_X,
      maxWidth = CONTENT_W,
      font = 'F1',
      size = 9.5,
      lineHeight = 13.5,
      color = PALETTE.ink,
      spaceAfter = 0,
    } = opts;
    const lines = wrapPdfText(text, maxWidth, size, font);
    for (const line of lines) {
      if (y - lineHeight < BOTTOM_Y) newPage();
      if (line) drawText(line, x, y - size, font, size, color);
      y -= lineHeight;
    }
    y -= spaceAfter;
  };

  const drawBadge = (label, x, baselineY, riskKey) => {
    const colors = PALETTE.risk[riskKey] || PALETTE.risk.low;
    const size = 7.5;
    const padX = 7;
    const h = 15;
    const w = Math.min(200, estimateTextWidth(label, size, 'F2') + padX * 2);
    fillRect(x, baselineY - 3.5, w, h, colors.bg);
    strokeRect(x, baselineY - 3.5, w, h, colors.line, 0.7);
    drawText(label, x + padX, baselineY + 1.2, 'F2', size, colors.fg);
    return w;
  };

  const drawSectionHeading = (title, subtitle = '') => {
    ensureSpace(subtitle ? 74 : 56);
    y -= 10;
    drawText(title, MARGIN_X, y - 14, 'F3', 14.5, PALETTE.ink);
    y -= 20;
    drawLine(MARGIN_X, y, MARGIN_X + CONTENT_W, y, PALETTE.line, 0.9);
    y -= 8;
    if (subtitle) {
      drawWrapped(subtitle, { font: 'F4', size: 8.6, lineHeight: 11.8, color: PALETTE.muted, spaceAfter: 6 });
    }
  };

  const drawCalloutBox = (label, text, opts = {}) => {
    const {
      bg = PALETTE.paper,
      border = PALETTE.line,
      accentBar = '',
      labelColor = PALETTE.muted,
      textColor = PALETTE.ink,
      font = 'F1',
      size = 9.2,
      lineHeight = 13,
      pad = 10,
      spaceAfter = 8,
    } = opts;
    const innerW = CONTENT_W - pad * 2 - (accentBar ? 6 : 0);
    const wrapped = wrapPdfText(text, innerW, size, font);
    const boxH = pad * 2 + (label ? 12 : 0) + wrapped.length * lineHeight;

    // If a callout fits on a fresh page, keep it together; otherwise stream normally.
    if (boxH <= TOP_Y - BOTTOM_Y - 24) {
      ensureSpace(boxH + 4);
      const bottom = y - boxH;
      fillRect(MARGIN_X, bottom, CONTENT_W, boxH, bg);
      strokeRect(MARGIN_X, bottom, CONTENT_W, boxH, border, 0.7);
      if (accentBar) fillRect(MARGIN_X, bottom, 3.5, boxH, accentBar);
      let cursorY = y - pad;
      const textX = MARGIN_X + pad + (accentBar ? 6 : 0);
      if (label) {
        drawText(label.toUpperCase(), textX, cursorY - 7.5, 'F2', 7.5, labelColor);
        cursorY -= 12;
      }
      for (const line of wrapped) {
        if (line) drawText(line, textX, cursorY - size, font, size, textColor);
        cursorY -= lineHeight;
      }
      y = bottom - spaceAfter;
    } else {
      if (label) {
        ensureSpace(28);
        drawText(label.toUpperCase(), MARGIN_X, y - 8, 'F2', 7.5, labelColor);
        y -= 13;
      }
      drawWrapped(text, { font, size, lineHeight, color: textColor, spaceAfter });
    }
  };

  // ---- Page 1 Masthead ----
  const mastheadH = note ? 122 : 106;
  const mastTop = PAGE_H - 36;
  const mastBottom = mastTop - mastheadH;
  fillRect(MARGIN_X, mastBottom, CONTENT_W, mastheadH, PALETTE.masthead);
  fillRect(MARGIN_X, mastBottom, CONTENT_W, 4, PALETTE.mastheadAccent);

  drawText('SideNote', MARGIN_X + 18, mastTop - 32, 'F3', 24, PALETTE.mastheadInk);
  drawText('Understand Before You Sign — Document Analysis Report', MARGIN_X + 18, mastTop - 50, 'F1', 10, PALETTE.mastheadAccent);

  drawText(`Document type: ${overview.documentType}`, MARGIN_X + 18, mastTop - 70, 'F2', 9.2, PALETTE.mastheadInk);
  const metaParts = [
    `Generated ${formatTimestamp(metadata.generatedAt)}`,
    `${overview.clausesAnalyzed} ${overview.clausesAnalyzed === 1 ? 'clause' : 'clauses'}`,
    mode === 'ai' ? 'AI-assisted mode' : 'Rule-based check mode',
  ];
  if (metadata.filename) metaParts.unshift(metadata.filename);
  const metaLine = metaParts.join(' · ');
  const metaLines = wrapPdfText(metaLine, CONTENT_W - 36, 8.2, 'F1');
  drawText(metaLines[0] || '', MARGIN_X + 18, mastTop - 86, 'F1', 8.2, PALETTE.mastheadMuted);
  if (note) {
    const noteLines = wrapPdfText(`Note: ${note}`, CONTENT_W - 36, 8.0, 'F4');
    drawText(noteLines[0] || '', MARGIN_X + 18, mastTop - 102, 'F4', 8.0, PALETTE.mastheadAccent);
  }
  y = mastBottom - 18;

  // ---- 1. Document Overview ----
  drawSectionHeading('1. Document overview', 'High-level summary built strictly from the clauses present in the analyzed text.');
  const overviewRows = [
    ['Financial obligations', overview.financialObligations],
    ['Deadlines & restrictions', overview.deadlinesAndRestrictions],
    ['Renewal & termination', overview.renewalAndTermination],
  ];
  for (const [label, value] of overviewRows) {
    const isEmpty = value === NOT_SPECIFIED;
    drawCalloutBox(label, value, {
      bg: PALETTE.white,
      border: PALETTE.line,
      labelColor: PALETTE.muted,
      textColor: isEmpty ? PALETTE.muted : PALETTE.ink,
      font: isEmpty ? 'F4' : 'F1',
      pad: 8,
      spaceAfter: 6,
    });
  }
  drawCalloutBox('Overall findings', overview.overallFindings, {
    bg: PALETTE.note,
    border: PALETTE.noteBorder,
    accentBar: PALETTE.mastheadAccent,
    labelColor: PALETTE.inkSoft,
    textColor: PALETTE.ink,
    pad: 9,
    spaceAfter: 8,
  });

  // ---- 2. Risk Summary ----
  drawSectionHeading('2. Risk summary');
  ensureSpace(74);
  const gap = 8;
  const tileW = (CONTENT_W - gap * 3) / 4;
  const tileH = 48;
  const tileBottom = y - tileH;
  RISK_ORDER.forEach((level, idx) => {
    const tx = MARGIN_X + idx * (tileW + gap);
    const c = PALETTE.risk[level];
    fillRect(tx, tileBottom, tileW, tileH, c.bg);
    strokeRect(tx, tileBottom, tileW, tileH, c.line, 0.85);
    drawText(String(dist[level] || 0), tx + 10, tileBottom + 24, 'F3', 19, c.fg);
    drawText(RISK_SHORT_LABELS[level].toUpperCase(), tx + 10, tileBottom + 10, 'F2', 7.5, c.fg);
  });
  y = tileBottom - 8;
  drawWrapped(
    'Note: A "LOW — Generally Clear" label only means common warning wording was not spotted in isolation. It does not mean a clause is legally safe.',
    { font: 'F4', size: 8.5, lineHeight: 11.5, color: PALETTE.muted, spaceAfter: 8 }
  );

  // ---- 3. Important Conditions ----
  drawSectionHeading(
    '3. Important conditions',
    'Clauses flagged for renewals, extra fees, penalties, exit restrictions, broad liability, vague duties, or unilateral changes.'
  );
  if (hiddenConditions.length === 0) {
    drawCalloutBox('', 'No common hidden-condition patterns were flagged. Still review every clause carefully.', {
      bg: PALETTE.risk.low.bg,
      border: PALETTE.risk.low.line,
      textColor: PALETTE.risk.low.fg,
      pad: 9,
    });
  } else {
    hiddenConditions.forEach((item) => {
      ensureSpace(96);
      const colors = PALETTE.risk[item.risk] || PALETTE.risk.moderate;
      drawText(`${item.category} · Clause ${item.clauseId}`, MARGIN_X, y - 10, 'F2', 9.8, PALETTE.ink);
      const badgeW = Math.min(200, estimateTextWidth(item.riskLabel, 7.5, 'F2') + 14);
      drawBadge(item.riskLabel, MARGIN_X + CONTENT_W - badgeW, y - 10, item.risk);
      y -= 18;
      drawCalloutBox('Original wording', item.clauseText, {
        bg: PALETTE.paper,
        border: PALETTE.line,
        accentBar: colors.fg,
        size: 8.8,
        lineHeight: 12.2,
        pad: 7,
        spaceAfter: 5,
      });
      drawWrapped(`Why it matters: ${item.whyItMatters}`, { size: 9, lineHeight: 12.6, color: PALETTE.inkSoft, spaceAfter: 3 });
      if (item.whatToAsk) {
        drawWrapped(`What to ask: ${item.whatToAsk}`, { font: 'F2', size: 8.9, lineHeight: 12.6, color: PALETTE.ink, spaceAfter: 9 });
      } else {
        y -= 6;
      }
      drawLine(MARGIN_X, y + 3, MARGIN_X + CONTENT_W, y + 3, PALETTE.line, 0.5);
      y -= 4;
    });
  }

  // ---- 4. Potential Inconsistencies ----
  drawSectionHeading(
    '4. Potential inconsistencies',
    'Clauses that appear to pull in different directions. Points worth clarifying rather than definitive legal contradictions.'
  );
  if (contradictions.length === 0) {
    drawCalloutBox('', 'No obvious conflicts between clauses were detected in this text. Still read clauses together to confirm that terms align.', {
      bg: PALETTE.risk.low.bg,
      border: PALETTE.risk.low.line,
      textColor: PALETTE.risk.low.fg,
      pad: 9,
    });
  } else {
    contradictions.forEach((item) => {
      ensureSpace(74);
      const refStr = item.clauseIds.length ? ` (Clauses ${item.clauseIds.join(', ')})` : '';
      drawWrapped(`${item.topic}${refStr}`, { font: 'F2', size: 9.6, lineHeight: 13, color: PALETTE.risk.high.fg, spaceAfter: 2 });
      drawWrapped(item.explanation, { size: 9.1, lineHeight: 12.6, color: PALETTE.inkSoft, spaceAfter: 3 });
      if (item.question) {
        drawWrapped(`Suggested clarification: ${item.question}`, { font: 'F2', size: 8.9, lineHeight: 12.4, color: PALETTE.ink, spaceAfter: 8 });
      }
      drawLine(MARGIN_X, y + 3, MARGIN_X + CONTENT_W, y + 3, PALETTE.line, 0.5);
      y -= 4;
    });
  }

  // ---- 5. Missing Information ----
  drawSectionHeading(
    '5. Missing information',
    'Common details not spelled out for this document type. Practical reading prompts, not claims about legal requirements.'
  );
  if (missingInformation.length === 0) {
    drawCalloutBox('', 'Common key details for this document type appear to be mentioned. Still verify dates, amounts, and names match what you agreed to.', {
      bg: PALETTE.risk.low.bg,
      border: PALETTE.risk.low.line,
      textColor: PALETTE.risk.low.fg,
      pad: 9,
    });
  } else {
    missingInformation.forEach((item) => {
      ensureSpace(64);
      drawWrapped(`${item.topic}  [Not specified]`, { font: 'F2', size: 9.5, lineHeight: 12.8, color: PALETTE.ink, spaceAfter: 2 });
      drawWrapped(item.whyItMatters, { size: 9, lineHeight: 12.5, color: PALETTE.inkSoft, spaceAfter: 2 });
      if (item.question) {
        drawWrapped(`Question to ask: ${item.question}`, { font: 'F4', size: 8.9, lineHeight: 12.4, color: PALETTE.ink, spaceAfter: 7 });
      }
      drawLine(MARGIN_X, y + 2, MARGIN_X + CONTENT_W, y + 2, PALETTE.line, 0.5);
      y -= 4;
    });
  }

  // ---- 6. Individual Clause Analysis ----
  drawSectionHeading('6. Individual clause analysis', 'Original wording, plain-language explanation, rating rationale, and implications for every clause.');
  clauses.forEach((c) => {
    ensureSpace(112);
    const colors = PALETTE.risk[c.risk] || PALETTE.risk.low;
    drawText(`#${c.id}  ${c.title}`, MARGIN_X, y - 11, 'F2', 10.2, PALETTE.ink);
    const badgeW = Math.min(210, estimateTextWidth(c.riskLabel, 7.5, 'F2') + 14);
    drawBadge(c.riskLabel, MARGIN_X + CONTENT_W - badgeW, y - 11, c.risk);
    y -= 20;

    if (c.flags.length > 0) {
      drawWrapped(`Flags: ${c.flags.join(', ')}`, { font: 'F4', size: 8.3, lineHeight: 11.2, color: PALETTE.muted, spaceAfter: 4 });
    }

    drawCalloutBox('Original wording', c.text, {
      bg: PALETTE.paper,
      border: PALETTE.line,
      accentBar: colors.fg,
      size: 8.8,
      lineHeight: 12.3,
      pad: 7,
      spaceAfter: 5,
    });
    drawWrapped(`Plain explanation: ${c.plain}`, { size: 9.2, lineHeight: 12.8, color: PALETTE.ink, spaceAfter: 3 });
    drawWrapped(`Why this rating: ${c.reason}`, { size: 9, lineHeight: 12.6, color: PALETTE.inkSoft, spaceAfter: 3 });
    drawWrapped(`Potential implications: ${c.implications}`, { size: 9, lineHeight: 12.6, color: PALETTE.inkSoft, spaceAfter: 3 });
    if (c.question) {
      drawWrapped(`Suggested question (${c.questionCategory}): ${c.question}`, {
        font: 'F2',
        size: 8.9,
        lineHeight: 12.5,
        color: PALETTE.ink,
        spaceAfter: 6,
      });
    }
    y -= 4;
    drawLine(MARGIN_X, y + 2, MARGIN_X + CONTENT_W, y + 2, PALETTE.line, 0.7);
    y -= 6;
  });

  // ---- 7. Questions to Ask ----
  drawSectionHeading('7. Questions to ask before you sign', 'Grouped by topic so you can clarify details with the other party before agreeing.');
  const totalQ = QUESTION_CATEGORIES.reduce((sum, cat) => sum + (categorizedQuestions[cat]?.length || 0), 0);
  if (totalQ === 0) {
    drawWrapped('No risk-triggered questions were generated for this document. Still ask about any unclear or incomplete terms.', {
      font: 'F4',
      size: 9.1,
      color: PALETTE.muted,
      spaceAfter: 6,
    });
  } else {
    for (const cat of QUESTION_CATEGORIES) {
      const list = categorizedQuestions[cat] || [];
      if (list.length === 0) continue;
      ensureSpace(46);
      drawText(`${cat.toUpperCase()} (${list.length})`, MARGIN_X, y - 9, 'F2', 8.5, PALETTE.muted);
      y -= 14;
      for (const qItem of list) {
        const prefix = qItem.clauseId ? `• [Clause ${qItem.clauseId} · ${RISK_SHORT_LABELS[qItem.risk]}] ` : '• ';
        drawWrapped(`${prefix}${qItem.question}`, { size: 9.1, lineHeight: 12.6, color: PALETTE.ink, spaceAfter: 4 });
      }
      y -= 4;
    }
  }

  // ---- 8. Optional Session Q&A ----
  if (chatTurns.length > 0) {
    drawSectionHeading('8. Ask SideNote — Session Q&A', 'Questions asked during this session, separating explicit document wording from interpretation.');
    chatTurns.forEach((turn, idx) => {
      ensureSpace(88);
      drawWrapped(`Q${idx + 1}: ${turn.question}`, { font: 'F2', size: 9.6, lineHeight: 13, color: PALETTE.ink, spaceAfter: 3 });
      const modeTag = turn.reply.mode === 'ai' ? 'AI-assisted answer' : 'Document lookup';
      drawWrapped(`Answer (${modeTag}): ${turn.reply.answer}`, { size: 9.1, lineHeight: 12.7, color: PALETTE.ink, spaceAfter: 4 });

      if (turn.reply.explicitFacts.length > 0) {
        ensureSpace(24);
        drawText('EXPLICITLY STATED IN DOCUMENT', MARGIN_X + 8, y - 7.5, 'F2', 7.3, PALETTE.muted);
        y -= 11;
        for (const fact of turn.reply.explicitFacts) {
          drawWrapped(`• ${fact}`, { x: MARGIN_X + 8, maxWidth: CONTENT_W - 8, size: 8.8, lineHeight: 12.1, color: PALETTE.inkSoft, spaceAfter: 2 });
        }
        y -= 3;
      }
      if (turn.reply.interpretation) {
        drawCalloutBox('Reading interpretation (not legal advice)', turn.reply.interpretation, {
          bg: PALETTE.note,
          border: PALETTE.noteBorder,
          size: 8.8,
          lineHeight: 12.2,
          pad: 7,
          spaceAfter: 4,
        });
      }
      if (turn.reply.missingInfo) {
        drawWrapped(`Not specified / worth checking: ${turn.reply.missingInfo}`, {
          font: 'F4',
          size: 8.8,
          lineHeight: 12.2,
          color: PALETTE.risk.moderate.fg,
          spaceAfter: 3,
        });
      }
      if (turn.reply.citedClauseIds.length > 0) {
        drawWrapped(`Referenced: ${turn.reply.citedClauseIds.map((id) => `Clause ${id}`).join(', ')}`, {
          font: 'F2',
          size: 8.3,
          lineHeight: 11.4,
          color: PALETTE.muted,
          spaceAfter: 3,
        });
      }
      if (turn.reply.suggestedFollowUp) {
        drawWrapped(`Follow-up question: ${turn.reply.suggestedFollowUp}`, {
          font: 'F2',
          size: 8.8,
          lineHeight: 12.2,
          color: PALETTE.ink,
          spaceAfter: 6,
        });
      }
      drawLine(MARGIN_X, y + 2, MARGIN_X + CONTENT_W, y + 2, PALETTE.line, 0.5);
      y -= 5;
    });
  }

  // ---- Educational Disclaimer ----
  y -= 8;
  drawCalloutBox('Educational disclaimer', EDUCATIONAL_DISCLAIMER.join('\n\n'), {
    bg: PALETTE.paper,
    border: PALETTE.line,
    accentBar: PALETTE.masthead,
    labelColor: PALETTE.ink,
    textColor: PALETTE.inkSoft,
    size: 8.6,
    lineHeight: 12.0,
    pad: 10,
    spaceAfter: 0,
  });

  if (ops.length > 0) pages.push(ops);

  // ---- Phase 2: running headers & footers ----
  const totalPages = pages.length;
  const headerLeft = `SideNote Report · ${overview.documentType}`;
  pages.forEach((pageOps, idx) => {
    const pageNum = idx + 1;
    if (pageNum > 1) {
      pageOps.push(
        `BT /F2 7.8 Tf ${hexRgb(PALETTE.muted)} rg 1 0 0 1 ${MARGIN_X.toFixed(2)} ${(PAGE_H - 32).toFixed(2)} Tm (${pdfEscape(headerLeft.slice(0, 90))}) Tj ET`
      );
      pageOps.push(
        `0.50 w ${hexRgb(PALETTE.line)} RG ${MARGIN_X.toFixed(2)} ${(PAGE_H - 38).toFixed(2)} m ${(MARGIN_X + CONTENT_W).toFixed(2)} ${(PAGE_H - 38).toFixed(2)} l S`
      );
    }
    pageOps.push(
      `0.50 w ${hexRgb(PALETTE.line)} RG ${MARGIN_X.toFixed(2)} 42.00 m ${(MARGIN_X + CONTENT_W).toFixed(2)} 42.00 l S`
    );
    pageOps.push(
      `BT /F1 7.6 Tf ${hexRgb(PALETTE.muted)} rg 1 0 0 1 ${MARGIN_X.toFixed(2)} 29.00 Tm (${pdfEscape('Educational reading support — not legal advice')}) Tj ET`
    );
    const pageLabel = `Page ${pageNum} of ${totalPages}`;
    const labelW = estimateTextWidth(pageLabel, 7.6, 'F1');
    pageOps.push(
      `BT /F1 7.6 Tf ${hexRgb(PALETTE.muted)} rg 1 0 0 1 ${(MARGIN_X + CONTENT_W - labelW).toFixed(2)} 29.00 Tm (${pdfEscape(pageLabel)}) Tj ET`
    );
  });

  // ---- Phase 3: assemble PDF 1.4 binary with FlateDecode streams ----
  const objects = [];
  const addObj = (content) => {
    objects.push(Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1'));
    return objects.length;
  };

  // Reserve 1=Catalog, 2=Pages, 3..6=Fonts
  const catalogId = addObj(''); // placeholder
  const pagesId = addObj(''); // placeholder
  const f1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const f3Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>');
  const f4Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');

  const pageIds = [];
  for (const pageOps of pages) {
    const rawStream = Buffer.from(pageOps.join('\n'), 'latin1');
    const compressed = zlib.deflateSync(rawStream);
    const contentBuf = Buffer.concat([
      Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      compressed,
      Buffer.from('\nendstream', 'latin1'),
    ]);
    const contentId = addObj(contentBuf);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R /F3 ${f3Id} 0 R /F4 ${f4Id} 0 R >> >> >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, 'latin1');
  objects[pagesId - 1] = Buffer.from(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    'latin1'
  );

  const chunks = [Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'latin1')];
  const offsets = [0];
  let byteOffset = chunks[0].length;

  objects.forEach((objBuf, idx) => {
    offsets.push(byteOffset);
    const header = Buffer.from(`${idx + 1} 0 obj\n`, 'latin1');
    const footer = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(header, objBuf, footer);
    byteOffset += header.length + objBuf.length + footer.length;
  });

  const xrefOffset = byteOffset;
  let xref = `xref\n0 ${objects.length + 1}\n`;
  xref += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));

  return Buffer.concat(chunks);
}

export function generateReport(body) {
  const payload = validateReportPayload(body);
  const filename = buildReportFilename(
    payload.overview.documentType,
    payload.metadata.filename,
    payload.format,
    payload.metadata.generatedAt
  );

  if (payload.format === 'txt') {
    return {
      buffer: Buffer.from(generateTxtReport(payload), 'utf8'),
      contentType: 'text/plain; charset=utf-8',
      filename,
    };
  }

  return {
    buffer: generatePdfReport(payload),
    contentType: 'application/pdf',
    filename,
  };
}
