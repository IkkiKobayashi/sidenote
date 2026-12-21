const MAX_CHARS = 20000;
const MIN_CHARS = 20;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTS = ['.pdf', '.docx', '.txt'];

const SAMPLES = {
  lease: [
    '1. Monthly Rent and Deposit. Tenant pays a monthly rent of ₱12,500 due on the 5th of each month and a security deposit of ₱25,000, refundable after the move-out inspection.',
    '2. Automatic Renewal. This lease renews automatically for another 12 months unless Tenant gives written notice 60 days before the end date.',
    '3. Late Fees and Surcharges. A penalty of 10% applies to any payment received more than 3 days late, plus an administrative fee of ₱500 per reminder notice.',
    '4. Early Termination. Tenant may terminate early only by paying the remaining rent in full, and Landlord may modify house rules and parking fees at any time at its sole discretion.',
    '5. Maintenance and Quiet Use. Tenant will keep the unit clean and handle general wear and tear inside the premises.',
    '6. Fixed Terms and Refunds. Monthly rent and fees remain fixed for the 12-month term unless agreed in writing by both parties, and all deposits are non-refundable upon early move-out.',
  ].join('\n\n'),
  employment: [
    '1. Compensation. Employee receives a monthly salary of ₱28,000, paid in two installments on the 15th and 30th of each month.',
    '2. Duties. Employee shall handle software support tasks and other duties as assigned from time to time as reasonably required.',
    '3. Confidentiality and Ownership. All work created during employment is subject to confidentiality and intellectual property ownership rules.',
    '4. Non-Compete Restriction. Employee agrees to a 12-month non-compete restricting work with any similar business in the region after exit.',
    '5. Liability. Employee agrees to indemnify and hold harmless the Company for all losses, damages, and legal fees regardless of fault.',
  ].join('\n\n'),
  school: [
    '1. Activity Fee. Students joining the off-campus seminar pay a registration fee of ₱450 within 7 days before departure.',
    '2. Schedule and Conduct. Participants shall not leave the assigned group area without written approval from the faculty adviser.',
    '3. Release and Waiver. Parent or guardian irrevocably waives the right to sue and releases the school from any and all claims, even if caused by negligence.',
    '4. Cancellation. No refund is issued after confirmation unless the organizer cancels the event in writing.',
  ].join('\n\n'),
};

const RISK_LEVELS = ['critical', 'high', 'moderate', 'low'];
const RISK_SHORT = {
  low: 'LOW — Generally Clear',
  moderate: 'MODERATE — Worth Checking',
  high: 'HIGH — Look Closely',
  critical: 'CRITICAL — Important Warning',
};
const MODE_LABELS = {
  ai: 'AI-assisted explanation (Anthropic API)',
  basic: 'Rule-based check mode (set ANTHROPIC_API_KEY for AI explanations)',
};
const QUESTION_TABS = ['All', 'Financial', 'Termination', 'Responsibilities', 'Clarification'];

const state = {
  result: null,
  analyzedText: '',
  chatTurns: [],
  uploadedFile: null,
  activeRiskFilter: 'all',
  activeQuestionTab: 'All',
  expandMode: 'auto', // 'auto' | 'all' | 'none'
  progressTimers: [],
};

const $ = (sel) => document.querySelector(sel);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileExt(name) {
  const idx = String(name || '').lastIndexOf('.');
  return idx === -1 ? '' : name.slice(idx).toLowerCase();
}

function validateClientFile(file) {
  const ext = getFileExt(file?.name);
  if (ext === '.doc') {
    return 'Legacy .doc files are not supported yet. Please save the file as .docx, .pdf, or .txt.';
  }
  if (!ALLOWED_UPLOAD_EXTS.includes(ext)) {
    return 'Unsupported file format. Upload a PDF, DOCX, or TXT document.';
  }
  if (file.size === 0) {
    return 'The selected file is empty.';
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return 'File exceeds the 5 MB limit. Upload a smaller document or paste the text directly.';
  }
  return null;
}

function hideFilePreview() {
  state.uploadedFile = null;
  $('#file-preview').hidden = true;
  $('#file-name').textContent = '';
  $('#file-badge').textContent = '';
  $('#file-meta').textContent = '';
  $('#file-warning').textContent = '';
  $('#file-warning').hidden = true;
  $('#file-excerpt').textContent = '';
  $('#file-input').value = '';
}

function renderFilePreview(data) {
  state.uploadedFile = data;
  $('#file-badge').textContent = String(data.fileType || '').toUpperCase();
  $('#file-name').textContent = data.filename || 'document';
  const parts = [formatBytes(data.byteSize || 0)];
  if (Number.isFinite(data.pageCount)) {
    parts.push(`${data.pageCount} ${data.pageCount === 1 ? 'page' : 'pages'}`);
  }
  parts.push(`${(data.charCount || 0).toLocaleString()} characters`);
  $('#file-meta').textContent = parts.join(' · ');

  const warnEl = $('#file-warning');
  if (data.warning) {
    warnEl.textContent = data.warning;
    warnEl.hidden = false;
  } else {
    warnEl.textContent = '';
    warnEl.hidden = true;
  }

  const excerpt = data.text.length > 900 ? `${data.text.slice(0, 900).trimEnd()}…` : data.text;
  $('#file-excerpt').textContent = excerpt;
  $('#file-preview').hidden = false;
}

async function handleFileUpload(file) {
  if (!file) return;
  const msg = $('#msg');
  const progress = $('#upload-progress');
  const chooseBtn = $('#choose-file');
  msg.textContent = '';

  const clientError = validateClientFile(file);
  if (clientError) {
    hideFilePreview();
    msg.textContent = clientError;
    return;
  }

  chooseBtn.disabled = true;
  progress.textContent = `Checking "${file.name}" and extracting text temporarily…`;
  progress.hidden = false;

  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/extract', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not extract text from this file.');

    renderFilePreview(data);
    $('#doc').value = data.text;
    updateCharCount();
    progress.textContent = 'Text extracted and loaded below. Review the preview, then select Analyze document.';
  } catch (err) {
    hideFilePreview();
    progress.hidden = true;
    msg.textContent =
      err.message === 'Failed to fetch' || err instanceof SyntaxError
        ? 'Cannot reach the SideNote server. Start it with npm start.'
        : err.message;
  } finally {
    chooseBtn.disabled = false;
    $('#file-input').value = '';
  }
}

function updateCharCount() {
  const len = $('#doc').value.length;
  const counter = $('#char-count');
  counter.textContent = `${len.toLocaleString()} / ${MAX_CHARS.toLocaleString()} characters`;
  counter.classList.toggle('warn', len > MAX_CHARS * 0.9);
}

function setProgressVisible(visible) {
  const panel = $('#progress-panel');
  panel.hidden = !visible;
  for (const t of state.progressTimers) window.clearTimeout(t);
  state.progressTimers = [];
  ['#step-send', '#step-check', '#step-render'].forEach((id) => {
    const step = $(id);
    step.classList.remove('active', 'done');
  });
}

function startProgress() {
  setProgressVisible(true);
  $('#step-send').classList.add('active');
  state.progressTimers.push(
    window.setTimeout(() => {
      $('#step-send').classList.remove('active');
      $('#step-send').classList.add('done');
      $('#step-check').classList.add('active');
    }, 350)
  );
}

function finishProgress() {
  $('#step-send').classList.remove('active');
  $('#step-send').classList.add('done');
  $('#step-check').classList.remove('active');
  $('#step-check').classList.add('done');
  $('#step-render').classList.add('done');
  state.progressTimers.push(window.setTimeout(() => setProgressVisible(false), 300));
}

async function copyText(text, triggerBtn, defaultLabel) {
  const status = $('#copy-status');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.setAttribute('readonly', '');
      temp.style.position = 'fixed';
      temp.style.left = '-9999px';
      document.body.append(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }
    if (triggerBtn) {
      triggerBtn.textContent = 'Copied';
      window.setTimeout(() => {
        triggerBtn.textContent = defaultLabel;
      }, 1500);
    }
    if (status) {
      status.textContent = 'Copied to clipboard.';
      window.setTimeout(() => {
        if (status.textContent === 'Copied to clipboard.') status.textContent = '';
      }, 2200);
    }
  } catch {
    if (status) status.textContent = 'Could not copy automatically. Select the text manually.';
  }
}

function renderOverview(overview) {
  const host = $('#overview-content');
  host.replaceChildren();

  const metaGrid = el('div', 'overview-meta-grid');
  const metaFields = [
    ['Document type', overview.documentType],
    ['Clauses analyzed', String(overview.clausesAnalyzed)],
  ];
  for (const [label, value] of metaFields) {
    const box = el('div', 'overview-item');
    box.append(el('span', 'overview-label', label), el('p', 'overview-value is-big', value));
    metaGrid.append(box);
  }

  const grid = el('div', 'overview-grid');
  const fields = [
    ['Financial obligations', overview.financialObligations],
    ['Deadlines & restrictions', overview.deadlinesAndRestrictions],
    ['Renewal & termination', overview.renewalAndTermination],
  ];

  for (const [label, value] of fields) {
    const box = el('div', 'overview-item');
    box.append(el('span', 'overview-label', label));
    const isMissing = value === 'Not specified in the document';
    box.append(el('p', `overview-value ${isMissing ? 'is-empty' : ''}`.trim(), value));
    grid.append(box);
  }

  const findings = el('div', 'overview-findings');
  findings.append(el('span', 'sub-heading', 'Overall findings'));
  const findingText = el('p', '', overview.overallFindings);
  findingText.style.margin = '0';
  findings.append(findingText);

  host.append(metaGrid, grid, findings);
}

function renderRiskSummary(overview) {
  const host = $('#risk-content');
  host.replaceChildren();

  const dist = overview.riskDistribution;
  const total = Math.max(1, overview.clausesAnalyzed);

  const tiles = el('div', 'risk-tiles');
  for (const level of RISK_LEVELS) {
    const count = dist[level] || 0;
    const btn = el('button', 'risk-tile');
    btn.type = 'button';
    btn.dataset.risk = level;
    if (state.activeRiskFilter === level) btn.classList.add('active');
    btn.setAttribute('aria-pressed', String(state.activeRiskFilter === level));
    btn.append(el('span', 'risk-count', String(count)), el('span', 'risk-tile-label', RISK_SHORT[level]));
    btn.addEventListener('click', () => {
      state.activeRiskFilter = state.activeRiskFilter === level ? 'all' : level;
      renderRiskSummary(state.result.overview);
      renderClauseSection(state.result.clauses);
      $('#clauses').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    tiles.append(btn);
  }

  const bar = el('div', 'risk-bar');
  bar.setAttribute('role', 'img');
  bar.setAttribute(
    'aria-label',
    `Risk distribution: ${dist.critical} critical, ${dist.high} high, ${dist.moderate} moderate, ${dist.low} low`
  );
  for (const level of RISK_LEVELS) {
    const count = dist[level] || 0;
    if (count > 0) {
      const seg = el('div', `risk-bar-seg ${level}`);
      seg.style.width = `${(count / total) * 100}%`;
      bar.append(seg);
    }
  }

  const caution = el(
    'p',
    'risk-caution',
    'Note: A "LOW — Generally Clear" label only means common warning terms were not spotted in isolation. It does not mean a clause is legally safe.'
  );

  host.append(tiles, bar, caution);
}

function jumpToClause(clauseId) {
  state.activeRiskFilter = 'all';
  renderRiskSummary(state.result.overview);
  renderClauseSection(state.result.clauses);

  const card = document.querySelector(`[data-clause-id="${clauseId}"]`);
  if (!card) return;
  const body = card.querySelector('.clause-body');
  const toggle = card.querySelector('.clause-toggle');
  const chevron = card.querySelector('.clause-chevron');
  if (body && toggle) {
    body.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    if (chevron) chevron.textContent = 'Hide details';
  }
  card.classList.add('highlight');
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (toggle) toggle.focus({ preventScroll: true });
  window.setTimeout(() => card.classList.remove('highlight'), 1800);
}

function renderHiddenConditions(conditions) {
  const host = $('#conditions-content');
  host.replaceChildren();

  if (!conditions || conditions.length === 0) {
    host.append(
      el(
        'div',
        'all-clear',
        'No common hidden-condition patterns (automatic renewals, extra fees, penalties, exit restrictions, broad liability, vague duties, or unilateral changes) were flagged. Still review every clause carefully.'
      )
    );
    return;
  }

  for (const item of conditions) {
    const card = el('article', 'condition-card');
    const top = el('div', 'condition-top');
    top.append(
      el('span', 'condition-cat', `${item.category} · Clause ${item.clauseId}`),
      el('span', `badge ${item.risk}`, item.riskLabel || RISK_SHORT[item.risk])
    );

    const quote = el('blockquote', 'condition-quote', item.clauseText);

    const why = el('p', 'condition-detail');
    why.append(el('strong', '', 'Why it matters: '), document.createTextNode(item.whyItMatters));

    const ask = el('p', 'condition-detail');
    ask.append(el('strong', '', 'What to ask: '), document.createTextNode(item.whatToAsk));

    const actions = el('div', 'condition-actions');
    const jumpBtn = el('button', 'btn btn-quiet btn-sm', `Jump to Clause ${item.clauseId}`);
    jumpBtn.type = 'button';
    jumpBtn.addEventListener('click', () => jumpToClause(item.clauseId));

    const copyBtn = el('button', 'btn btn-secondary btn-sm', 'Copy question');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => copyText(item.whatToAsk, copyBtn, 'Copy question'));

    actions.append(jumpBtn, copyBtn);
    card.append(top, quote, why, ask, actions);
    host.append(card);
  }
}

function renderClauseSection(clauses) {
  const filtersHost = $('#clause-filters');
  const listHost = $('#clauses-content');
  filtersHost.replaceChildren();
  listHost.replaceChildren();

  const filterDefs = [
    ['all', `All (${clauses.length})`],
    ...RISK_LEVELS.map((r) => [r, `${r[0].toUpperCase()}${r.slice(1)} (${clauses.filter((c) => c.risk === r).length})`]),
  ];

  for (const [key, label] of filterDefs) {
    const btn = el('button', 'pill-filter', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(state.activeRiskFilter === key));
    btn.addEventListener('click', () => {
      state.activeRiskFilter = key;
      renderRiskSummary(state.result.overview);
      renderClauseSection(state.result.clauses);
    });
    filtersHost.append(btn);
  }

  const shown =
    state.activeRiskFilter === 'all'
      ? clauses
      : clauses.filter((c) => c.risk === state.activeRiskFilter);

  if (shown.length === 0) {
    listHost.append(el('p', 'muted', 'No clauses match this risk level. Select another filter above.'));
    return;
  }

  shown.forEach((c) => {
    const card = el('article', 'clause-card');
    card.dataset.clauseId = String(c.id);

    const openInitially =
      state.expandMode === 'all'
        ? true
        : state.expandMode === 'none'
        ? false
        : c.risk === 'critical' || c.risk === 'high';
    const bodyId = `clause-body-${c.id}`;

    const toggle = el('button', 'clause-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(openInitially));
    toggle.setAttribute('aria-controls', bodyId);

    const main = el('div', 'clause-toggle-main');
    main.append(
      el('span', 'clause-num', `#${c.id}`),
      el('span', 'clause-title', c.title || `Clause ${c.id}`),
      el('span', `badge ${c.risk}`, c.riskLabel || RISK_SHORT[c.risk])
    );

    const chevron = el('span', 'clause-chevron', openInitially ? 'Hide details' : 'Show details');
    toggle.append(main, chevron);

    const body = el('div', 'clause-body');
    body.id = bodyId;
    body.hidden = !openInitially;

    const orig = el('div', 'clause-original');
    orig.append(el('span', 'sub-heading', 'Original wording'), el('div', '', c.text));

    const exp = el('div', 'clause-explanation');
    exp.append(
      el('span', 'sub-heading', 'Plain explanation'),
      el('div', '', c.plain),
      el('span', 'sub-heading', 'Why this rating'),
      el('div', '', c.reason),
      el('span', 'sub-heading', 'Potential implications'),
      el('div', '', c.implications)
    );

    if (Array.isArray(c.flags) && c.flags.length > 0) {
      const flagRow = el('div', 'flag-row');
      for (const flag of c.flags) flagRow.append(el('span', 'tag', flag));
      exp.append(flagRow);
    }

    if (c.question) {
      const qBox = el('div', 'question-box');
      const qWrap = el('div');
      qWrap.style.flex = '1';
      qWrap.append(el('span', 'sub-heading', `Suggested question (${c.questionCategory})`), el('p', '', c.question));
      const cBtn = el('button', 'btn btn-quiet btn-sm', 'Copy');
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => copyText(c.question, cBtn, 'Copy'));
      qBox.append(qWrap, cBtn);
      exp.append(qBox);
    }

    toggle.addEventListener('click', () => {
      const nextOpen = body.hidden;
      body.hidden = !nextOpen;
      toggle.setAttribute('aria-expanded', String(nextOpen));
      chevron.textContent = nextOpen ? 'Hide details' : 'Show details';
    });

    body.append(orig, exp);
    card.append(toggle, body);
    listHost.append(card);
  });

  $('#toggle-all-clauses').textContent = state.expandMode === 'all' ? 'Collapse all' : 'Expand all';
}

function getAllCategorizedItems(catMap) {
  const all = [];
  for (const cat of ['Financial', 'Termination', 'Responsibilities', 'Clarification']) {
    for (const item of catMap?.[cat] || []) all.push(item);
  }
  return all;
}

function renderMissingInformation(items) {
  const host = $('#missing-content');
  host.replaceChildren();
  const copyAllBtn = $('#copy-missing-questions');
  copyAllBtn.disabled = !items || items.length === 0;

  if (!items || items.length === 0) {
    host.append(
      el(
        'div',
        'all-clear',
        'Common key details for this document type appear to be mentioned. Still verify dates, amounts, and names match what you agreed to.'
      )
    );
    return;
  }

  for (const item of items) {
    const card = el('article', 'missing-card');
    const top = el('div');
    top.append(el('span', 'tag', 'Not specified'), el('h3', '', item.topic), el('p', '', item.whyItMatters));
    top.firstChild.style.marginBottom = '8px';

    const qBlock = el('div', 'missing-question');
    qBlock.append(el('span', 'sub-heading', 'Question to ask'), el('p', '', item.question));

    const actions = el('div', 'condition-actions');
    const copyBtn = el('button', 'btn btn-secondary btn-sm', 'Copy question');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => copyText(item.question, copyBtn, 'Copy question'));
    actions.append(copyBtn);

    card.append(top, qBlock, actions);
    host.append(card);
  }
}

function renderContradictions(items) {
  const host = $('#contradictions-content');
  host.replaceChildren();

  if (!items || items.length === 0) {
    host.append(
      el(
        'div',
        'all-clear',
        'No obvious conflicts between clauses were detected in this text. Still read clauses together to make sure terms align.'
      )
    );
    return;
  }

  for (const item of items) {
    const card = el('article', 'contradiction-card');
    const top = el('div', 'contradiction-top');
    const titleWrap = el('div');
    titleWrap.append(
      el('span', 'condition-cat', item.topic),
    );
    const badge = el('span', 'badge high', 'Check consistency');
    top.append(titleWrap, badge);

    const explain = el('p', 'condition-detail', item.explanation);
    const ask = el('p', 'condition-detail');
    ask.append(el('strong', '', 'Suggested clarification: '), document.createTextNode(item.question));

    const actions = el('div', 'condition-actions');
    for (const cid of item.clauseIds) {
      const jumpBtn = el('button', 'btn btn-quiet btn-sm', `Jump to Clause ${cid}`);
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => jumpToClause(cid));
      actions.append(jumpBtn);
    }

    const copyBtn = el('button', 'btn btn-secondary btn-sm', 'Copy question');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => copyText(item.question, copyBtn, 'Copy question'));
    actions.append(copyBtn);

    card.append(top, explain, ask, actions);
    host.append(card);
  }
}

function renderQuestions(catMap) {
  const tabsHost = $('#question-tabs');
  const contentHost = $('#questions-content');
  tabsHost.replaceChildren();
  contentHost.replaceChildren();

  const allItems = getAllCategorizedItems(catMap);

  for (let idx = 0; idx < QUESTION_TABS.length; idx += 1) {
    const tab = QUESTION_TABS[idx];
    const count = tab === 'All' ? allItems.length : (catMap?.[tab] || []).length;
    const isSelected = state.activeQuestionTab === tab;
    const btn = el('button', 'pill-filter', `${tab} (${count})`);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(isSelected));
    btn.setAttribute('aria-controls', 'questions-content');
    btn.setAttribute('tabindex', isSelected ? '0' : '-1');
    btn.addEventListener('click', () => {
      state.activeQuestionTab = tab;
      renderQuestions(state.result.categorizedQuestions);
    });
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % QUESTION_TABS.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + QUESTION_TABS.length) % QUESTION_TABS.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = QUESTION_TABS.length - 1;
      if (nextIdx === -1) return;
      e.preventDefault();
      state.activeQuestionTab = QUESTION_TABS[nextIdx];
      renderQuestions(state.result.categorizedQuestions);
      const nextBtn = tabsHost.querySelectorAll('[role="tab"]')[nextIdx];
      if (nextBtn) nextBtn.focus();
    });
    tabsHost.append(btn);
  }

  const shown =
    state.activeQuestionTab === 'All' ? allItems : catMap?.[state.activeQuestionTab] || [];

  const copyAllBtn = $('#copy-all-questions');
  copyAllBtn.disabled = allItems.length === 0;

  if (shown.length === 0) {
    contentHost.append(
      el(
        'p',
        'muted',
        allItems.length === 0
          ? 'No risk-triggered questions were generated for this document. Still ask the other party about any terms that seem unclear or incomplete.'
          : 'No questions in this category.'
      )
    );
    return;
  }

  const ul = el('ul', 'question-list');
  for (const item of shown) {
    const li = el('li', 'question-item');
    const wrap = el('div', 'question-text-wrap');
    wrap.append(el('p', 'question-text', item.question));

    const meta = el('div', 'question-meta');
    meta.append(
      el('span', 'tag', item.category),
      el('span', `badge ${item.risk}`, item.risk.toUpperCase()),
      el('span', 'clause-num', `Clause ${item.clauseId}`)
    );
    wrap.append(meta);

    const copyBtn = el('button', 'btn btn-quiet btn-sm', 'Copy');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => copyText(item.question, copyBtn, 'Copy'));

    li.append(wrap, copyBtn);
    ul.append(li);
  }
  contentHost.append(ul);
}

function renderChatThread() {
  const host = $('#ask-thread');
  host.replaceChildren();
  const clearBtn = $('#clear-chat');
  clearBtn.disabled = state.chatTurns.length === 0;

  if (state.chatTurns.length === 0) {
    host.append(
      el(
        'p',
        'ask-empty',
        'Pick a suggested question above or type your own to ask about specific clauses, fees, deadlines, or missing details.'
      )
    );
    return;
  }

  for (const turn of state.chatTurns) {
    const wrap = el('div', 'ask-turn');
    wrap.append(el('div', 'ask-user-bubble', turn.question));

    const card = el('div', 'ask-reply-card');
    const r = turn.reply;

    const meta = el('div', 'ask-reply-meta');
    meta.append(el('span', 'tag', r.mode === 'ai' ? 'AI-assisted answer' : 'Document lookup'));
    if (r.note) meta.append(el('span', 'mode-note', r.note));

    const ans = el('p', 'ask-answer', r.answer);
    card.append(meta, ans);

    if (Array.isArray(r.explicitFacts) && r.explicitFacts.length > 0) {
      card.append(el('span', 'sub-heading', 'Explicitly stated in document'));
      const ul = el('ul', 'ask-fact-list');
      for (const fact of r.explicitFacts) ul.append(el('li', '', fact));
      card.append(ul);
    }

    if (r.interpretation) {
      const interp = el('div', 'ask-interp-box');
      interp.append(
        el('span', 'sub-heading', 'Reading interpretation (not legal advice)'),
        el('p', '', r.interpretation)
      );
      card.append(interp);
    }

    if (r.missingInfo) {
      const miss = el('p', 'ask-missing-line');
      miss.append(el('strong', '', 'Not specified / worth checking: '), document.createTextNode(r.missingInfo));
      card.append(miss);
    }

    if (Array.isArray(r.citedClauseIds) && r.citedClauseIds.length > 0) {
      const cites = el('div', 'ask-citations');
      cites.append(el('span', 'clause-num', 'Referenced:'));
      for (const cid of r.citedClauseIds) {
        const jBtn = el('button', 'btn btn-quiet btn-sm', `Jump to Clause ${cid}`);
        jBtn.type = 'button';
        jBtn.addEventListener('click', () => jumpToClause(cid));
        cites.append(jBtn);
      }
      card.append(cites);
    }

    if (r.suggestedFollowUp) {
      const fu = el('div', 'ask-followup');
      const textWrap = el('div');
      textWrap.style.flex = '1';
      textWrap.append(
        el('span', 'sub-heading', 'Question to ask the other party'),
        el('p', '', r.suggestedFollowUp)
      );
      const cBtn = el('button', 'btn btn-secondary btn-sm', 'Copy');
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => copyText(r.suggestedFollowUp, cBtn, 'Copy'));
      fu.append(textWrap, cBtn);
      card.append(fu);
    }

    wrap.append(card);
    host.append(wrap);
  }
}

async function submitAskQuestion(rawQuestion) {
  const askMsg = $('#ask-msg');
  const submitBtn = $('#ask-submit');
  const input = $('#ask-input');
  askMsg.textContent = '';

  const question = String(rawQuestion || '').trim();
  if (!state.analyzedText || state.analyzedText.length < MIN_CHARS) {
    askMsg.textContent = 'Analyze a document first before asking a question.';
    return;
  }
  if (question.length < 2) {
    askMsg.textContent = 'Enter a question of at least 2 characters.';
    input.focus();
    return;
  }

  const history = [];
  for (const turn of state.chatTurns.slice(-4)) {
    history.push({ role: 'user', content: turn.question });
    history.push({ role: 'assistant', content: turn.reply.answer });
  }

  submitBtn.disabled = true;
  submitBtn.setAttribute('aria-busy', 'true');
  submitBtn.textContent = 'Checking document…';

  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: state.analyzedText, question, history }),
    });
    const reply = await res.json();
    if (!res.ok) throw new Error(reply.error || 'Could not answer this question.');

    state.chatTurns.push({ question, reply });
    input.value = '';
    renderChatThread();
    const lastTurn = $('#ask-thread').lastElementChild;
    if (lastTurn) lastTurn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    askMsg.textContent =
      err.message === 'Failed to fetch' || err instanceof SyntaxError
        ? 'Cannot reach the SideNote server. Start it with npm start.'
        : err.message;
  } finally {
    submitBtn.disabled = false;
    submitBtn.removeAttribute('aria-busy');
    submitBtn.textContent = 'Ask SideNote';
  }
}

function parseDownloadFilename(contentDisposition, fallback) {
  const match = String(contentDisposition || '').match(/filename="([^"]+)"/i);
  if (!match) return fallback;
  const clean = match[1].replace(/[\\/\r\n\x00-\x1F\x7F"]/g, '').trim();
  return clean || fallback;
}

async function exportReport(format) {
  const statusEl = $('#export-status');
  const pdfBtn = $('#export-pdf');
  const txtBtn = $('#export-txt');

  statusEl.classList.remove('is-error');
  if (!state.result) {
    statusEl.textContent = 'Analyze a document first before downloading a report.';
    statusEl.classList.add('is-error');
    statusEl.hidden = false;
    return;
  }

  const label = format === 'pdf' ? 'PDF' : 'TXT';
  pdfBtn.disabled = true;
  txtBtn.disabled = true;
  const activeBtn = format === 'pdf' ? pdfBtn : txtBtn;
  activeBtn.setAttribute('aria-busy', 'true');
  if (format === 'pdf') pdfBtn.textContent = 'Preparing PDF…';
  else txtBtn.textContent = 'Preparing TXT…';
  statusEl.textContent = `Building your ${label} report…`;
  statusEl.hidden = false;

  try {
    const res = await fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format,
        analysis: state.result,
        chatTurns: state.chatTurns,
        metadata: {
          filename: state.uploadedFile?.filename || '',
          generatedAt: new Date().toISOString(),
        },
      }),
    });

    if (!res.ok) {
      let errMsg = `Could not generate the ${label} report.`;
      try {
        const errData = await res.json();
        if (errData?.error) errMsg = errData.error;
      } catch {
        // Keep generic message
      }
      throw new Error(errMsg);
    }

    const blob = await res.blob();
    const filename = parseDownloadFilename(
      res.headers.get('Content-Disposition'),
      `sidenote-report.${format}`
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    statusEl.textContent = `Downloaded ${filename}.`;
    statusEl.classList.remove('is-error');
    statusEl.hidden = false;
  } catch (err) {
    statusEl.textContent =
      err.message === 'Failed to fetch'
        ? 'Cannot reach the SideNote server. Start it with npm start.'
        : err.message;
    statusEl.classList.add('is-error');
    statusEl.hidden = false;
  } finally {
    pdfBtn.disabled = false;
    txtBtn.disabled = false;
    pdfBtn.removeAttribute('aria-busy');
    txtBtn.removeAttribute('aria-busy');
    pdfBtn.textContent = 'Download PDF report';
    txtBtn.textContent = 'Download TXT report';
  }
}

function renderResults(data, sourceText = '') {
  state.result = data;
  state.analyzedText = sourceText || $('#doc').value.trim();
  state.chatTurns = [];
  state.activeRiskFilter = 'all';
  state.activeQuestionTab = 'All';
  state.expandMode = 'auto';

  $('#empty-state').hidden = true;
  $('#results').hidden = false;
  $('#ask-msg').textContent = '';
  const exportStatus = $('#export-status');
  exportStatus.textContent = '';
  exportStatus.classList.remove('is-error');
  exportStatus.hidden = true;

  $('#mode-line').textContent = MODE_LABELS[data.mode] || 'Analysis complete';
  const noteEl = $('#mode-note');
  if (data.note) {
    noteEl.textContent = data.note;
    noteEl.hidden = false;
  } else {
    noteEl.textContent = '';
    noteEl.hidden = true;
  }

  renderOverview(data.overview);
  renderRiskSummary(data.overview);
  renderHiddenConditions(data.hiddenConditions);
  renderClauseSection(data.clauses);
  renderMissingInformation(data.missingInformation);
  renderContradictions(data.contradictions);
  renderQuestions(data.categorizedQuestions);
  renderChatThread();

  const dist = data.overview?.riskDistribution || {};
  const liveEl = $('#results-live');
  if (liveEl) {
    liveEl.textContent = `Analysis complete: ${data.overview?.clausesAnalyzed || data.clauses.length} clauses analyzed — ${dist.critical || 0} critical, ${dist.high || 0} high, ${dist.moderate || 0} moderate, ${dist.low || 0} low.`;
  }

  $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function runAnalysis() {
  const text = $('#doc').value.trim();
  const msg = $('#msg');
  const btn = $('#go');
  msg.textContent = '';

  if (text.length < MIN_CHARS) {
    msg.textContent = 'Paste at least 20 characters of document text first.';
    $('#doc').focus();
    return;
  }
  if (text.length > MAX_CHARS) {
    msg.textContent = 'Please shorten your text to 20,000 characters or fewer.';
    return;
  }

  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = 'Analyzing…';
  $('#upload-progress').hidden = true;
  startProgress();

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not analyze this document.');
    finishProgress();
    renderResults(data, text);
  } catch (err) {
    setProgressVisible(false);
    msg.textContent =
      err.message === 'Failed to fetch' || err instanceof SyntaxError
        ? 'Cannot reach the SideNote server. Start it with npm start.'
        : err.message;
  } finally {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.textContent = 'Analyze document';
  }
}

function init() {
  const root = document.documentElement;
  const themeBtn = $('#theme-toggle');

  themeBtn.addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    themeBtn.setAttribute('aria-pressed', String(next === 'light'));
    themeBtn.textContent = next === 'dark' ? 'Light paper' : 'Dark canvas';
    themeBtn.setAttribute(
      'aria-label',
      next === 'dark' ? 'Switch to light paper theme' : 'Switch to dark canvas theme'
    );
  });

  const dropzone = $('#dropzone');
  const fileInput = $('#file-input');

  $('#choose-file').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) void handleFileUpload(file);
  });

  $('#remove-file').addEventListener('click', () => {
    hideFilePreview();
    $('#upload-progress').hidden = true;
    $('#upload-progress').textContent = '';
  });

  ['dragenter', 'dragover'].forEach((evtName) => {
    dropzone.addEventListener(evtName, (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'dragend'].forEach((evtName) => {
    dropzone.addEventListener(evtName, () => dropzone.classList.remove('dragover'));
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files && e.dataTransfer.files[0];
    if (file) void handleFileUpload(file);
  });

  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sample;
      if (SAMPLES[key]) {
        hideFilePreview();
        $('#upload-progress').hidden = true;
        $('#doc').value = SAMPLES[key];
        $('#msg').textContent = '';
        updateCharCount();
        $('#doc').focus();
      }
    });
  });

  $('#doc').addEventListener('input', updateCharCount);
  $('#doc').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void runAnalysis();
    }
  });
  $('#go').addEventListener('click', runAnalysis);

  $('#clear').addEventListener('click', () => {
    hideFilePreview();
    $('#upload-progress').hidden = true;
    $('#upload-progress').textContent = '';
    $('#doc').value = '';
    $('#msg').textContent = '';
    $('#results').hidden = true;
    $('#empty-state').hidden = false;
    state.result = null;
    state.analyzedText = '';
    state.chatTurns = [];
    $('#ask-msg').textContent = '';
    $('#ask-input').value = '';
    const exportStatus = $('#export-status');
    exportStatus.textContent = '';
    exportStatus.classList.remove('is-error');
    exportStatus.hidden = true;
    const liveEl = $('#results-live');
    if (liveEl) liveEl.textContent = '';
    renderChatThread();
    setProgressVisible(false);
    updateCharCount();
    $('#doc').focus();
  });

  $('#toggle-all-clauses').addEventListener('click', () => {
    if (!state.result) return;
    state.expandMode = state.expandMode === 'all' ? 'none' : 'all';
    renderClauseSection(state.result.clauses);
  });

  $('#copy-missing-questions').addEventListener('click', () => {
    const items = state.result?.missingInformation || [];
    if (!items.length) return;
    const lines = items.map((m) => `[${m.topic}] ${m.question}`);
    copyText(lines.join('\n'), $('#copy-missing-questions'), 'Copy missing-info questions');
  });

  $('#copy-all-questions').addEventListener('click', () => {
    if (!state.result) return;
    const all = getAllCategorizedItems(state.result.categorizedQuestions);
    if (!all.length) return;
    const lines = all.map((q) => `[${q.category} · Clause ${q.clauseId}] ${q.question}`);
    copyText(lines.join('\n'), $('#copy-all-questions'), 'Copy all questions');
  });

  $('#ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    void submitAskQuestion($('#ask-input').value);
  });

  document.querySelectorAll('[data-ask-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prompt = btn.dataset.askPrompt;
      if (prompt) void submitAskQuestion(prompt);
    });
  });

  $('#export-pdf').addEventListener('click', () => {
    void exportReport('pdf');
  });

  $('#export-txt').addEventListener('click', () => {
    void exportReport('txt');
  });

  $('#clear-chat').addEventListener('click', () => {
    state.chatTurns = [];
    $('#ask-msg').textContent = '';
    $('#ask-input').value = '';
    const exportStatus = $('#export-status');
    exportStatus.textContent = '';
    exportStatus.classList.remove('is-error');
    exportStatus.hidden = true;
    const liveEl = $('#results-live');
    if (liveEl) liveEl.textContent = '';
    renderChatThread();
  });

  renderChatThread();
  updateCharCount();
}

init();
