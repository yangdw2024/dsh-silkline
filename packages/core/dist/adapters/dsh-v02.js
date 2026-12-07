import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deriveApprovalFacts } from '../approval/facts.js'

const ARGS_SCAN_WINDOW = 400

/**
 * DSH v0.2.x Anti-Corruption Layer (ACL)
 * Isolates all direct @deepseek-ai/cordis, dsh-agent, dsh-session-projection,
 * dsh-user-approval, dsh-user-questions, and typertGateway API touches.
 */
export function createDshV02Adapter(ctx, options = {}) {
  const maxEventsPerSession = options.maxEventsPerSession ?? 500
  const eventBuffers = new Map() // sessionId -> Array<{ seq, timestamp, type, data }>
  const toolCallCache = new Map() // `${sessionId}:${callId}` -> { toolName, args, summary, fact, factHighlight, command, timestamp }
  const subscribers = new Set() // Set<(envelope) => void>
  const disposers = []

  function getService(name) {
    try {
      if (typeof ctx?.get === 'function') {
        const svc = ctx.get(name)
        if (svc !== undefined && svc !== null) return svc
      }
      return ctx?.[name] ?? null
    } catch {
      return null
    }
  }

  function gatewayOf() {
    return getService('typertGateway')
  }

  function peerOf() {
    const conn = getService('connection')
    const peer = conn?.browserPeer
    return peer && typeof peer === 'object' ? peer : null
  }

  async function invokeGateway(namespace, method, args, signal) {
    const gw = gatewayOf()
    if (!gw || typeof gw.invoke !== 'function') return { error: 'gateway_unavailable' }
    const request = { namespace, method, args }
    if (signal) request.signal = signal
    const peer = peerOf()
    if (peer) request.peer = peer
    try {
      const value = await gw.invoke(request)
      return { value }
    } catch (error) {
      return { error: error?.message || String(error), code: error?.code }
    }
  }

  function emit(envelope) {
    for (const fn of subscribers) {
      try {
        fn(envelope)
      } catch {
        // Isolate subscriber errors per DSH projection error-scope rules
      }
    }
  }

  function ensureBuffer(sessionId) {
    let buf = eventBuffers.get(sessionId)
    if (!buf) {
      buf = []
      eventBuffers.set(sessionId, buf)
    }
    return buf
  }

  function cacheToolCall(sessionId, callId, toolName, args, timestamp = Date.now()) {
    if (!callId) return
    const parsedArgs = parseToolArgs(args) ?? args
    const facts = deriveApprovalFacts(toolName, parsedArgs)
    toolCallCache.set(`${sessionId}:${callId}`, {
      toolName: toolName ?? 'unknown',
      args: parsedArgs ?? {},
      summary: summarizeToolArgs(toolName, parsedArgs),
      fact: facts.fact,
      factHighlight: facts.highlight,
      command: facts.command,
      timestamp,
    })
  }

  function recordSessionEvent(sessionId, rawEvent) {
    const buf = ensureBuffer(sessionId)
    const seq =
      typeof rawEvent.seq === 'number'
        ? rawEvent.seq
        : buf.length > 0
          ? buf[buf.length - 1].seq + 1
          : 1
    const entry = {
      seq,
      sessionId,
      timestamp: rawEvent.timestamp ?? Date.now(),
      type: rawEvent.type ?? 'session/unknown',
      data: rawEvent.data ?? rawEvent,
    }
    if (!buf.some((e) => e.seq === entry.seq)) {
      buf.push(entry)
      if (buf.length > maxEventsPerSession) {
        buf.splice(0, buf.length - maxEventsPerSession)
      }
    }

    // Cache tool call arguments by callId because DSH ApprovalRequest intentionally omits arguments
    if (
      entry.type === 'tool/call' ||
      entry.type === 'tool_call' ||
      entry.type === 'assistant/tool_call'
    ) {
      const payload = entry.data?.message && typeof entry.data.message === 'object' ? entry.data.message : entry.data
      const callId =
        payload?.toolCallId ??
        payload?.callId ??
        payload?.id ??
        entry.data?.toolCallId ??
        entry.data?.callId ??
        entry.data?.source?.callId
      if (callId) {
        cacheToolCall(
          sessionId,
          callId,
          payload?.toolName ?? payload?.name ?? entry.data?.toolName ?? entry.data?.name ?? 'unknown',
          payload?.args ?? payload?.input ?? payload?.arguments ?? entry.data?.args ?? entry.data?.input ?? entry.data?.arguments ?? {},
          entry.timestamp
        )
      }
    }

    // Also inspect assistant/message blocks that embed tool_use or tool-call items
    const msgContent = entry.data?.content ?? entry.data?.message?.content
    if (entry.type === 'assistant/message' && Array.isArray(msgContent)) {
      for (const part of msgContent) {
        const embedId = part?.toolCallId ?? part?.callId ?? part?.id
        if ((part?.type === 'tool_use' || part?.type === 'tool-call') && embedId) {
          cacheToolCall(
            sessionId,
            embedId,
            part.name ?? part.toolName ?? 'tool',
            part.input ?? part.args ?? part.arguments ?? {},
            entry.timestamp
          )
        }
      }
    }

    emit({ kind: 'session.event', sessionId, event: entry })
    return entry
  }

  function subscribeEvent(eventName, handler, opts) {
    if (typeof ctx?.on !== 'function') return () => {}
    try {
      const off = opts ? ctx.on(eventName, handler, opts) : ctx.on(eventName, handler)
      if (typeof off === 'function') disposers.push(off)
      return typeof off === 'function' ? off : () => {}
    } catch {
      const off = ctx.on(eventName, handler)
      if (typeof off === 'function') disposers.push(off)
      return typeof off === 'function' ? off : () => {}
    }
  }

  // Subscribe to Cordis event bus: handle BOTH real DSH `(session, event)` and mock `(payload)` shapes
  if (typeof ctx?.on === 'function') {
    subscribeEvent(
      'session/event',
      (arg1, arg2) => {
        let sessionId = 'default'
        let rawEvent = arg1
        if (arg2 && typeof arg2 === 'object') {
          sessionId = arg1?.id ?? arg1?.header?.id ?? arg1?.sessionId ?? 'default'
          rawEvent = arg2
        } else if (arg1 && typeof arg1 === 'object') {
          sessionId = arg1?.sessionId ?? arg1?.session?.id ?? arg1?.agent?.session?.id ?? 'default'
          rawEvent = arg1?.event ?? arg1
        }
        const entry = recordSessionEvent(sessionId, rawEvent)

        if (entry.type === 'approval/decided') {
          emit({
            kind: 'approval.decided_audit',
            sessionId,
            requestId: entry.data?.requestId ?? entry.data?.id,
            callId: entry.data?.callId,
            outcome: entry.data?.outcome,
          })
        }
        if (entry.type === 'turn/end') {
          emit({
            kind: 'turn.ended',
            sessionId,
            outcome: entry.data?.outcome ?? { kind: 'completed' },
          })
        }
      },
      { global: true }
    )

    subscribeEvent(
      'agent/assistant-stream',
      (payload) => {
        const f = payload?.frame && typeof payload.frame === 'object' ? payload.frame : payload
        const sessionId =
          payload?.sessionId ??
          payload?.agent?.session?.id ??
          payload?.agent?.id ??
          f?.sessionId ??
          payload?.agentId ??
          'default'
        const chunkObj = f?.chunk && typeof f.chunk === 'object' ? f.chunk : null
        const chunkType = typeof chunkObj?.type === 'string' ? chunkObj.type : ''
        const rawFrameType = f?.phase ?? f?.type ?? 'chunk'
        const phase =
          rawFrameType === 'chunk' && chunkType
            ? chunkType.endsWith('-start') || chunkType === 'start'
              ? 'start'
              : chunkType.endsWith('-end') || chunkType === 'end'
                ? 'end'
                : 'chunk'
            : rawFrameType
        const isReasoning =
          chunkType.startsWith('reasoning') ||
          chunkType.startsWith('thinking') ||
          rawFrameType === 'reasoning' ||
          rawFrameType === 'thinking'
        const rawKind = f?.channel ?? f?.kind ?? (isReasoning ? 'thinking' : 'text')
        const delta =
          typeof f?.delta === 'string'
            ? f.delta
            : typeof chunkObj?.text === 'string'
              ? chunkObj.text
              : typeof chunkObj?.delta === 'string'
                ? chunkObj.delta
                : typeof f?.chunk === 'string'
                  ? f.chunk
                  : typeof f?.text === 'string'
                    ? f.text
                    : ''
        emit({
          kind: 'assistant.stream',
          sessionId,
          phase,
          channel: rawKind,
          turn: f?.turn ?? payload?.turn,
          step: f?.step ?? payload?.step,
          index: chunkObj?.index ?? f?.index ?? payload?.index ?? 0,
          delta,
        })
      },
      { global: true }
    )

    subscribeEvent(
      'agent/status',
      (ev) => {
        const sessionId =
          ev?.sessionId ?? ev?.agent?.session?.id ?? ev?.agent?.id ?? 'default'
        emit({
          kind: 'agent.status',
          sessionId,
          status: ev?.status ?? ev?.agent?.status ?? 'idle',
        })
      },
      { global: true }
    )
  }

  function normalizeProjectionUnits(raw) {
    if (Array.isArray(raw)) {
      return raw.map((u) =>
        u && typeof u === 'object' && 'val' in u && !('value' in u)
          ? { ...u, value: u.val }
          : u
      )
    }
    if (raw && typeof raw === 'object') {
      return Object.entries(raw).map(([key, value]) => ({ key, value }))
    }
    return []
  }

  function bindSessionProjections(projService) {
    if (!projService) return null
    // Supports real DSH 4-arg `(session, key, value, seq)`, 3-arg `(session, changes, seq)`,
    // and 1-arg `{ session, key, val, seq }` / `{ sessionId, asOfSeq, units }` signatures.
    const projHandler = (arg1, arg2, arg3, arg4) => {
      if (typeof arg2 === 'string') {
        const sessionId = arg1?.id ?? arg1?.header?.id ?? arg1?.sessionId ?? 'default'
        emit({
          kind: 'projection.changed',
          sessionId,
          asOfSeq: Number.isFinite(arg4) ? arg4 : arg1?.seq ?? 0,
          units: [{ key: arg2, value: arg3 }],
        })
        return
      }
      if (arg2 !== undefined) {
        const sessionId = arg1?.id ?? arg1?.header?.id ?? arg1?.sessionId ?? 'default'
        emit({
          kind: 'projection.changed',
          sessionId,
          asOfSeq: Number.isFinite(arg3) ? arg3 : arg1?.seq ?? 0,
          units: normalizeProjectionUnits(arg2),
        })
        return
      }
      const sessionId =
        arg1?.session?.id ?? arg1?.session?.header?.id ?? arg1?.sessionId ?? 'default'
      const units =
        typeof arg1?.key === 'string'
          ? [{ key: arg1.key, value: arg1.value ?? arg1.val }]
          : normalizeProjectionUnits(arg1?.units)
      emit({
        kind: 'projection.changed',
        sessionId,
        asOfSeq: Number.isFinite(arg1?.seq) ? arg1.seq : arg1?.asOfSeq ?? 0,
        units,
      })
    }
    if (typeof projService?.onChanged === 'function') {
      return projService.onChanged(projHandler)
    }
    if (typeof projService?.onEventChanged === 'function') {
      return projService.onEventChanged(projHandler)
    }
    return null
  }

  // Subscribe to sessionProjections via reactive ctx.inject when available
  if (typeof ctx?.inject === 'function') {
    const offInject = ctx.inject(['sessionProjections'], (projCtx) =>
      bindSessionProjections(projCtx?.sessionProjections ?? getService('sessionProjections'))
    )
    if (typeof offInject === 'function') disposers.push(offInject)
  } else {
    const offProj = bindSessionProjections(getService('sessionProjections'))
    if (typeof offProj === 'function') disposers.push(offProj)
  }

  function listAgents() {
    const agentsSvc = getService('agents')
    const rawList = agentsSvc?.list?.() ?? []
    const items = Array.isArray(rawList) ? rawList : Array.from(rawList)
    return items.map((agent) => formatAgentSummary(agent))
  }

  /**
   * Lists BOTH live agents (`ctx.agents`) AND dormant persisted sessions via `typertGateway` (`session/list`).
   */
  async function listAllSessions() {
    const live = listAgents()
    const byId = new Map(live.map((s) => [s.sessionId, s]))
    const res = await invokeGateway('session', 'list', { _request: {} })
    if (!res.error) {
      const rows = Array.isArray(res.value) ? res.value : res.value?.items ?? []
      for (const row of rows) {
        const sessionId = row?.sessionId ?? row?.id
        if (!sessionId || byId.has(sessionId)) continue
        byId.set(sessionId, {
          sessionId,
          title: row.title || `Session ${String(sessionId).slice(0, 8)}`,
          workspace: row.workspace || row.cwd || '',
          status: row.running ? 'working' : 'idle',
          model: row.model ?? null,
          asOfSeq: row.seq ?? row.lastSeq ?? 0,
          projectionValues: {},
          turnBoundary: null,
          dormant: true,
        })
      }
    }
    return Array.from(byId.values())
  }

  /**
   * Hydrates historical events for dormant sessions (or after hot reload) via `typertGateway` (`session/follow` + `session/page`).
   */
  async function loadSessionHistory(sessionId, sinceSeq = 0) {
    const local = getEventsSince(sessionId, sinceSeq)
    if (local.length > 0) return local

    const gw = gatewayOf()
    if (!gw || typeof gw.stream !== 'function' || typeof gw.invoke !== 'function') {
      return local
    }
    try {
      const address = { kind: 'session', sessionId }
      let throughSeq = -1
      const req = { namespace: 'session', method: 'follow', args: { request: { address, maxMessages: 1 } } }
      const peer = peerOf()
      if (peer) req.peer = peer
      const frames = await gw.stream(req)
      for await (const frame of frames) {
        if (frame?.type === 'snapshot' && Number.isSafeInteger(frame.cursor)) {
          throughSeq = frame.cursor
          break
        }
      }
      if (throughSeq < 0) return local
      const pageRes = await invokeGateway('session', 'page', {
        request: { address, throughSeq, maxMessages: 60 },
      })
      if (pageRes.error) return local
      const records = Array.isArray(pageRes.value?.records) ? pageRes.value.records : []
      for (const rec of records) {
        const ev = rec?.type === 'event' ? rec.event : rec
        if (ev && typeof ev === 'object') {
          recordSessionEvent(sessionId, ev)
        }
      }
      return getEventsSince(sessionId, sinceSeq)
    } catch {
      return local
    }
  }

  function getAgent(sessionId) {
    const agentsSvc = getService('agents')
    if (!agentsSvc) return undefined
    if (typeof agentsSvc.get === 'function') {
      const found = agentsSvc.get(sessionId)
      if (found) return found
    }
    const all = agentsSvc.list?.() ?? []
    for (const item of all) {
      const id = item?.session?.id ?? item?.id
      if (id === sessionId) return item
    }
    return undefined
  }

  function formatAgentSummary(agent) {
    const session = agent?.session ?? { id: agent?.id ?? 'default' }
    const sessionId = session.id ?? agent?.id ?? 'default'
    let projection = { asOfSeq: 0, values: {} }
    const projectionsSvc = getService('sessionProjections')
    if (typeof projectionsSvc?.snapshot === 'function') {
      try {
        projection = projectionsSvc.snapshot(session) ?? projection
      } catch {
        // Ignore inactive projection context
      }
    }
    let turnBoundary = null
    const agentsSvc = getService('agents')
    if (typeof agentsSvc?.turnBoundaryOf === 'function') {
      try {
        turnBoundary = agentsSvc.turnBoundaryOf(session)
      } catch {
        turnBoundary = null
      }
    }
    const modelInfo =
      typeof agent?.model?.current === 'function'
        ? agent.model.current()
        : agent?.options
          ? { provider: agent.options.provider, model: agent.options.model }
          : undefined

    const buf = eventBuffers.get(sessionId) ?? []
    const latestSeq = buf.length > 0 ? buf[buf.length - 1].seq : projection.asOfSeq ?? 0

    return {
      sessionId,
      title: session.title ?? agent?.title ?? `Session ${String(sessionId).slice(0, 8)}`,
      workspace: session.workspace ?? session.cwd ?? agent?.workspace ?? process.cwd(),
      status: agent?.status ?? 'idle',
      model: modelInfo ?? null,
      asOfSeq: Math.max(projection.asOfSeq ?? 0, latestSeq),
      projectionValues: projection.values ?? {},
      turnBoundary,
    }
  }

  function getEventsSince(sessionId, sinceSeq = 0) {
    const buf = eventBuffers.get(sessionId) ?? []
    return buf.filter((e) => e.seq > sinceSeq)
  }

  /**
   * Resolves tool arguments for `callId`: checks live cache first, then falls back
   * to backwards scan of up to 400 committed events on `session.eventAt` / `session.snapshotEvents`.
   */
  function resolveToolCallArgs(sessionId, callId, sessionObj = null) {
    if (!callId) return null
    const cached = toolCallCache.get(`${sessionId}:${callId}`)
    if (cached) return cached

    const session = sessionObj || getAgent(sessionId)?.session
    const scanned = scanSessionLogForToolArgs(session, callId)
    if (scanned) {
      cacheToolCall(sessionId, callId, scanned.toolName, scanned.args, Date.now())
      return toolCallCache.get(`${sessionId}:${callId}`) ?? null
    }
    return null
  }

  function registerApprovalAnswerer(handler) {
    return subscribeEvent(
      'approval/request',
      function (req, next) {
        const scopedAgent = req?.agent ?? this?.agent ?? this
        return handler(req, next, scopedAgent)
      },
      { prepend: true, global: true }
    )
  }

  function registerQuestionAnswerer(handler) {
    return subscribeEvent(
      'user-questions/request',
      function (req, next) {
        const scopedAgent = req?.agent ?? this?.agent ?? this
        return handler(req, next, scopedAgent)
      },
      { prepend: true, global: true }
    )
  }

  /**
   * Dismisses the Desktop WebUI card when Mobile/IM wins the concurrent race,
   * using `typertGateway.pendingRemoteEvents` & `cancelRemoteEvent`.
   */
  function cancelForwardedRequests(requestRef, reasonText = 'Handled remotely via DSH Silkline') {
    if (!requestRef) return 0
    const gw = gatewayOf()
    const pending = gw?.pendingRemoteEvents
    if (!pending || typeof pending.values !== 'function' || typeof gw.cancelRemoteEvent !== 'function') {
      return 0
    }
    let cancelled = 0
    const err = new Error(reasonText)
    for (const item of [...pending.values()]) {
      if (!item || !item.source || item.source.request !== requestRef) continue
      try {
        gw.cancelRemoteEvent(item, err)
        cancelled += 1
      } catch {
        // Already settled
      }
    }
    return cancelled
  }

  async function sendFollowup(sessionId, text) {
    const agent = getAgent(sessionId)
    if (agent && typeof agent.followup === 'function') {
      await agent.followup({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      })
      return { ok: true, mode: 'followup', sessionId }
    }
    const gwRes = await invokeGateway('session', 'prompt', {
      request: {
        sessionId,
        content: [{ type: 'text', text }],
        mode: 'queue',
        requestId: `silk-followup-${crypto.randomUUID()}`,
      },
    })
    if (!gwRes.error) return { ok: true, mode: 'followup', sessionId, via: 'gateway' }
    throw new Error(`Live agent not found or followup unsupported for session "${sessionId}"`)
  }

  async function sendSteer(sessionId, text) {
    const agent = getAgent(sessionId)
    if (agent && typeof agent.steer === 'function') {
      await agent.steer({
        content: [{ type: 'text', text }],
        source: { kind: 'dsh-silkline' },
      })
      return { ok: true, mode: 'steer', sessionId }
    }
    const gwRes = await invokeGateway('session', 'prompt', {
      request: {
        sessionId,
        content: [{ type: 'text', text }],
        mode: 'steer',
        requestId: `silk-steer-${crypto.randomUUID()}`,
      },
    })
    if (!gwRes.error) return { ok: true, mode: 'steer', sessionId, via: 'gateway' }
    throw new Error(`Live agent not found or steer unsupported for session "${sessionId}"`)
  }

  async function cancelTurn(sessionId, keepInbox = true) {
    const agent = getAgent(sessionId)
    if (agent && typeof agent.cancel === 'function') {
      await agent.cancel({ kind: 'user' }, { keepInbox })
      return { ok: true, sessionId, keepInbox }
    }
    const gwRes = await invokeGateway('session', 'cancel', { request: { sessionId } })
    if (!gwRes.error) return { ok: true, sessionId, keepInbox, via: 'gateway' }
    throw new Error(`Live agent not found or cancel unsupported for session "${sessionId}"`)
  }

  /**
   * Read-only git status + unified diff strictly scoped to the session's workspace directory.
   */
  async function getSessionChanges(sessionId) {
    let workspace = ''
    const agent = getAgent(sessionId)
    if (agent) {
      workspace = agent.session?.workspace ?? agent.session?.cwd ?? agent.workspace ?? ''
    }
    if (!workspace) {
      const all = await listAllSessions()
      const hit = all.find((s) => s.sessionId === sessionId)
      workspace = hit?.workspace || ''
    }
    if (!workspace || !fs.existsSync(workspace)) {
      return { ok: true, sessionId, workspace: workspace || '', isGitRepo: false, files: [], diff: '', truncated: false }
    }
    let stat
    try {
      stat = fs.statSync(workspace)
    } catch {
      return { ok: true, sessionId, workspace, isGitRepo: false, files: [], diff: '', truncated: false }
    }
    if (!stat.isDirectory()) {
      return { ok: true, sessionId, workspace, isGitRepo: false, files: [], diff: '', truncated: false }
    }

    const statusOut = await runGit(workspace, ['status', '--porcelain=v1', '-uall'])
    if (statusOut === null) {
      return { ok: true, sessionId, workspace, isGitRepo: false, files: [], diff: '', truncated: false }
    }

    const files = statusOut
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 120)
      .map((line) => ({
        status: line.slice(0, 2).trim() || 'M',
        path: line.slice(3).trim(),
      }))

    const unstaged = (await runGit(workspace, ['diff', '--no-color', '--unified=3'])) || ''
    const staged = (await runGit(workspace, ['diff', '--cached', '--no-color', '--unified=3'])) || ''
    let combined = [staged ? `# Staged\n${staged}` : '', unstaged ? `# Working Tree\n${unstaged}` : '']
      .filter(Boolean)
      .join('\n')

    const MAX_DIFF_CHARS = 48_000
    let truncated = false
    if (combined.length > MAX_DIFF_CHARS) {
      combined = `${combined.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated)`
      truncated = true
    }

    return {
      ok: true,
      sessionId,
      workspace,
      isGitRepo: true,
      files,
      diff: combined,
      truncated,
    }
  }

  /**
   * Lists available models and permission presets from real DSH 0.2.2-rc.3 services (`sessionController.modelCatalog` / `permissionPresets.catalog`) or gateway.
   */
  async function listModels() {
    const models = []
    const seen = new Set()
    const pushModel = (provider, model, label, efforts) => {
      if (!provider || !model) return
      const key = `${provider}/${model}`
      if (seen.has(key)) return
      seen.add(key)
      models.push({
        provider,
        model,
        label: label || key,
        ...(Array.isArray(efforts) && efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      })
    }

    let catalog = null
    const sessionCtrl = getService('sessionController')
    if (sessionCtrl && typeof sessionCtrl.modelCatalog === 'function') {
      try {
        catalog = await sessionCtrl.modelCatalog()
      } catch {
        catalog = null
      }
    }
    if (!catalog) {
      const gwRes = await invokeGateway('session', 'modelCatalog', {})
      if (!gwRes.error && gwRes.value) catalog = gwRes.value
    }

    if (catalog && Array.isArray(catalog.groups)) {
      for (const grp of catalog.groups) {
        const provider = grp?.id
        for (const m of grp?.models || []) {
          const efforts = Array.isArray(m?.reasoning?.efforts)
            ? m.reasoning.efforts.map((e) => e?.id).filter(Boolean)
            : []
          pushModel(provider, m?.id, `${grp?.name || provider} · ${m?.name || m?.id}`, efforts)
        }
      }
    }

    if (models.length === 0) {
      for (const a of listAgents()) {
        if (a.model?.provider && a.model?.model) {
          pushModel(a.model.provider, a.model.model, `${a.model.provider}/${a.model.model}`)
        }
      }
    }

    let permissionPresets = [
      { value: 'read-only', name: 'Read-only' },
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'danger-full-access', name: 'Full access' },
    ]
    const permSvc = getService('permissionPresets')
    if (permSvc && typeof permSvc.catalog === 'function') {
      try {
        const cat = await permSvc.catalog()
        if (Array.isArray(cat?.options) && cat.options.length > 0) {
          permissionPresets = cat.options
            .map((p) => ({
              value: String(p.value),
              name: String(p.name || p.value),
              ...(p.description ? { description: String(p.description) } : {}),
            }))
            .filter((p) => p.value)
        } else if (Array.isArray(cat) && cat.length > 0) {
          permissionPresets = cat
            .map((p) => (typeof p === 'string' ? { value: p, name: p } : { value: p.value || p.id, name: p.name || p.value || p.id }))
            .filter((p) => p.value)
        }
      } catch {
        // Keep defaults
      }
    }
    return {
      defaultModel: catalog?.default || null,
      models,
      permissionPresets,
    }
  }

  async function setSessionModel(sessionId, { provider, model, reasoningEffort } = {}) {
    if (!model) throw new Error('model_required')
    const agent = getAgent(sessionId)
    if (agent?.model && typeof agent.model.select === 'function') {
      await agent.model.select({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
      return { ok: true, sessionId, provider, model, reasoningEffort: reasoningEffort || null }
    }
    const sessionCtrl = getService('sessionController')
    if (sessionCtrl && typeof sessionCtrl.selectModel === 'function') {
      const res = await sessionCtrl.selectModel({
        sessionId,
        provider,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      })
      return { ok: true, sessionId, ...(res?.selected || { provider, model, reasoningEffort: reasoningEffort || null }) }
    }
    const gwRes = await invokeGateway('session', 'selectModel', {
      request: { sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
    })
    if (!gwRes.error) {
      return { ok: true, sessionId, provider, model, reasoningEffort: reasoningEffort || null, via: 'gateway' }
    }
    throw new Error(gwRes.error || `Model switch unsupported for session "${sessionId}"`)
  }

  async function setSessionPermission(sessionId, permission) {
    if (!permission) throw new Error('permission_required')
    const permSvc = getService('permissionPresets')
    let agent = getAgent(sessionId)
    if (!agent) {
      const sessionCtrl = getService('sessionController')
      if (sessionCtrl && typeof sessionCtrl.resolveAgent === 'function') {
        try {
          const resolved = await sessionCtrl.resolveAgent(sessionId)
          agent = resolved?.agent || resolved
        } catch {
          // Ignore
        }
      }
    }
    if (permSvc && typeof permSvc.set === 'function' && agent?.session) {
      permSvc.set(agent.session, permission)
      return { ok: true, sessionId, permission }
    }
    if (agent && typeof agent.setPermission === 'function') {
      await agent.setPermission(permission)
      return { ok: true, sessionId, permission }
    }
    throw new Error(`Permission switch unsupported for session "${sessionId}"`)
  }

  function isAllowedSessionCwd(candidatePath) {
    let realTarget
    try {
      realTarget = fs.realpathSync(candidatePath)
      if (!fs.statSync(realTarget).isDirectory()) return false
    } catch {
      return false
    }
    const allowedRoots = new Set([os.homedir(), os.tmpdir(), process.cwd()])
    const wdSvc = getService('workingDirectory')
    if (wdSvc?.defaultDirectory) allowedRoots.add(wdSvc.defaultDirectory)
    for (const ag of listAgents()) {
      if (ag.workspace) allowedRoots.add(ag.workspace)
    }
    for (const root of allowedRoots) {
      try {
        const realRoot = fs.realpathSync(root)
        const rel = path.relative(realRoot, realTarget)
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
          return true
        }
      } catch {
        // ignore invalid root
      }
    }
    return false
  }

  async function createSession({ workspace, cwd, workspaceId, agentPreset, title } = {}) {
    let cleanCwd = process.cwd()
    if (!workspaceId && (cwd || workspace)) {
      const proposed = path.resolve(String(cwd || workspace))
      if (!isAllowedSessionCwd(proposed)) {
        throw new Error('cwd_outside_allowed_roots')
      }
      cleanCwd = fs.realpathSync(proposed)
    }
    const sessionCtrl = getService('sessionController')
    if (sessionCtrl && typeof sessionCtrl.create === 'function') {
      const created = await sessionCtrl.create({
        ...(workspaceId ? { workspaceId } : { cwd: cleanCwd }),
        ...(agentPreset ? { agentPreset } : {}),
      })
      const sid = created?.sessionId
      if (sid && title && typeof sessionCtrl.rename === 'function') {
        await sessionCtrl.rename({ sessionId: sid, title: String(title).slice(0, 120) }).catch(() => {})
      }
      return {
        ok: true,
        session: {
          sessionId: sid,
          title: title || `Session ${String(sid).slice(0, 8)}`,
          workspace: cleanCwd,
          status: 'idle',
          asOfSeq: 0,
        },
      }
    }
    const agentsSvc = getService('agents')
    if (agentsSvc && typeof agentsSvc.create === 'function') {
      const created = await agentsSvc.create({
        workspace: cleanCwd,
        ...(title ? { title: String(title).slice(0, 120) } : {}),
        ...(agentPreset ? { agentPreset } : {}),
      })
      return { ok: true, session: formatAgentSummary(created) }
    }
    const gwRes = await invokeGateway('session', 'create', {
      request: {
        ...(workspaceId ? { workspaceId } : { cwd: cleanCwd }),
        ...(agentPreset ? { agentPreset } : {}),
      },
    })
    if (!gwRes.error && gwRes.value) {
      const sid = gwRes.value.sessionId ?? gwRes.value.id ?? 'new_session'
      if (title) {
        await invokeGateway('session', 'rename', {
          request: { sessionId: sid, title: String(title).slice(0, 120) },
        }).catch(() => {})
      }
      return {
        ok: true,
        session: {
          sessionId: sid,
          title: title || `Session ${String(sid).slice(0, 8)}`,
          workspace: cleanCwd,
          status: 'idle',
          asOfSeq: 0,
        },
        via: 'gateway',
      }
    }
    throw new Error(gwRes.error || 'session_create_unsupported')
  }

  async function searchSessions(query) {
    const q = String(query || '').trim()
    if (!q) return { items: [], hasMore: false }
    const gwRes = await invokeGateway('session', 'search', { request: { query: q } })
    if (!gwRes.error && gwRes.value && Array.isArray(gwRes.value.items)) {
      return gwRes.value
    }
    const lower = q.toLowerCase()
    const all = await listAllSessions()
    const items = all
      .filter((s) => `${s.title || ''} ${s.workspace || ''} ${s.sessionId}`.toLowerCase().includes(lower))
      .slice(0, 30)
      .map((s) => ({ sessionId: s.sessionId, snippet: s.title || s.sessionId }))
    return { items, hasMore: false }
  }

  async function getSessionState(sessionId) {
    const gwRes = await invokeGateway('session', 'state', { request: { sessionId } })
    if (!gwRes.error && gwRes.value) {
      return gwRes.value
    }
    const agent = getAgent(sessionId)
    const queue = []
    if (agent?.inbox) {
      for (const item of agent.inbox.nextTurn || []) {
        queue.push({ id: item.id, placement: 'queued', content: item.content || [] })
      }
      for (const item of agent.inbox.nextStep || []) {
        queue.push({ id: item.id, placement: 'steering', content: item.content || [] })
      }
    }
    return {
      cursor: agent?.session?.seq ?? 0,
      active: Boolean(agent),
      running: agent?.status === 'running' || agent?.status === 'working',
      queue,
      pendingInput: [],
    }
  }

  async function updateQueue(sessionId, { itemId, action }) {
    if (!itemId || !action?.kind) throw new Error('invalid_queue_mutation')
    const gwRes = await invokeGateway('session', 'updateQueue', {
      request: { sessionId, itemId, action },
    })
    if (!gwRes.error) {
      return { ok: true, sessionId, itemId, action: action.kind, via: 'gateway' }
    }
    const agent = getAgent(sessionId)
    if (agent?.inbox) {
      if (action.kind === 'remove' && typeof agent.inbox.remove === 'function') {
        const ok = agent.inbox.remove(itemId)
        if (ok) return { ok: true, sessionId, itemId, action: 'remove' }
      }
      if (action.kind === 'edit' && typeof agent.inbox.replace === 'function' && Array.isArray(action.content)) {
        const ok = agent.inbox.replace(itemId, { role: 'user', content: action.content, source: { kind: 'user' } })
        if (ok) return { ok: true, sessionId, itemId, action: 'edit' }
      }
      if (action.kind === 'steer' && typeof agent.inbox.remove === 'function') {
        const found = (agent.inbox.nextTurn || []).find((m) => m.id === itemId)
        if (found && agent.inbox.remove(itemId) && typeof agent.steer === 'function') {
          await agent.steer(found)
          return { ok: true, sessionId, itemId, action: 'steer' }
        }
      }
    }
    throw new Error(gwRes.error || 'queue_mutation_unsupported')
  }

  function subscribe(listener) {
    subscribers.add(listener)
    return () => subscribers.delete(listener)
  }

  function dispose() {
    while (disposers.length > 0) {
      const fn = disposers.pop()
      try {
        fn()
      } catch {
        // Ignore cleanup errors
      }
    }
    subscribers.clear()
  }

  return {
    getService,
    listAgents,
    listAllSessions,
    loadSessionHistory,
    getAgent,
    formatAgentSummary,
    getEventsSince,
    recordSessionEvent,
    resolveToolCallArgs,
    registerApprovalAnswerer,
    registerQuestionAnswerer,
    cancelForwardedRequests,
    sendFollowup,
    sendSteer,
    cancelTurn,
    getSessionChanges,
    listModels,
    setSessionModel,
    setSessionPermission,
    createSession,
    searchSessions,
    getSessionState,
    updateQueue,
    subscribe,
    dispose,
  }
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 4000, maxBuffer: 512 * 1024 }, (err, stdout) => {
      if (err) return resolve(null)
      resolve(String(stdout || ''))
    })
  })
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function argsFromCommittedEvent(ev, callId) {
  if (!ev || typeof ev !== 'object') return null
  const data = ev.data && typeof ev.data === 'object' ? ev.data : ev
  if (typeof data.callId === 'string' && data.callId === callId) {
    const raw = data.arguments ?? data.args ?? data.input
    const parsed = parseToolArgs(raw)
    if (parsed) return { toolName: data.toolName ?? data.name ?? 'tool', args: parsed }
  }
  const msg = data.message || ev.message || (data.content ? data : null)
  const content = Array.isArray(msg?.content) ? msg.content : Array.isArray(data.content) ? data.content : null
  if (content) {
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type !== 'tool-call' && block.type !== 'tool_use') continue
      if (String(block.id ?? '') === callId) {
        const parsed = parseToolArgs(block.arguments ?? block.input ?? block.args)
        if (parsed) return { toolName: block.name ?? 'tool', args: parsed }
      }
    }
  }
  return null
}

function scanSessionLogForToolArgs(session, callId) {
  if (!session || typeof session !== 'object' || !callId) return null
  const id = String(callId)
  const seqNow =
    typeof session.seq === 'number'
      ? session.seq
      : typeof session.header?.seq === 'number'
        ? session.header.seq
        : NaN
  if (!Number.isFinite(seqNow)) return null
  const from = Math.max(0, seqNow - ARGS_SCAN_WINDOW)
  if (typeof session.eventAt === 'function') {
    try {
      for (let i = seqNow; i >= from; i--) {
        const hit = argsFromCommittedEvent(session.eventAt(i), id)
        if (hit) return hit
      }
    } catch {
      // Fallback to snapshotEvents
    }
  }
  if (typeof session.snapshotEvents === 'function') {
    try {
      const list = session.snapshotEvents(from, seqNow)
      if (Array.isArray(list)) {
        for (let i = list.length - 1; i >= 0; i--) {
          const hit = argsFromCommittedEvent(list[i], id)
          if (hit) return hit
        }
      }
    } catch {
      // Ignore
    }
  }
  return null
}

function summarizeToolArgs(toolName = '', args = {}) {
  if (!args || typeof args !== 'object') return String(args ?? '')
  if (typeof args.command === 'string') return args.command
  if (typeof args.cmd === 'string') return args.cmd
  if (typeof args.path === 'string') return `${toolName || 'file'}: ${args.path}`
  if (typeof args.file_path === 'string') return `${toolName || 'file'}: ${args.file_path}`
  try {
    const raw = JSON.stringify(args)
    return raw.length > 220 ? `${raw.slice(0, 217)}...` : raw
  } catch {
    return '[unserializable args]'
  }
}
