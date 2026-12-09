const TOKEN_KEY = 'dsh_silkline_bearer_v1'
const DEVICE_KEY_STORAGE = 'dsh_silkline_device_key_v1'
const THEME_KEY = 'dsh_silkline_theme_v1'
const ACCENT_KEY = 'dsh_silkline_accent_v1'
const SOUND_KEY = 'dsh_silkline_sound_v1'

const THEME_ACCENTS = [
  { theme: 'dark', accent: 'cyan', label: '深空青' },
  { theme: 'dark', accent: 'indigo', label: '深海蓝' },
  { theme: 'light', accent: 'indigo', label: '晴空蓝' },
  { theme: 'light', accent: 'amber', label: '暖阳金' },
]

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '',
  deviceKey: sessionStorage.getItem(DEVICE_KEY_STORAGE) || localStorage.getItem(DEVICE_KEY_STORAGE) || '',
  ephemeral: !localStorage.getItem(TOKEN_KEY) && Boolean(sessionStorage.getItem(TOKEN_KEY)),
  e2eeKeys: null,
  device: null,
  sessions: [],
  activeSessionId: null,
  lastSeqBySession: new Map(),
  renderedSeqs: new Set(),
  toolNodesByCallId: new Map(),
  pendingApprovals: new Map(),
  activeApprovalId: null,
  renderedApprovalId: null,
  pendingQuestions: new Map(),
  activeQuestionId: null,
  renderedQuestionId: null,
  questionDrafts: new Map(),
  approvalMode: 'concurrent',
  sendMode: 'followup',
  agentStatus: 'idle',
  rttMs: null,
  streamCtrl: null,
  reconnectTimer: null,
  reconnectAttempt: 0,
  pingTimer: null,
  liveDraft: null,
  liveThinking: null,
  draftRafPending: false,
  stickToBottom: true,
  unreadCount: 0,
  todos: [],
  queueItems: [],
  searchQuery: '',
  searchMatches: null,
  soundEnabled: localStorage.getItem(SOUND_KEY) !== '0',
  pendingHashPair: null,
  toastTimer: null,
  modelsCatalog: { models: [], permissionPresets: [] },
  sendingPrompt: false,
}

const els = {
  pairingView: document.getElementById('pairingView'),
  toastBanner: document.getElementById('toastBanner'),
  timelineView: document.getElementById('timelineView'),
  scrollBottomBtn: document.getElementById('scrollBottomBtn'),
  composerBar: document.getElementById('composerBar'),
  queueStrip: document.getElementById('queueStrip'),
  approvalSheet: document.getElementById('approvalSheet'),
  approvalFactBadge: document.getElementById('approvalFactBadge'),
  approvalQueueNav: document.getElementById('approvalQueueNav'),
  approvalPrevBtn: document.getElementById('approvalPrevBtn'),
  approvalQueueText: document.getElementById('approvalQueueText'),
  approvalNextBtn: document.getElementById('approvalNextBtn'),
  approvalToolName: document.getElementById('approvalToolName'),
  approvalArgsBox: document.getElementById('approvalArgsBox'),
  approvalReason: document.getElementById('approvalReason'),
  approvalTimer: document.getElementById('approvalTimer'),
  approvalNoteInput: document.getElementById('approvalNoteInput'),
  questionSheet: document.getElementById('questionSheet'),
  questionBadge: document.getElementById('questionBadge'),
  questionQueueNav: document.getElementById('questionQueueNav'),
  questionPrevBtn: document.getElementById('questionPrevBtn'),
  questionQueueText: document.getElementById('questionQueueText'),
  questionNextBtn: document.getElementById('questionNextBtn'),
  questionCountLabel: document.getElementById('questionCountLabel'),
  questionBody: document.getElementById('questionBody'),
  submitQuestionBtn: document.getElementById('submitQuestionBtn'),
  connectionBadge: document.getElementById('connectionBadge'),
  agentStatusBadge: document.getElementById('agentStatusBadge'),
  activeSessionTitle: document.getElementById('activeSessionTitle'),
  modelBtn: document.getElementById('modelBtn'),
  soundBtn: document.getElementById('soundBtn'),
  diffBtn: document.getElementById('diffBtn'),
  themeBtn: document.getElementById('themeBtn'),
  modeToggleBtn: document.getElementById('modeToggleBtn'),
  sessionDrawer: document.getElementById('sessionDrawer'),
  drawerBackdrop: document.getElementById('drawerBackdrop'),
  sessionSearchInput: document.getElementById('sessionSearchInput'),
  sessionList: document.getElementById('sessionList'),
  sessionCountBadge: document.getElementById('sessionCountBadge'),
  newSessionBtn: document.getElementById('newSessionBtn'),
  todoSection: document.getElementById('todoSection'),
  todoList: document.getElementById('todoList'),
  todoProgressText: document.getElementById('todoProgressText'),
  todoQuickPill: document.getElementById('todoQuickPill'),
  deviceBadge: document.getElementById('deviceBadge'),
  deviceNameInput: document.getElementById('deviceNameInput'),
  ephemeralToggle: document.getElementById('ephemeralToggle'),
  pairUrlInput: document.getElementById('pairUrlInput'),
  pairConfirmBox: document.getElementById('pairConfirmBox'),
  pairConfirmText: document.getElementById('pairConfirmText'),
  pairingStatusBox: document.getElementById('pairingStatusBox'),
  promptInput: document.getElementById('promptInput'),
  sendPromptBtn: document.getElementById('sendPromptBtn'),
  tabFollowup: document.getElementById('tabFollowup'),
  tabSteer: document.getElementById('tabSteer'),
  diffModal: document.getElementById('diffModal'),
  diffWorkspaceMeta: document.getElementById('diffWorkspaceMeta'),
  diffBody: document.getElementById('diffBody'),
  modelModal: document.getElementById('modelModal'),
  modelSelect: document.getElementById('modelSelect'),
  permissionGroup: document.getElementById('permissionGroup'),
  permissionSelect: document.getElementById('permissionSelect'),
  newSessionModal: document.getElementById('newSessionModal'),
  newSessionTitle: document.getElementById('newSessionTitle'),
  newSessionWorkspace: document.getElementById('newSessionWorkspace'),
}

/* ── Theme, Accent & Viewport Ergonomics ────────────────────────────────── */

function applyAppearance(theme, accent) {
  document.documentElement.setAttribute('data-theme', theme)
  document.documentElement.setAttribute('data-accent', accent)
  localStorage.setItem(THEME_KEY, theme)
  localStorage.setItem(ACCENT_KEY, accent)
  const metaTheme = document.querySelector('meta[name="theme-color"]')
  if (metaTheme) metaTheme.setAttribute('content', theme === 'light' ? '#f4f6fb' : '#090e1a')
}

function initAppearance() {
  const savedTheme = localStorage.getItem(THEME_KEY) || (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  const savedAccent = localStorage.getItem(ACCENT_KEY) || 'cyan'
  applyAppearance(savedTheme, savedAccent)
  syncSoundIcon()
}

function showToast(msg, kind = 'info', durationMs = 3200) {
  if (!els.toastBanner) return
  if (state.toastTimer) clearTimeout(state.toastTimer)
  els.toastBanner.textContent = msg
  els.toastBanner.className = `toast-banner ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''}`
  els.toastBanner.classList.remove('hidden')
  state.toastTimer = setTimeout(() => {
    els.toastBanner.classList.add('hidden')
  }, durationMs)
}

function syncSoundIcon() {
  if (!els.soundBtn) return
  els.soundBtn.textContent = state.soundEnabled ? '音' : '静'
  els.soundBtn.classList.toggle('muted-off', !state.soundEnabled)
}

function playAttentionCue(highRisk = false) {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(highRisk ? [140, 60, 180] : [80])
    }
  } catch {
    // Ignore
  }
  if (!state.soundEnabled) return
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    const ac = new AudioCtx()
    const osc = ac.createOscillator()
    const gain = ac.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(highRisk ? 880 : 660, ac.currentTime)
    osc.frequency.exponentialRampToValueAtTime(highRisk ? 1175 : 880, ac.currentTime + 0.14)
    gain.gain.setValueAtTime(0.06, ac.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.22)
    osc.connect(gain)
    gain.connect(ac.destination)
    osc.start()
    osc.stop(ac.currentTime + 0.23)
    setTimeout(() => void ac.close().catch(() => {}), 350)
  } catch {
    // Autoplay policy may block before user gesture
  }
}

function setupViewportResize() {
  if (!window.visualViewport) return
  const syncHeight = () => {
    document.documentElement.style.setProperty('--vvh', `${window.visualViewport.height}px`)
  }
  syncHeight()
  window.visualViewport.addEventListener('resize', syncHeight)
}

/* ── Web Crypto E2EE v2 (AES-256-GCM + HKDF-SHA256) ────────────────────── */

function b64urlEncode(bytes) {
  let bin = ''
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64urlDecode(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/')
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4))
  const bin = atob(norm + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function ensureE2eeKeys() {
  if (state.e2eeKeys) return state.e2eeKeys
  if (!state.deviceKey || !globalThis.crypto?.subtle) return null
  try {
    const raw = b64urlDecode(state.deviceKey)
    const baseKey = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
    const up = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('silkline-v2|up') },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    )
    const down = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('silkline-v2|down') },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    state.e2eeKeys = { up, down }
    return state.e2eeKeys
  } catch {
    return null
  }
}

async function openJson(key, envelope, aadText) {
  const nonce = b64urlDecode(envelope.n)
  const packed = b64urlDecode(envelope.c)
  const aad = new TextEncoder().encode(aadText)
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
    key,
    packed
  )
  return JSON.parse(new TextDecoder().decode(plain))
}

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase()
  const urlObj = new URL(path, window.location.origin)
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (state.token) headers.Authorization = `Bearer ${state.token}`

  const isAuthEndpoint = urlObj.pathname.startsWith('/api/v1/') && !urlObj.pathname.startsWith('/api/v1/pair/')
  const keys = isAuthEndpoint ? await ensureE2eeKeys() : null
  let fetchBody = options.body

  if (keys) {
    headers['X-Silkline-Proto'] = '2'
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const plain = fetchBody ? JSON.parse(fetchBody) : {}
      const ts = Date.now()
      const aad = `up|${method}|${urlObj.pathname}|${ts}`
      const nonce = crypto.getRandomValues(new Uint8Array(12))
      const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
        keys.up,
        new TextEncoder().encode(JSON.stringify(plain))
      )
      fetchBody = JSON.stringify({ v: 2, ts, n: b64urlEncode(nonce), c: b64urlEncode(ct) })
    }
  }

  const resp = await fetch(path, { ...options, method, headers, body: fetchBody })
  let data = await resp.json().catch(() => ({}))
  if (keys && resp.headers.get('x-silkline-proto') === '2' && data && data.v === 2) {
    const aad = `down|${method}|${urlObj.pathname}|${data.ts}`
    data = await openJson(keys.down, data, aad)
  }
  if (!resp.ok) {
    const err = new Error(data.error || `HTTP ${resp.status}`)
    err.status = resp.status
    throw err
  }
  return data
}

function saveCredentials(token, deviceKey) {
  state.token = token
  sessionStorage.setItem(TOKEN_KEY, token)
  if (!state.ephemeral) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
  if (deviceKey) {
    state.deviceKey = deviceKey
    sessionStorage.setItem(DEVICE_KEY_STORAGE, deviceKey)
    if (!state.ephemeral) localStorage.setItem(DEVICE_KEY_STORAGE, deviceKey)
    else localStorage.removeItem(DEVICE_KEY_STORAGE)
  }
  state.e2eeKeys = null
}

function clearToken() {
  state.token = ''
  state.deviceKey = ''
  state.e2eeKeys = null
  sessionStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(DEVICE_KEY_STORAGE)
  localStorage.removeItem(DEVICE_KEY_STORAGE)
}

/* ── Safe Markdown & Unified Diff Renderer ──────────────────────────────── */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderDiffHtml(codeText) {
  return codeText
    .split('\n')
    .map((line) => {
      const esc = escapeHtml(line)
      if (line.startsWith('+') && !line.startsWith('+++')) return `<span class="diff-line-add">${esc}</span>`
      if (line.startsWith('-') && !line.startsWith('---')) return `<span class="diff-line-del">${esc}</span>`
      if (line.startsWith('@@') || line.startsWith('diff --git')) return `<span class="diff-line-hunk">${esc}</span>`
      return esc
    })
    .join('\n')
}

function formatInlineMarkdown(raw) {
  let out = escapeHtml(raw)
  out = out.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  return out
}

function renderTextBlockHtml(text) {
  const lines = String(text || '').split('\n')
  const parts = []
  let listType = null
  const closeList = () => {
    if (listType) {
      parts.push(`</${listType}>`)
      listType = null
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      closeList()
      continue
    }
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (hMatch) {
      closeList()
      const level = hMatch[1].length
      parts.push(`<h${level}>${formatInlineMarkdown(hMatch[2])}</h${level}>`)
      continue
    }
    if (trimmed.startsWith('> ')) {
      closeList()
      parts.push(`<blockquote>${formatInlineMarkdown(trimmed.slice(2))}</blockquote>`)
      continue
    }
    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/)
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList()
        listType = 'ul'
        parts.push('<ul>')
      }
      parts.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`)
      continue
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/)
    if (olMatch) {
      if (listType !== 'ol') {
        closeList()
        listType = 'ol'
        parts.push('<ol>')
      }
      parts.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`)
      continue
    }
    closeList()
    parts.push(`<p>${formatInlineMarkdown(line)}</p>`)
  }
  closeList()
  return parts.join('')
}

function renderMarkdownSafe(sourceText) {
  const src = String(sourceText || '')
  const segments = src.split(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g)
  let html = ''
  for (let i = 0; i < segments.length; i += 3) {
    const prose = segments[i]
    if (prose) html += renderTextBlockHtml(prose)
    if (i + 2 < segments.length) {
      const lang = (segments[i + 1] || 'text').toLowerCase()
      const code = segments[i + 2].replace(/\n$/, '')
      const isDiff = lang === 'diff' || /^(diff --git|@@ |\+\+\+ |--- )/m.test(code)
      const bodyHtml = isDiff ? renderDiffHtml(code) : escapeHtml(code)
      html +=
        `<div class="code-wrap">` +
        `<div class="code-head"><span>${escapeHtml(lang || 'code')}</span>` +
        `<button type="button" class="code-copy-btn">复制</button></div>` +
        `<pre class="code-pre">${bodyHtml}</pre>` +
        `</div>`
    }
  }
  return html || `<p>${escapeHtml(src)}</p>`
}

function hydrateMarkdownInto(container, text) {
  container.className = 'md-body'
  container.innerHTML = renderMarkdownSafe(text)
  for (const btn of container.querySelectorAll('.code-copy-btn')) {
    btn.onclick = async () => {
      const pre = btn.closest('.code-wrap')?.querySelector('.code-pre')
      if (!pre) return
      try {
        await navigator.clipboard.writeText(pre.textContent || '')
        btn.textContent = '已复制'
        setTimeout(() => {
          btn.textContent = '复制'
        }, 1500)
      } catch {
        btn.textContent = '不支持'
      }
    }
  }
}

/* ── Pairing & Boot ─────────────────────────────────────────────────────── */

function parsePairTicketFromText(rawText) {
  const match = String(rawText || '').match(/pair=([a-zA-Z0-9_]+)\.([a-zA-Z0-9_-]+)/)
  if (!match) return null
  return { pairingId: match[1], secret: match[2] }
}

function promptConfirmScannedPairing(pairingId, secret) {
  state.pendingHashPair = { pairingId, secret }
  els.pairingView.classList.remove('hidden')
  els.pairConfirmBox.classList.remove('hidden')
  els.pairConfirmText.textContent = `确认连接到当前主机 (${window.location.host})？连接后请核对电脑端显示的设备名并完成批准。`
}

async function checkHashPairing() {
  const hash = window.location.hash || ''
  const sessionMatch = hash.match(/session=([^&]+)/)
  if (sessionMatch) {
    try {
      state.activeSessionId = decodeURIComponent(sessionMatch[1])
    } catch {
      // Ignore malformed percent-encoding in URL hash
    }
  }
  const parsed = parsePairTicketFromText(hash)
  if (!parsed) return false
  history.replaceState(null, '', window.location.pathname)
  promptConfirmScannedPairing(parsed.pairingId, parsed.secret)
  return true
}

async function pollPairingRedeem(pairingId, secret) {
  els.pairingView.classList.remove('hidden')
  els.pairingStatusBox.classList.remove('hidden')
  els.pairingStatusBox.textContent = '等待主机端确认配对（在电脑「设置 → 丝鸢 Silkline」点击批准或终端输入 6 位码）...'

  const timer = setInterval(async () => {
    try {
      const res = await api('/api/v1/pair/redeem', {
        method: 'POST',
        body: JSON.stringify({ pairingId, secret }),
      })
      if (!res.pending && res.token) {
        clearInterval(timer)
        saveCredentials(res.token, res.deviceKey || '')
        els.pairingStatusBox.textContent = '配对成功，正在同步加密通道...'
        await bootAuthenticated()
      }
    } catch (err) {
      clearInterval(timer)
      els.pairingStatusBox.textContent = `配对已失效或被拒绝 (${err.message})`
    }
  }, 1500)
}

async function bootAuthenticated() {
  try {
    const me = await api('/api/v1/me')
    state.device = me.device
    state.approvalMode = me.approvalMode
    state.pendingApprovals.clear()
    for (const a of me.pendingApprovals || []) state.pendingApprovals.set(a.id, a)
    state.pendingQuestions.clear()
    for (const q of me.pendingQuestions || []) state.pendingQuestions.set(q.id, q)

    els.pairingView.classList.add('hidden')
    els.timelineView.classList.remove('hidden')
    els.diffBtn.classList.remove('hidden')
    if (state.device.level >= 2) {
      els.composerBar.classList.remove('hidden')
      els.newSessionBtn.classList.remove('hidden')
      els.modelBtn.classList.remove('hidden')
    }
    els.deviceBadge.textContent = `${state.device.name} · L${state.device.level}`
    renderModeChip()
    await refreshSessions()
    renderApprovalCard(true)
    renderQuestionCard(true)
    startPingLoop()
    connectStream()
  } catch {
    clearToken()
    els.pairingView.classList.remove('hidden')
    els.composerBar.classList.add('hidden')
    els.diffBtn.classList.add('hidden')
    els.modelBtn.classList.add('hidden')
    updateConnectionBadge('unpaired')
  }
}

async function refreshSessions() {
  const data = await api('/api/v1/sessions')
  state.sessions = data.sessions || []
  if (!state.activeSessionId && state.sessions.length > 0) {
    state.activeSessionId = state.sessions[0].sessionId
  }
  renderSessionList()
  if (state.activeSessionId) {
    const active = state.sessions.find((s) => s.sessionId === state.activeSessionId)
    els.activeSessionTitle.textContent = active ? active.title : state.activeSessionId
    updateAgentStatusBadge(active?.status || 'idle')
    if (active?.model?.model) {
      els.modelBtn.textContent = active.model.model
    }
    if (Array.isArray(active?.projectionValues?.todos)) {
      renderTodos(active.projectionValues.todos)
    }
    await loadMissedEvents(state.activeSessionId)
    await refreshActiveSessionState(state.activeSessionId)
  }
}

async function refreshActiveSessionState(sessionId) {
  if (!sessionId) return
  try {
    const st = await api(`/api/v1/sessions/${encodeURIComponent(sessionId)}/state`)
    renderQueueStrip(Array.isArray(st?.queue) ? st.queue : [])
  } catch {
    renderQueueStrip([])
  }
}

function renderQueueStrip(items) {
  state.queueItems = Array.isArray(items) ? items : []
  if (!els.queueStrip) return
  if (state.queueItems.length === 0 || (state.device?.level ?? 1) < 2) {
    els.queueStrip.classList.add('hidden')
    els.queueStrip.innerHTML = ''
    return
  }
  els.queueStrip.classList.remove('hidden')
  els.queueStrip.innerHTML = ''
  for (const item of state.queueItems) {
    const row = document.createElement('div')
    row.className = 'queue-item'
    const tag = item.placement === 'steering' ? '[插话]' : '[排队]'
    const text = (item.content || []).map((c) => c?.text || '').join(' ').trim() || '(空消息)'
    const span = document.createElement('span')
    span.className = 'queue-item-text'
    span.textContent = `${tag} · ${text}`
    row.appendChild(span)

    if (item.placement === 'queued' && item.id) {
      const steerBtn = document.createElement('button')
      steerBtn.type = 'button'
      steerBtn.className = 'quick-pill'
      steerBtn.textContent = '插话'
      steerBtn.onclick = () => void mutateQueueItem(item.id, { kind: 'steer' })
      row.appendChild(steerBtn)
    }
    if (item.id) {
      const rmBtn = document.createElement('button')
      rmBtn.type = 'button'
      rmBtn.className = 'quick-pill'
      rmBtn.textContent = '撤回'
      rmBtn.onclick = () => void mutateQueueItem(item.id, { kind: 'remove' })
      row.appendChild(rmBtn)
    }
    els.queueStrip.appendChild(row)
  }
}

async function mutateQueueItem(itemId, action) {
  if (!state.activeSessionId) return
  try {
    await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/queue`, {
      method: 'POST',
      body: JSON.stringify({ itemId, action }),
    })
    showToast(action.kind === 'steer' ? '已转为立即插话' : '已撤回排队消息', 'ok', 2000)
    await refreshActiveSessionState(state.activeSessionId)
  } catch (err) {
    showToast(`队列操作失败: ${err.message}`, 'error')
  }
}

async function loadMissedEvents(sessionId) {
  const sinceSeq = state.lastSeqBySession.get(sessionId) || 0
  const data = await api(`/api/v1/sessions/${encodeURIComponent(sessionId)}/events?sinceSeq=${sinceSeq}`)
  if (data.summary?.projectionValues?.todos) {
    renderTodos(data.summary.projectionValues.todos)
  }
  if (data.summary?.model?.model) {
    els.modelBtn.textContent = data.summary.model.model
  }
  for (const ev of data.events || []) {
    appendTimelineEvent(ev)
  }
}

/* ── Connection Badge, RTT Ping & Fetch Streaming SSE ───────────────────── */

function updateConnectionBadge(status, extra = '') {
  const e2eeTag = state.e2eeKeys ? ' · E2EE' : ''
  els.connectionBadge.classList.remove('ok', 'reconnecting')
  if (status === 'connected') {
    const rtt = state.rttMs !== null ? ` · ${state.rttMs}ms` : ''
    els.connectionBadge.textContent = `已连接 · L${state.device?.level ?? 1}${e2eeTag}${rtt}`
    els.connectionBadge.classList.add('ok')
  } else if (status === 'reconnecting') {
    els.connectionBadge.textContent = `重连中${extra ? ` (${extra})` : ''}...`
    els.connectionBadge.classList.add('reconnecting')
  } else if (status === 'unpaired') {
    els.connectionBadge.textContent = '未配对'
  } else {
    els.connectionBadge.textContent = '连接断开'
  }
}

function updateAgentStatusBadge(status) {
  state.agentStatus = status || 'idle'
  els.agentStatusBadge.classList.remove('hidden', 'working')
  if (status === 'working' || status === 'thinking' || status === 'running') {
    els.agentStatusBadge.textContent = status === 'thinking' ? '思考中' : '执行中'
    els.agentStatusBadge.classList.add('working')
  } else if (state.pendingApprovals.size > 0) {
    els.agentStatusBadge.textContent = '待审批'
  } else {
    els.agentStatusBadge.textContent = '空闲'
  }
}

function startPingLoop() {
  if (state.pingTimer) clearInterval(state.pingTimer)
  const runPing = async () => {
    if (!state.token) return
    const t0 = performance.now()
    try {
      await api('/api/v1/ping')
      state.rttMs = Math.round(performance.now() - t0)
      if (state.streamCtrl) updateConnectionBadge('connected')
    } catch {
      // Ignored; stream handles reconnect
    }
  }
  void runPing()
  state.pingTimer = setInterval(() => void runPing(), 25_000)
}

function scheduleStreamReconnect() {
  if (state.reconnectTimer || !state.token) return
  const delays = [1000, 2000, 5000, 10000]
  const delay = delays[Math.min(state.reconnectAttempt, delays.length - 1)]
  state.reconnectAttempt += 1
  updateConnectionBadge('reconnecting', `${Math.round(delay / 1000)}s`)
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null
    connectStream()
  }, delay)
}

async function connectStream() {
  if (!state.token) return
  if (state.streamCtrl) {
    state.streamCtrl.abort()
    state.streamCtrl = null
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = null
  }

  const ctrl = new AbortController()
  state.streamCtrl = ctrl
  const keys = await ensureE2eeKeys()
  const sinceSeq = state.activeSessionId ? state.lastSeqBySession.get(state.activeSessionId) || 0 : 0
  const e2eeParam = keys ? '&e2ee=1' : ''
  const url = `/api/v1/stream?sinceSeq=${sinceSeq}${e2eeParam}`

  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${state.token}`,
        Accept: 'text/event-stream',
      },
      signal: ctrl.signal,
      cache: 'no-store',
    })
    if (!resp.ok || !resp.body) {
      if (resp.status === 401) {
        clearToken()
        window.location.reload()
        return
      }
      throw new Error(`HTTP ${resp.status}`)
    }

    state.reconnectAttempt = 0
    const reader = resp.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let boundary
      while ((boundary = findSseBoundary(buffer)) >= 0) {
        const rawBlock = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary.len)
        await processSseBlock(rawBlock, keys)
      }
    }

    if (!ctrl.signal.aborted) {
      scheduleStreamReconnect()
    }
  } catch (err) {
    if (err?.name === 'AbortError' || ctrl.signal.aborted) return
    scheduleStreamReconnect()
  }
}

function findSseBoundary(buf) {
  const lf = buf.indexOf('\n\n')
  const crlf = buf.indexOf('\r\n\r\n')
  if (lf < 0 && crlf < 0) return -1
  if (lf >= 0 && (crlf < 0 || lf < crlf)) return { index: lf, len: 2 }
  return { index: crlf, len: 4 }
}

async function processSseBlock(block, keys) {
  if (!block.trim() || block.startsWith(':')) return
  let eventType = 'message'
  const dataLines = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) eventType = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return
  let parsed
  try {
    parsed = JSON.parse(dataLines.join('\n'))
  } catch {
    return
  }
  if (eventType === 'sealed') {
    if (!keys || !parsed?.envelope) return
    try {
      const aad = `sse|${parsed.eventType}|${parsed.envelope.ts}`
      const decrypted = await openJson(keys.down, parsed.envelope, aad)
      handleStreamEvent(parsed.eventType, decrypted)
    } catch {
      // Ignore malformed frame
    }
    return
  }
  handleStreamEvent(eventType, parsed)
}

/* ── Stream Event Dispatcher ────────────────────────────────────────────── */

function handleStreamEvent(eventType, data) {
  if (eventType === 'connected') {
    updateConnectionBadge('connected')
    if (data.approvalMode) {
      state.approvalMode = data.approvalMode
      renderModeChip()
    }
    return
  }
  if (eventType === 'session.event') {
    if (!state.activeSessionId) state.activeSessionId = data.sessionId
    if (data.sessionId === state.activeSessionId) {
      appendTimelineEvent(data.event)
    }
    return
  }
  if (eventType === 'assistant.stream') {
    if (state.activeSessionId && data.sessionId !== state.activeSessionId) return
    handleAssistantStreamFrame(data)
    return
  }
  if (eventType === 'agent.status') {
    if (!state.activeSessionId || data.sessionId === state.activeSessionId) {
      updateAgentStatusBadge(data.status)
    }
    const targetSession = state.sessions.find((s) => s.sessionId === data.sessionId)
    if (targetSession) {
      targetSession.status = data.status
      renderSessionList()
    }
    return
  }
  if (eventType === 'projection.changed') {
    if (state.activeSessionId && data.sessionId !== state.activeSessionId) return
    const todos = extractTodosFromUnits(data.units)
    if (todos) renderTodos(todos)
    return
  }
  if (eventType === 'turn.ended') {
    if (!state.activeSessionId || data.sessionId === state.activeSessionId) {
      updateAgentStatusBadge('idle')
      collapseLiveThinking()
      void refreshActiveSessionState(state.activeSessionId)
    }
    return
  }
  if (eventType === 'approval.requested') {
    state.pendingApprovals.set(data.id, data)
    if (!state.activeApprovalId) state.activeApprovalId = data.id
    updateAgentStatusBadge(state.agentStatus)
    renderApprovalCard(true)
    playAttentionCue(Boolean(data.factHighlight))
    return
  }
  if (eventType === 'approval.withdrawn') {
    state.pendingApprovals.delete(data.approvalId)
    if (state.activeApprovalId === data.approvalId) {
      state.activeApprovalId = state.pendingApprovals.keys().next().value || null
    }
    updateAgentStatusBadge(state.agentStatus)
    renderApprovalCard(true)
    return
  }
  if (eventType === 'question.requested') {
    state.pendingQuestions.set(data.id, data)
    if (!state.activeQuestionId) state.activeQuestionId = data.id
    renderQuestionCard(true)
    playAttentionCue(false)
    return
  }
  if (eventType === 'question.withdrawn') {
    state.pendingQuestions.delete(data.questionId)
    state.questionDrafts.delete(data.questionId)
    if (state.activeQuestionId === data.questionId) {
      state.activeQuestionId = state.pendingQuestions.keys().next().value || null
    }
    renderQuestionCard(true)
    return
  }
  if (eventType === 'mode.changed') {
    state.approvalMode = data.mode
    renderModeChip()
  }
}

function extractTodosFromUnits(units) {
  if (!Array.isArray(units)) return null
  for (const u of units) {
    if (u?.key === 'todos' || u?.id === 'todos') {
      const list = u.value ?? u.val
      if (Array.isArray(list)) return list
    }
  }
  return null
}

function handleAssistantStreamFrame(data) {
  const isThinking = data.channel === 'thinking' || data.channel === 'reasoning' || data.phase === 'thinking'
  if (isThinking) {
    if (data.phase === 'end') {
      collapseLiveThinking()
      return
    }
    if (!state.liveThinking) {
      const details = document.createElement('details')
      details.className = 'thinking-fold'
      details.open = true
      const sum = document.createElement('summary')
      sum.textContent = '深度思考中...'
      const pre = document.createElement('pre')
      details.append(sum, pre)
      els.timelineView.appendChild(details)
      state.liveThinking = { details, sum, pre, text: '' }
    }
    if (data.delta) {
      state.liveThinking.text += data.delta
      state.liveThinking.pre.textContent = state.liveThinking.text
      scrollTimelineIfSticky()
    }
    return
  }

  if (data.phase === 'start') {
    collapseLiveThinking()
    ensureLiveDraft()
  } else if (data.phase === 'chunk') {
    collapseLiveThinking()
    const draft = ensureLiveDraft()
    draft.text += data.delta || ''
    scheduleDraftPaint()
  } else if (data.phase === 'end') {
    if (state.liveDraft) {
      hydrateMarkdownInto(state.liveDraft.body, state.liveDraft.text)
    }
    state.liveDraft = null
  }
}

function collapseLiveThinking() {
  if (!state.liveThinking) return
  state.liveThinking.sum.textContent = '思考过程（已收起）'
  state.liveThinking.details.open = false
  state.liveThinking = null
}

function ensureLiveDraft() {
  if (state.liveDraft) return state.liveDraft
  const card = document.createElement('div')
  card.className = 'msg-card assistant'
  const meta = document.createElement('div')
  meta.className = 'msg-meta'
  meta.innerHTML = '<span>Agent</span><span>流式输出中</span>'
  const body = document.createElement('div')
  body.className = 'md-body'
  card.append(meta, body)
  els.timelineView.appendChild(card)
  state.liveDraft = { card, body, text: '' }
  scrollTimelineIfSticky()
  return state.liveDraft
}

function scheduleDraftPaint() {
  if (state.draftRafPending) return
  state.draftRafPending = true
  requestAnimationFrame(() => {
    state.draftRafPending = false
    if (!state.liveDraft) return
    hydrateMarkdownInto(state.liveDraft.body, state.liveDraft.text)
    scrollTimelineIfSticky()
  })
}

/* ── Timeline & Paired Tool Call/Result Rendering ───────────────────────── */

function appendTimelineEvent(ev) {
  const dedupeKey = `${ev.sessionId}:${ev.seq}`
  if (state.renderedSeqs.has(dedupeKey)) return
  state.renderedSeqs.add(dedupeKey)
  state.lastSeqBySession.set(ev.sessionId, Math.max(state.lastSeqBySession.get(ev.sessionId) || 0, ev.seq))

  if (ev.type === 'tool/call' || ev.type === 'tool_call' || ev.type === 'assistant/tool_call') {
    const payload = ev.data?.message && typeof ev.data.message === 'object' ? ev.data.message : ev.data
    const callId =
      payload?.toolCallId ??
      payload?.callId ??
      payload?.id ??
      ev.data?.toolCallId ??
      ev.data?.callId ??
      ev.data?.source?.callId ??
      payload?.source?.callId ??
      `seq_${ev.seq}`
    const toolName = payload?.toolName ?? payload?.name ?? 'tool'
    const argsObj = payload?.args ?? payload?.input ?? payload?.arguments ?? payload
    renderToolCallRow(callId, toolName, argsObj, ev.seq)
  } else if (ev.type === 'tool/result' || ev.type === 'tool_result' || ev.type === 'assistant/tool_result') {
    const payload = ev.data?.message && typeof ev.data.message === 'object' ? ev.data.message : ev.data
    const callId =
      payload?.toolCallId ??
      payload?.callId ??
      payload?.id ??
      ev.data?.toolCallId ??
      ev.data?.callId ??
      ev.data?.source?.callId ??
      payload?.source?.callId
    const isErr = Boolean(payload?.isError || payload?.error || ev.data?.isError || ev.data?.error)
    const resultText = formatToolResult(payload?.result ?? payload?.output ?? payload?.content ?? payload)
    attachToolResult(callId, resultText, isErr)
  } else if (ev.type === 'user/message' || ev.type === 'assistant/message') {
    if (ev.type === 'assistant/message') {
      collapseLiveThinking()
      if (state.liveDraft) {
        state.liveDraft.card.remove()
        state.liveDraft = null
      }
    }
    const payload = ev.data?.message && typeof ev.data.message === 'object' ? ev.data.message : ev.data
    const text = extractMessageText(payload)
    if (text) {
      const div = document.createElement('div')
      div.className = `msg-card ${ev.type === 'user/message' ? 'user' : 'assistant'}`
      const meta = document.createElement('div')
      meta.className = 'msg-meta'
      meta.innerHTML = `<span>${ev.type === 'user/message' ? '你' : 'Agent'}</span><span>#${ev.seq}</span>`
      const body = document.createElement('div')
      hydrateMarkdownInto(body, text)
      div.append(meta, body)
      els.timelineView.appendChild(div)
    }

    // Handle embedded tool_use / tool_result blocks
    const blocks = Array.isArray(payload?.content) ? payload.content : []
    for (const blk of blocks) {
      const blkCallId = blk?.toolCallId ?? blk?.callId ?? blk?.id
      if ((blk?.type === 'tool_use' || blk?.type === 'tool-call') && blkCallId) {
        renderToolCallRow(blkCallId, blk.name || blk.toolName || 'tool', blk.input ?? blk.args ?? {}, ev.seq)
      } else if ((blk?.type === 'tool_result' || blk?.type === 'tool-result') && (blk.tool_use_id || blk.toolCallId || blk.callId)) {
        attachToolResult(blk.tool_use_id || blk.toolCallId || blk.callId, formatToolResult(blk.content), Boolean(blk.is_error || blk.isError))
      }
    }
  }

  scrollTimelineIfSticky()
}

function renderToolCallRow(callId, toolName, argsObj, seq) {
  if (state.toolNodesByCallId.has(callId)) return
  const details = document.createElement('details')
  details.className = 'tool-fold'

  const summary = document.createElement('summary')
  const statusSpan = document.createElement('span')
  statusSpan.textContent = '[...]'
  const mainSpan = document.createElement('span')
  mainSpan.className = 'tool-summary-main'
  const shortArg = summarizeToolSnippet(argsObj)
  mainSpan.textContent = `${toolName}${shortArg ? ` · ${shortArg}` : ''}`
  const seqSpan = document.createElement('span')
  seqSpan.className = 'muted'
  seqSpan.textContent = `#${seq}`
  summary.append(statusSpan, mainSpan, seqSpan)

  const body = document.createElement('div')
  body.className = 'tool-fold-body'
  const argLabel = document.createElement('div')
  argLabel.className = 'tool-fold-label'
  argLabel.textContent = 'Arguments'
  const argPre = document.createElement('pre')
  argPre.textContent = typeof argsObj === 'string' ? argsObj : JSON.stringify(argsObj ?? {}, null, 2)
  body.append(argLabel, argPre)

  details.append(summary, body)
  els.timelineView.appendChild(details)
  state.toolNodesByCallId.set(callId, { details, statusSpan, body, resultPre: null })
}

function attachToolResult(callId, text, isErr) {
  const node = callId ? state.toolNodesByCallId.get(callId) : null
  if (!node) return
  node.statusSpan.textContent = isErr ? '[ERR]' : '[OK]'
  if (!node.resultPre) {
    const resLabel = document.createElement('div')
    resLabel.className = 'tool-fold-label'
    resLabel.textContent = isErr ? 'Error Output' : 'Result'
    const resPre = document.createElement('pre')
    node.body.append(resLabel, resPre)
    node.resultPre = resPre
  }
  node.resultPre.textContent = text
}

function summarizeToolSnippet(args) {
  if (!args || typeof args !== 'object') return ''
  const raw = args.command || args.cmd || args.file_path || args.path || ''
  return raw ? String(raw).replace(/\s+/g, ' ').slice(0, 64) : ''
}

function formatToolResult(val) {
  if (typeof val === 'string') return val.slice(0, 4000)
  if (Array.isArray(val)) {
    return val.map((item) => (typeof item?.text === 'string' ? item.text : JSON.stringify(item))).join('\n').slice(0, 4000)
  }
  try {
    return JSON.stringify(val, null, 2).slice(0, 4000)
  } catch {
    return String(val ?? '')
  }
}

function extractMessageText(data) {
  const msg = data?.message && typeof data.message === 'object' ? data.message : data
  if (typeof msg?.text === 'string') return msg.text
  if (Array.isArray(msg?.content)) {
    return msg.content.filter((c) => c?.type === 'text' || typeof c?.text === 'string').map((c) => c.text || '').join('')
  }
  return ''
}

function scrollTimelineIfSticky() {
  if (state.stickToBottom) {
    els.timelineView.scrollTop = els.timelineView.scrollHeight
    state.unreadCount = 0
    els.scrollBottomBtn.classList.add('hidden')
  } else {
    state.unreadCount += 1
    els.scrollBottomBtn.textContent = `↓ 回到最新 (${state.unreadCount})`
    els.scrollBottomBtn.classList.remove('hidden')
  }
}

/* ── UI Renders (Mode, Sessions, Todos, Approval & Question Sheets) ─────── */

function renderModeChip() {
  const mode = state.approvalMode
  const labelMap = {
    concurrent: '双端并发',
    companion: '伴随提醒',
    takeover: '离席接管',
  }
  els.modeToggleBtn.textContent = labelMap[mode] || '双端并发'
  els.modeToggleBtn.classList.toggle('takeover', mode === 'takeover')
}

function renderSessionList() {
  els.sessionList.innerHTML = ''
  const q = state.searchQuery.trim().toLowerCase()
  const filtered = state.sessions.filter((s) => {
    if (!q) return true
    if (state.searchMatches && state.searchMatches.has(s.sessionId)) return true
    return `${s.title || ''} ${s.workspace || ''} ${s.sessionId}`.toLowerCase().includes(q)
  })
  els.sessionCountBadge.textContent = String(filtered.length)
  for (const s of filtered) {
    const item = document.createElement('div')
    item.className = `session-item ${s.sessionId === state.activeSessionId ? 'active' : ''}`

    const top = document.createElement('div')
    top.className = 'session-item-top'
    const dot = document.createElement('span')
    dot.className = `session-dot ${s.status === 'working' ? 'working' : ''}`
    const title = document.createElement('span')
    title.textContent = s.title || s.sessionId
    top.append(dot, title)

    const meta = document.createElement('div')
    meta.className = 'session-item-meta'
    const wsShort = (s.workspace || '').replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/') || 'workspace'
    meta.textContent = `${wsShort} · ${s.dormant ? '休眠' : s.status} · #${s.asOfSeq}`

    item.append(top, meta)
    item.onclick = async () => {
      state.activeSessionId = s.sessionId
      els.timelineView.innerHTML = ''
      state.renderedSeqs.clear()
      state.toolNodesByCallId.clear()
      state.liveDraft = null
      state.liveThinking = null
      state.stickToBottom = true
      state.lastSeqBySession.set(s.sessionId, 0)
      closeDrawer()
      await refreshSessions()
    }
    els.sessionList.appendChild(item)
  }
}

function renderTodos(todos) {
  state.todos = Array.isArray(todos) ? todos : []
  if (state.todos.length === 0) {
    els.todoSection.classList.add('hidden')
    els.todoQuickPill.classList.add('hidden')
    return
  }
  const doneCount = state.todos.filter((t) => t.done || t.status === 'completed').length
  els.todoProgressText.textContent = `${doneCount}/${state.todos.length}`
  els.todoQuickPill.textContent = `待办 ${doneCount}/${state.todos.length}`
  els.todoSection.classList.remove('hidden')
  els.todoQuickPill.classList.remove('hidden')

  els.todoList.innerHTML = ''
  for (const t of state.todos) {
    const isDone = Boolean(t.done || t.status === 'completed')
    const row = document.createElement('div')
    row.className = `todo-row ${isDone ? 'done' : ''}`
    row.textContent = `${isDone ? '[x]' : '[ ]'} ${t.text || t.content || ''}`
    els.todoList.appendChild(row)
  }
}

function renderApprovalCard(forceRebuild = false) {
  const keys = Array.from(state.pendingApprovals.keys())
  if (keys.length === 0 || (state.device?.level ?? 1) < 3) {
    els.approvalSheet.classList.add('hidden')
    state.renderedApprovalId = null
    return
  }
  if (!state.activeApprovalId || !state.pendingApprovals.has(state.activeApprovalId)) {
    state.activeApprovalId = keys[0]
  }
  const activeIdx = keys.indexOf(state.activeApprovalId)
  const item = state.pendingApprovals.get(state.activeApprovalId)

  els.approvalSheet.classList.remove('hidden')
  const remain = Math.max(0, Math.ceil((item.expiresAt - Date.now()) / 1000))
  els.approvalTimer.textContent = `${remain}s 后自动拒绝`

  if (!forceRebuild && state.renderedApprovalId === item.id) {
    return
  }
  state.renderedApprovalId = item.id
  els.approvalSheet.dataset.id = item.id
  els.approvalSheet.classList.toggle('high-risk', Boolean(item.factHighlight))
  els.approvalFactBadge.textContent = item.fact ? (item.factHighlight ? `高危 · ${item.fact}` : item.fact) : 'L3 远程审批'
  els.approvalToolName.textContent = `工具调用: ${item.toolName}`
  els.approvalArgsBox.textContent = item.command || item.argsSummary
  els.approvalReason.textContent = item.reason

  if (keys.length > 1) {
    els.approvalQueueNav.classList.remove('hidden')
    els.approvalQueueText.textContent = `${activeIdx + 1}/${keys.length}`
  } else {
    els.approvalQueueNav.classList.add('hidden')
  }
}

function renderQuestionCard(forceRebuild = false) {
  const keys = Array.from(state.pendingQuestions.keys())
  if (keys.length === 0 || (state.device?.level ?? 1) < 3) {
    els.questionSheet.classList.add('hidden')
    state.renderedQuestionId = null
    return
  }
  if (!state.activeQuestionId || !state.pendingQuestions.has(state.activeQuestionId)) {
    state.activeQuestionId = keys[0]
  }
  const activeIdx = keys.indexOf(state.activeQuestionId)
  const item = state.pendingQuestions.get(state.activeQuestionId)
  els.questionSheet.classList.remove('hidden')

  if (!forceRebuild && state.renderedQuestionId === item.id) {
    return
  }
  state.renderedQuestionId = item.id
  els.questionSheet.dataset.id = item.id
  const qs = item.questions || []
  const isPlan = qs.some((q) => q.intent?.kind === 'plan-review')
  els.questionBadge.textContent = isPlan ? '计划待审' : 'Agent 提问'
  els.questionCountLabel.textContent = `${qs.length} 题`

  if (keys.length > 1) {
    els.questionQueueNav.classList.remove('hidden')
    els.questionQueueText.textContent = `${activeIdx + 1}/${keys.length}`
  } else {
    els.questionQueueNav.classList.add('hidden')
  }

  let draft = state.questionDrafts.get(item.id)
  if (!draft) {
    draft = new Map()
    for (const q of qs) {
      draft.set(q.id, { selected: new Set(), custom: '' })
    }
    state.questionDrafts.set(item.id, draft)
  }

  els.questionBody.innerHTML = ''
  for (const q of qs) {
    const qDraft = draft.get(q.id)
    const block = document.createElement('div')
    block.className = 'question-block'

    const title = document.createElement('div')
    title.className = 'question-title'
    title.textContent = q.header ? `[${q.header}] ${q.question}` : q.question
    block.appendChild(title)

    if (q.detail) {
      const pre = document.createElement('pre')
      pre.className = 'question-detail'
      pre.textContent = q.detail
      block.appendChild(pre)
    }

    if (Array.isArray(q.options) && q.options.length > 0) {
      const optsDiv = document.createElement('div')
      optsDiv.className = 'question-options'
      const optButtons = []
      for (const opt of q.options) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `question-opt ${qDraft.selected.has(opt.label) ? 'selected' : ''}`
        btn.textContent = opt.label
        if (opt.description) {
          const desc = document.createElement('span')
          desc.className = 'question-opt-desc'
          desc.textContent = opt.description
          btn.appendChild(desc)
        }
        btn.onclick = () => {
          if (q.multiSelect) {
            if (qDraft.selected.has(opt.label)) {
              qDraft.selected.delete(opt.label)
              btn.classList.remove('selected')
            } else {
              qDraft.selected.add(opt.label)
              btn.classList.add('selected')
            }
          } else {
            qDraft.selected.clear()
            qDraft.selected.add(opt.label)
            for (const b of optButtons) b.classList.remove('selected')
            btn.classList.add('selected')
          }
        }
        optButtons.push(btn)
        optsDiv.appendChild(btn)
      }
      block.appendChild(optsDiv)
    }

    const customInput = document.createElement('input')
    customInput.type = 'text'
    customInput.placeholder = '自定义回答（选填）...'
    customInput.value = qDraft.custom
    customInput.oninput = (e) => {
      qDraft.custom = e.target.value
    }
    block.appendChild(customInput)
    els.questionBody.appendChild(block)
  }
}

/* ── Drawer Swipe & Modals ──────────────────────────────────────────────── */

function openDrawer() {
  els.sessionDrawer.classList.add('open')
  els.drawerBackdrop.classList.remove('hidden')
}

function closeDrawer() {
  els.sessionDrawer.classList.remove('open')
  els.drawerBackdrop.classList.add('hidden')
}

function setupDrawerSwipe() {
  let startX = 0
  let tracking = false
  els.sessionDrawer.addEventListener('touchstart', (e) => {
    startX = e.touches[0].clientX
    tracking = true
  }, { passive: true })
  els.sessionDrawer.addEventListener('touchend', (e) => {
    if (!tracking) return
    tracking = false
    const dx = e.changedTouches[0].clientX - startX
    if (dx < -60) closeDrawer()
  }, { passive: true })
}

async function openDiffModal() {
  if (!state.activeSessionId) return
  els.diffModal.classList.remove('hidden')
  els.diffWorkspaceMeta.textContent = '正在读取工作区变更...'
  els.diffBody.innerHTML = ''
  try {
    const res = await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/changes`)
    els.diffWorkspaceMeta.textContent = res.workspace || '(未知工作区)'
    if (!res.isGitRepo) {
      els.diffBody.innerHTML = '<p class="muted">当前工作区不是 Git 仓库或无法读取变更。</p>'
      return
    }
    if (res.files.length === 0 && !res.diff) {
      els.diffBody.innerHTML = '<p class="muted">工作区干净，暂无未提交的改动。</p>'
      return
    }
    const chipsHtml = res.files
      .map((f) => `<span class="diff-file-chip">${escapeHtml(f.status)} ${escapeHtml(f.path)}</span>`)
      .join('')
    els.diffBody.innerHTML =
      `<div class="diff-file-list">${chipsHtml}</div>` +
      (res.diff
        ? `<div class="code-wrap"><div class="code-head"><span>unified diff${res.truncated ? ' (已截断)' : ''}</span></div><pre class="code-pre">${renderDiffHtml(res.diff)}</pre></div>`
        : '<p class="muted">仅有未跟踪文件，无文本差异。</p>')
  } catch (err) {
    els.diffBody.innerHTML = `<p class="danger-text">读取变更失败: ${escapeHtml(err.message)}</p>`
  }
}

async function openModelModal() {
  els.modelModal.classList.remove('hidden')
  els.permissionGroup.classList.toggle('hidden', (state.device?.level ?? 1) < 3)
  try {
    const data = await api('/api/v1/models')
    state.modelsCatalog = data
    els.modelSelect.innerHTML = ''
    for (const m of data.models || []) {
      const opt = document.createElement('option')
      opt.value = JSON.stringify({ provider: m.provider, model: m.model })
      opt.textContent = m.label || `${m.provider}/${m.model}`
      els.modelSelect.appendChild(opt)
    }
    if (els.modelSelect.options.length === 0) {
      const opt = document.createElement('option')
      opt.value = ''
      opt.textContent = '当前主机未上报额外模型'
      els.modelSelect.appendChild(opt)
    }
    els.permissionSelect.innerHTML = ''
    const presets = data.permissionPresets || ['read-only', 'workspace-write', 'danger-full-access']
    for (const p of presets) {
      const opt = document.createElement('option')
      opt.value = typeof p === 'string' ? p : p.value
      opt.textContent = typeof p === 'string' ? p : p.name || p.value
      els.permissionSelect.appendChild(opt)
    }
  } catch (err) {
    showToast(`读取模型列表失败: ${err.message}`, 'error')
  }
}

/* ── Event Bindings ─────────────────────────────────────────────────────── */

setInterval(() => {
  if (!els.approvalSheet.classList.contains('hidden')) renderApprovalCard(false)
}, 1000)

els.timelineView.addEventListener('scroll', () => {
  const gap = els.timelineView.scrollHeight - els.timelineView.scrollTop - els.timelineView.clientHeight
  state.stickToBottom = gap < 80
  if (state.stickToBottom) {
    state.unreadCount = 0
    els.scrollBottomBtn.classList.add('hidden')
  }
})

els.scrollBottomBtn.onclick = () => {
  state.stickToBottom = true
  scrollTimelineIfSticky()
}

document.getElementById('drawerBtn').onclick = openDrawer
document.getElementById('closeDrawerBtn').onclick = closeDrawer
els.drawerBackdrop.onclick = closeDrawer
els.todoQuickPill.onclick = openDrawer

document.getElementById('logoutBtn').onclick = () => {
  clearToken()
  window.location.reload()
}

els.themeBtn.onclick = () => {
  const curTheme = document.documentElement.getAttribute('data-theme')
  const curAccent = document.documentElement.getAttribute('data-accent')
  const idx = THEME_ACCENTS.findIndex((x) => x.theme === curTheme && x.accent === curAccent)
  const next = THEME_ACCENTS[(idx + 1) % THEME_ACCENTS.length]
  applyAppearance(next.theme, next.accent)
}

els.soundBtn.onclick = () => {
  state.soundEnabled = !state.soundEnabled
  localStorage.setItem(SOUND_KEY, state.soundEnabled ? '1' : '0')
  syncSoundIcon()
  showToast(state.soundEnabled ? '已开启审批提示音' : '已静音审批提示音', 'ok', 1800)
}

let searchDebounce = null
els.sessionSearchInput.addEventListener('input', () => {
  state.searchQuery = els.sessionSearchInput.value || ''
  state.searchMatches = null
  renderSessionList()
  if (searchDebounce) clearTimeout(searchDebounce)
  const q = state.searchQuery.trim()
  if (!q) return
  searchDebounce = setTimeout(async () => {
    try {
      const res = await api(`/api/v1/sessions/search?q=${encodeURIComponent(q)}`)
      state.searchMatches = new Set((res.items || []).map((i) => i.sessionId))
      renderSessionList()
    } catch {
      // Fallback to local filter already rendered
    }
  }, 260)
})

els.diffBtn.onclick = () => void openDiffModal()
document.getElementById('closeDiffBtn').onclick = () => els.diffModal.classList.add('hidden')

els.modelBtn.onclick = () => void openModelModal()
document.getElementById('closeModelBtn').onclick = () => els.modelModal.classList.add('hidden')

document.getElementById('applyModelBtn').onclick = async () => {
  if (!state.activeSessionId || !els.modelSelect.value) return
  try {
    const spec = JSON.parse(els.modelSelect.value)
    await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/model`, {
      method: 'POST',
      body: JSON.stringify(spec),
    })
    els.modelBtn.textContent = spec.model
    els.modelModal.classList.add('hidden')
    showToast(`已切换模型至 ${spec.model}`, 'ok', 2200)
  } catch (err) {
    showToast(`切换模型失败: ${err.message}`, 'error')
  }
}

document.getElementById('applyPermBtn').onclick = async () => {
  if (!state.activeSessionId || !els.permissionSelect.value) return
  try {
    await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/permission`, {
      method: 'POST',
      body: JSON.stringify({ permission: els.permissionSelect.value }),
    })
    els.modelModal.classList.add('hidden')
    showToast(`已切换权限为 ${els.permissionSelect.value}`, 'ok', 2200)
  } catch (err) {
    showToast(`切换权限失败: ${err.message}`, 'error')
  }
}

els.newSessionBtn.onclick = () => {
  const active = state.sessions.find((s) => s.sessionId === state.activeSessionId)
  els.newSessionWorkspace.value = active?.workspace || ''
  els.newSessionTitle.value = ''
  els.newSessionModal.classList.remove('hidden')
}
document.getElementById('closeNewSessionBtn').onclick = () => els.newSessionModal.classList.add('hidden')
document.getElementById('createSessionSubmitBtn').onclick = async () => {
  try {
    const res = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({
        title: els.newSessionTitle.value.trim() || undefined,
        cwd: els.newSessionWorkspace.value.trim() || undefined,
      }),
    })
    els.newSessionModal.classList.add('hidden')
    if (res.session?.sessionId) {
      state.activeSessionId = res.session.sessionId
      els.timelineView.innerHTML = ''
      state.renderedSeqs.clear()
      state.toolNodesByCallId.clear()
      await refreshSessions()
      closeDrawer()
      showToast('已创建并进入新会话', 'ok', 2000)
    }
  } catch (err) {
    showToast(`新建会话失败: ${err.message}`, 'error')
  }
}

document.getElementById('requestPairBtn').onclick = async () => {
  try {
    state.ephemeral = Boolean(els.ephemeralToggle.checked)
    const deviceName = els.deviceNameInput.value.trim() || 'Mobile PWA'
    const ticket = await api('/api/v1/pair/request', {
      method: 'POST',
      body: JSON.stringify({ deviceName, level: 3 }),
    })
    pollPairingRedeem(ticket.pairingId, ticket.secret)
  } catch (err) {
    showToast(`发起配对失败: ${err.message}`, 'error')
  }
}

document.getElementById('pairByUrlBtn').onclick = () => {
  const parsed = parsePairTicketFromText(els.pairUrlInput.value)
  if (!parsed) {
    showToast('未识别到有效的 #pair=... 配对票据', 'error')
    return
  }
  promptConfirmScannedPairing(parsed.pairingId, parsed.secret)
}

document.getElementById('pairConfirmCancelBtn').onclick = () => {
  state.pendingHashPair = null
  els.pairConfirmBox.classList.add('hidden')
}

document.getElementById('pairConfirmOkBtn').onclick = () => {
  if (!state.pendingHashPair) return
  state.ephemeral = Boolean(els.ephemeralToggle.checked)
  const { pairingId, secret } = state.pendingHashPair
  state.pendingHashPair = null
  els.pairConfirmBox.classList.add('hidden')
  pollPairingRedeem(pairingId, secret)
}

els.modeToggleBtn.onclick = async () => {
  if ((state.device?.level ?? 1) < 3) {
    showToast('需要 L3 权限才能切换审批模式', 'error')
    return
  }
  try {
    const order = ['concurrent', 'companion', 'takeover']
    const idx = order.indexOf(state.approvalMode)
    const nextMode = order[(idx + 1) % order.length]
    const res = await api('/api/v1/mode', {
      method: 'POST',
      body: JSON.stringify({ mode: nextMode }),
    })
    state.approvalMode = res.mode
    renderModeChip()
  } catch (err) {
    showToast(`切换模式失败: ${err.message}`, 'error')
  }
}

els.approvalPrevBtn.onclick = () => cycleApproval(-1)
els.approvalNextBtn.onclick = () => cycleApproval(1)
function cycleApproval(delta) {
  const keys = Array.from(state.pendingApprovals.keys())
  if (keys.length <= 1) return
  const idx = keys.indexOf(state.activeApprovalId)
  state.activeApprovalId = keys[(idx + delta + keys.length) % keys.length]
  renderApprovalCard(true)
}

els.questionPrevBtn.onclick = () => cycleQuestion(-1)
els.questionNextBtn.onclick = () => cycleQuestion(1)
function cycleQuestion(delta) {
  const keys = Array.from(state.pendingQuestions.keys())
  if (keys.length <= 1) return
  const idx = keys.indexOf(state.activeQuestionId)
  state.activeQuestionId = keys[(idx + delta + keys.length) % keys.length]
  renderQuestionCard(true)
}

els.tabFollowup.onclick = () => {
  state.sendMode = 'followup'
  els.tabFollowup.classList.add('active')
  els.tabSteer.classList.remove('active')
}

els.tabSteer.onclick = () => {
  state.sendMode = 'steer'
  els.tabSteer.classList.add('active')
  els.tabFollowup.classList.remove('active')
}

for (const pill of document.querySelectorAll('.quick-pill[data-quick]')) {
  pill.onclick = () => {
    els.promptInput.value = pill.dataset.quick || ''
    autoResizeComposer()
    els.promptInput.focus()
  }
}

function autoResizeComposer() {
  els.promptInput.style.height = 'auto'
  els.promptInput.style.height = `${Math.min(120, Math.max(40, els.promptInput.scrollHeight))}px`
}

els.promptInput.addEventListener('input', autoResizeComposer)
els.promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    void sendPrompt()
  }
})

async function sendPrompt() {
  const text = els.promptInput.value.trim()
  if (!text || !state.activeSessionId || state.sendingPrompt) return
  state.sendingPrompt = true
  els.sendPromptBtn.disabled = true
  try {
    await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/${state.sendMode}`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    })
    els.promptInput.value = ''
    autoResizeComposer()
    void refreshActiveSessionState(state.activeSessionId)
  } catch (err) {
    showToast(`发送失败: ${err.message}`, 'error')
  } finally {
    state.sendingPrompt = false
    els.sendPromptBtn.disabled = false
  }
}

els.sendPromptBtn.onclick = () => void sendPrompt()

document.getElementById('cancelTurnBtn').onclick = async () => {
  if (!state.activeSessionId) return
  try {
    await api(`/api/v1/sessions/${encodeURIComponent(state.activeSessionId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ keepInbox: true }),
    })
    showToast('已请求中止当前轮', 'ok', 2000)
  } catch (err) {
    showToast(`中止失败: ${err.message}`, 'error')
  }
}

document.getElementById('allowOnceBtn').onclick = async () => {
  const id = els.approvalSheet.dataset.id
  if (!id) return
  try {
    await api(`/api/v1/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'allowed-once' }),
    })
    state.pendingApprovals.delete(id)
    if (state.activeApprovalId === id) {
      state.activeApprovalId = state.pendingApprovals.keys().next().value || null
    }
    renderApprovalCard(true)
    showToast('已批准执行', 'ok', 1800)
  } catch (err) {
    showToast(`审批提交失败: ${err.message}`, 'error')
  }
}

document.getElementById('rejectBtn').onclick = async () => {
  const id = els.approvalSheet.dataset.id
  if (!id) return
  const note = els.approvalNoteInput.value.trim()
  try {
    await api(`/api/v1/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'rejected', note }),
    })
    els.approvalNoteInput.value = ''
    state.pendingApprovals.delete(id)
    if (state.activeApprovalId === id) {
      state.activeApprovalId = state.pendingApprovals.keys().next().value || null
    }
    renderApprovalCard(true)
    showToast(note ? '已驳回并注入纠正指令' : '已拒绝执行', 'ok', 2000)
  } catch (err) {
    showToast(`驳回提交失败: ${err.message}`, 'error')
  }
}

els.submitQuestionBtn.onclick = async () => {
  const id = els.questionSheet.dataset.id
  const qItem = state.pendingQuestions.get(id)
  const draft = state.questionDrafts.get(id)
  if (!id || !qItem || !draft) return
  const answers = qItem.questions.map((q) => {
    const d = draft.get(q.id) || { selected: new Set(), custom: '' }
    const custom = d.custom.trim()
    return {
      id: q.id,
      selected: Array.from(d.selected),
      ...(custom ? { custom } : {}),
    }
  })
  try {
    await api(`/api/v1/questions/${encodeURIComponent(id)}/answer`, {
      method: 'POST',
      body: JSON.stringify({ answers }),
    })
    state.pendingQuestions.delete(id)
    state.questionDrafts.delete(id)
    if (state.activeQuestionId === id) {
      state.activeQuestionId = state.pendingQuestions.keys().next().value || null
    }
    renderQuestionCard(true)
    showToast('回答已提交', 'ok', 1800)
  } catch (err) {
    showToast(`提交回答失败: ${err.message}`, 'error')
  }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {})
}

initAppearance()
setupViewportResize()
setupDrawerSwipe()

checkHashPairing().then((handled) => {
  if (!handled) {
    if (state.token) bootAuthenticated()
    else els.pairingView.classList.remove('hidden')
  }
})
