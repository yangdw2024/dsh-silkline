import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import * as CorePlugin from '../packages/core/dist/index.js'
import * as ChannelImPlugin from '../packages/channel-im/dist/index.js'
import { apply as applyIm } from '../packages/channel-im/dist/index.js'
import { apply as applySilkline } from '../packages/core/dist/index.js'
import {
  buildHttpAad,
  buildSseAad,
  createE2eeSessionManager,
  deriveSilklineKeys,
  generateDeviceKey,
  openEnvelope,
  sealEnvelope,
} from '../packages/core/dist/security/e2ee.js'
import { renderQrSvg } from '../packages/core/dist/security/qr.js'

/**
 * Realistic Mock Cordis + DSH 0.2.x Kernel
 * Simulates event bus, waterfall `approval/request`, `sessionProjections`,
 * `agents` registry (`followup`, `steer`, `cancel`), and `ctx.effect()` teardown.
 */
function createMockDshKernel() {
  const listeners = new Map()
  const effects = []
  const followupCalls = []
  const steerCalls = []
  const cancelCalls = []
  const registeredWebRoutes = []
  let hostUiFallbackCount = 0

  const mockSession = {
    id: 'sess_alpha',
    title: 'Refactor Auth Module',
    workspace: '/workspace/app',
  }

  const mockAgent = {
    id: 'sess_alpha',
    session: mockSession,
    status: 'working',
    model: {
      current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    async followup(msg) {
      followupCalls.push(msg)
    },
    async steer(msg) {
      steerCalls.push(msg)
    },
    async cancel(cause, opts) {
      cancelCalls.push({ cause, opts })
      mockAgent.status = 'idle'
    },
  }

  const ctx = {
    sessionProjections: {
      snapshot() {
        return {
          asOfSeq: 2,
          values: { todos: [{ text: 'Update middleware', done: false }], permissions: 'ask' },
        }
      },
      onEventChanged(fn) {
        return ctx.on('projection/changed', fn)
      },
    },
    agents: {
      list: () => [mockAgent],
      get: (id) => (id === 'sess_alpha' ? mockAgent : undefined),
      turnBoundaryOf: () => ({ turn: 1, step: 2, open: true }),
    },
    webServer: {
      register(route) {
        registeredWebRoutes.push(route)
        return () => {}
      },
    },
    get(serviceName) {
      return ctx[serviceName] ?? null
    },
    inject(_services, cb) {
      if (typeof cb === 'function') cb(ctx)
      return () => {}
    },
    provide(serviceName, instance) {
      ctx[serviceName] = instance
    },
    on(eventName, handler) {
      let arr = listeners.get(eventName)
      if (!arr) {
        arr = []
        listeners.set(eventName, arr)
      }
      arr.push(handler)
      return () => {
        const idx = arr.indexOf(handler)
        if (idx >= 0) arr.splice(idx, 1)
      }
    },
    emit(eventName, payload) {
      for (const fn of listeners.get(eventName) || []) {
        fn(payload)
      }
    },
    async dispatchApprovalWaterfall(req) {
      const chain = [...(listeners.get('approval/request') || [])]
      const runAt = async (idx) => {
        if (idx >= chain.length) {
          hostUiFallbackCount += 1
          return 'allowed-once'
        }
        const fn = chain[idx]
        return fn.call(req.agent, req, () => runAt(idx + 1))
      }
      return runAt(0)
    },
    effect(setup) {
      const cleanup = setup()
      if (typeof cleanup === 'function') effects.push(cleanup)
    },
    async disposeAll() {
      while (effects.length > 0) {
        const cleanup = effects.pop()
        await cleanup()
      }
    },
  }

  return {
    ctx,
    mockAgent,
    followupCalls,
    steerCalls,
    cancelCalls,
    registeredWebRoutes,
    getHostUiFallbackCount: () => hostUiFallbackCount,
  }
}

async function hostReq(kernel, subpath, { method = 'GET', body, headers = {} } = {}) {
  const route = kernel.registeredWebRoutes.find((r) => r.path === '/api/silkline/host')
  assert.ok(route, 'Host control route /api/silkline/host must be registered on DSH webServer')
  const raw = body !== undefined ? JSON.stringify(body) : ''
  const req = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : [])
  req.method = method
  req.url = `/api/silkline/host${subpath}`
  req.headers = { 'content-type': 'application/json', ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) }
  req.destroy = () => {}

  return new Promise((resolve) => {
    let status = 200
    const resHeaders = {}
    const chunks = []
    const res = {
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v
      },
      writeHead(code, hdrs = {}) {
        status = code
        for (const [k, v] of Object.entries(hdrs)) resHeaders[k.toLowerCase()] = v
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
        const text = Buffer.concat(chunks).toString('utf8')
        let data = {}
        try {
          data = text ? JSON.parse(text) : {}
        } catch {
          data = {}
        }
        resolve({ status, data, headers: resHeaders })
      },
    }
    Promise.resolve(route.handler(req, res)).catch((err) => {
      resolve({ status: 500, data: { error: err?.message || 'handler_error' }, headers: resHeaders })
    })
  })
}

async function jsonReq(baseUrl, pathname, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await resp.json().catch(() => ({}))
  return { status: resp.status, data }
}

test('E2E 1: Zero-Trust Pairing (Headless OTP + Single-Use Redeem), SHA-256 Storage & L1-L3 RBAC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-1-'))
  const kernel = createMockDshKernel()
  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'takeover',
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  try {
    // 1. Mobile requests pairing (does NOT leak OTP over network)
    const reqPair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Observer Pad', level: 1 },
    })
    assert.equal(reqPair.status, 201)
    assert.equal(reqPair.data.otp, undefined, 'OTP must never be leaked to remote requester')

    // 2. Pending before host confirms
    const beforeConfirm = await jsonReq(baseUrl, '/api/v1/pair/redeem', {
      method: 'POST',
      body: { pairingId: reqPair.data.pairingId, secret: reqPair.data.secret },
    })
    assert.equal(beforeConfirm.status, 200)
    assert.equal(beforeConfirm.data.pending, true)

    // 3. Host confirms via DSH webServer control route using pending OTP
    const hostList = await hostReq(kernel, '/pairings')
    assert.equal(hostList.data.pairings.length, 1)
    const otp = hostList.data.pairings[0].otp

    const confirmRes = await hostReq(kernel, '/pairings/confirm', {
      method: 'POST',
      body: { otp, level: 1 },
    })
    assert.equal(confirmRes.status, 200)
    assert.equal(confirmRes.data.ok, true)

    // 4. Mobile redeems token ONCE; second redeem fails (single-use ticket)
    const redeem1 = await jsonReq(baseUrl, '/api/v1/pair/redeem', {
      method: 'POST',
      body: { pairingId: reqPair.data.pairingId, secret: reqPair.data.secret },
    })
    assert.equal(redeem1.status, 200)
    assert.ok(redeem1.data.token.startsWith('silk_'))
    const l1Token = redeem1.data.token

    const redeem2 = await jsonReq(baseUrl, '/api/v1/pair/redeem', {
      method: 'POST',
      body: { pairingId: reqPair.data.pairingId, secret: reqPair.data.secret },
    })
    assert.equal(redeem2.status, 409, 'Single-use ticket must reject replay redemption')

    // 5. Verify disk file stores ONLY SHA-256 hash, never plaintext token
    const rawDisk = fs.readFileSync(path.join(tmpDir, 'devices.json'), 'utf8')
    assert.ok(!rawDisk.includes(l1Token), 'Plaintext token must NEVER be persisted on disk')

    // 6. L1 can read sessions, but is blocked from L2 steer & L3 mode toggle
    const sessionsRes = await jsonReq(baseUrl, '/api/v1/sessions', { token: l1Token })
    assert.equal(sessionsRes.status, 200)
    assert.equal(sessionsRes.data.sessions[0].sessionId, 'sess_alpha')

    const l1Steer = await jsonReq(baseUrl, '/api/v1/sessions/sess_alpha/steer', {
      method: 'POST',
      token: l1Token,
      body: { text: 'Try steering with L1' },
    })
    assert.equal(l1Steer.status, 403)

    const l1Mode = await jsonReq(baseUrl, '/api/v1/mode', {
      method: 'POST',
      token: l1Token,
      body: { mode: 'companion' },
    })
    assert.equal(l1Mode.status, 403)

    // 7. Revoke device immediately invalidates token
    await hostReq(kernel, '/devices/revoke', {
      method: 'POST',
      body: { deviceId: redeem1.data.deviceId },
    })
    const afterRevoke = await jsonReq(baseUrl, '/api/v1/sessions', { token: l1Token })
    assert.equal(afterRevoke.status, 401)
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 2: callId Tool-Arg Correlation, Takeover Approval, Atomic Reject+Steer & IM Callbacks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-2-'))
  const kernel = createMockDshKernel()
  const imPayloads = []

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'takeover',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  const imController = applyIm(kernel.ctx, {
    bark: { enabled: true, serverUrl: 'https://bark.mock', deviceKey: 'devkey' },
    telegram: { enabled: true, botToken: 'tg_tok', chatId: '9988' },
    feishu: { enabled: true, webhookUrl: 'https://feishu.mock/hook', signingSecret: 'sec_123' },
    fetchImpl: async (url, opts) => {
      imPayloads.push({ url, body: JSON.parse(opts.body) })
      return {
        ok: true,
        async json() {
          return { ok: true, result: { message_id: 42 } }
        },
      }
    },
  })

  try {
    // Pair an L3 device
    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Owner iPhone', level: 3 },
    })
    const redeemed = await jsonReq(baseUrl, '/api/v1/pair/redeem', {
      method: 'POST',
      body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
    })
    const l3Token = redeemed.data.token

    // 1. Stream a tool_call event FIRST (DSH streams tool args before approval/request)
    kernel.ctx.emit('session/event', {
      sessionId: 'sess_alpha',
      event: {
        seq: 1,
        type: 'tool/call',
        data: {
          callId: 'call_rm_01',
          toolName: 'bash',
          args: { command: 'rm -rf ./dist && pnpm build' },
        },
      },
    })

    // 2. Dispatch DSH `approval/request` WITHOUT tool arguments (authentic DSH contract!)
    const outcomePromise = kernel.ctx.dispatchApprovalWaterfall({
      agent: kernel.mockAgent,
      toolName: 'bash',
      callId: 'call_rm_01',
      reason: 'Destructive shell command detected',
    })

    await new Promise((r) => setTimeout(r, 40))

    // Verify enriched arguments in pending approval & IM notifications
    const pendingRes = await jsonReq(baseUrl, '/api/v1/approvals', { token: l3Token })
    assert.equal(pendingRes.data.approvals.length, 1)
    const apr = pendingRes.data.approvals[0]
    assert.equal(apr.argsSummary, 'rm -rf ./dist && pnpm build')
    assert.equal(imPayloads.length, 3, 'Bark + Telegram + Feishu must all receive enriched push')

    // 3. Test Atomic "Reject + Steer Note" from Mobile L3 Client
    const decideRes = await jsonReq(baseUrl, `/api/v1/approvals/${apr.id}/decide`, {
      method: 'POST',
      token: l3Token,
      body: {
        decision: 'rejected',
        note: '不要删除 dist 目录，请直接执行增量构建 pnpm build --incremental',
      },
    })
    assert.equal(decideRes.status, 200)
    assert.equal(decideRes.data.steered, true)

    const waterfallOutcome = await outcomePromise
    assert.equal(waterfallOutcome, 'rejected')
    assert.equal(kernel.steerCalls.length, 1)
    assert.match(kernel.steerCalls[0].content[0].text, /增量构建/)

    // Verify Telegram withdrawal edit was sent automatically
    assert.ok(
      imPayloads.some((p) => p.url.includes('editMessageText')),
      'Telegram approval card must auto-update upon decision withdrawal'
    )

    // 4. Test Telegram inline button callback (`silkline:allow:<id>`)
    const secondOutcomePromise = kernel.ctx.dispatchApprovalWaterfall({
      agent: kernel.mockAgent,
      toolName: 'bash',
      callId: 'call_rm_01',
      reason: 'Retry incremental build',
    })
    await new Promise((r) => setTimeout(r, 30))
    const secondApr = (await jsonReq(baseUrl, '/api/v1/approvals', { token: l3Token })).data
      .approvals[0]

    const tgCallback = await imController.handleTelegramUpdate({
      callback_query: {
        data: `silkline:allow:${secondApr.id}`,
        from: { username: 'alice' },
        message: { chat: { id: '9988' } },
      },
    })
    assert.equal(tgCallback.handled, true)
    assert.equal(await secondOutcomePromise, 'allowed-once')
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 3: Companion Mode Pass-Through, AbortSignal Cancellation & SSE sinceSeq Cursor Replay', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-3-'))
  const kernel = createMockDshKernel()

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'companion',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  try {
    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Mobile', level: 3 },
    })
    const { token } = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
      })
    ).data

    // 1. In `companion` mode, waterfall delegates immediately via `next()` to Host UI
    const companionOutcome = await kernel.ctx.dispatchApprovalWaterfall({
      agent: kernel.mockAgent,
      toolName: 'write_file',
      reason: 'Write config',
    })
    assert.equal(companionOutcome, 'allowed-once')
    assert.equal(kernel.getHostUiFallbackCount(), 1, 'Host UI must receive approval in companion mode')

    // 2. Switch to `takeover` and verify AbortSignal immediately resolves `'cancelled'`
    await jsonReq(baseUrl, '/api/v1/mode', {
      method: 'POST',
      token,
      body: { mode: 'takeover' },
    })
    const abortCtrl = new AbortController()
    const abortedPromise = kernel.ctx.dispatchApprovalWaterfall({
      agent: kernel.mockAgent,
      toolName: 'bash',
      reason: 'Long step',
      signal: abortCtrl.signal,
    })
    await new Promise((r) => setTimeout(r, 20))
    abortCtrl.abort()
    assert.equal(await abortedPromise, 'cancelled')

    // 3. Emit 3 durable session events while mobile is offline, then reconnect SSE with `sinceSeq=1`
    for (let seq = 1; seq <= 3; seq++) {
      kernel.ctx.emit('session/event', {
        sessionId: 'sess_alpha',
        event: { seq, type: 'assistant/message', data: { text: `Message #${seq}` } },
      })
    }

    // Query-string ?token= must be rejected to prevent token leakage in proxy/URL logs
    const queryTokResp = await fetch(
      `${baseUrl}/api/v1/stream?token=${encodeURIComponent(token)}&sessionId=sess_alpha&sinceSeq=1`
    )
    assert.equal(queryTokResp.status, 401)

    const sseResp = await fetch(
      `${baseUrl}/api/v1/stream?sessionId=sess_alpha&sinceSeq=1`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
    assert.equal(sseResp.status, 200)
    const reader = sseResp.body.getReader()
    let collected = ''
    while (!collected.includes('"seq":3')) {
      const { value, done } = await reader.read()
      if (done) break
      collected += new TextDecoder().decode(value)
    }
    await reader.cancel()

    assert.ok(!collected.includes('"seq":1'), 'Must not replay already-seen seq 1')
    assert.ok(collected.includes('"seq":2'), 'Must gap-fill missed seq 2')
    assert.ok(collected.includes('"seq":3'), 'Must gap-fill missed seq 3')

    // 4. Verify Mobile PWA static shell serves cleanly
    const htmlResp = await fetch(`${baseUrl}/`)
    assert.equal(htmlResp.status, 200)
    const htmlText = await htmlResp.text()
    assert.match(htmlText, /丝鸢 · DSH Silkline/)
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

/**
 * Full DSH 0.2.2-rc.3 Kernel Simulator:
 * - Supports `{ prepend: true, global: true }` waterfall ordering
 * - Supports 2-arg `session/event` `(session, event)` + `session.eventAt(seq)` log scan
 * - Supports `typertGateway` (`invoke`, `stream`, `pendingRemoteEvents`, `cancelRemoteEvent`)
 * - Supports `user-questions/request` waterfall & `webServer.register`
 */
function createDsh022Kernel() {
  const listeners = new Map()
  const effects = []
  const gatewayInvokes = []
  const cancelledRemoteEvents = []
  const registeredWebRoutes = []
  const sessionLogs = new Map() // sessionId -> event[]

  const mockSession = {
    id: 'sess_real',
    title: 'Real DSH 0.2.2 Session',
    workspace: '/workspace/silkline',
    seq: 0,
    eventAt(i) {
      return (sessionLogs.get('sess_real') || []).find((e) => e.seq === i) ?? null
    },
  }

  const mockAgent = {
    id: 'sess_real',
    session: mockSession,
    status: 'working',
    model: { current: () => ({ provider: 'deepseek', model: 'deepseek-reasoner' }) },
    steerCalls: [],
    async followup() {},
    async steer(msg) {
      mockAgent.steerCalls.push(msg)
    },
    async cancel() {},
  }

  const pendingRemoteEvents = new Map()
  let desktopResponder = null

  const services = {
    sessionProjections: {
      snapshot: () => ({ asOfSeq: mockSession.seq, values: { permissions: 'ask' } }),
      onEventChanged: () => () => {},
    },
    agents: {
      list: () => [mockAgent],
      get: (id) => (id === 'sess_real' ? mockAgent : undefined),
      turnBoundaryOf: () => ({ turn: 1, step: 1, open: true }),
    },
    typertGateway: {
      pendingRemoteEvents,
      cancelRemoteEvent(item, reason) {
        cancelledRemoteEvents.push({ item, reason: reason?.message })
        pendingRemoteEvents.delete(item.id)
        item._cancel?.()
      },
      async invoke(req) {
        gatewayInvokes.push(req)
        if (req.namespace === 'session' && req.method === 'list') {
          return {
            items: [
              { sessionId: 'sess_dormant', title: 'Dormant Persisted Session', cwd: '/old/proj', running: false, seq: 12 },
            ],
          }
        }
        if (req.namespace === 'session' && req.method === 'page') {
          return {
            records: [
              { type: 'event', event: { seq: 11, type: 'user/message', data: { text: 'Dormant question' } } },
              { type: 'event', event: { seq: 12, type: 'assistant/message', data: { text: 'Dormant answer' } } },
            ],
            hasMore: false,
          }
        }
        if (req.namespace === 'session' && req.method === 'prompt') {
          return { accepted: true }
        }
        return {}
      },
      async *stream(req) {
        if (req.namespace === 'session' && req.method === 'follow') {
          yield { type: 'snapshot', cursor: 12 }
        }
      },
    },
    webServer: {
      register(route) {
        registeredWebRoutes.push(route)
        return () => {}
      },
    },
  }

  const ctx = {
    get: (name) => services[name] ?? null,
    inject: (_deps, cb) => {
      if (typeof cb === 'function') cb(ctx)
      return () => {}
    },
    provide: (name, inst) => {
      services[name] = inst
      ctx[name] = inst
    },
    on(eventName, handler, opts) {
      let arr = listeners.get(eventName)
      if (!arr) {
        arr = []
        listeners.set(eventName, arr)
      }
      if (opts?.prepend) arr.unshift(handler)
      else arr.push(handler)
      return () => {
        const idx = arr.indexOf(handler)
        if (idx >= 0) arr.splice(idx, 1)
      }
    },
    emitSessionEvent(session, ev) {
      const list = sessionLogs.get(session.id) || []
      list.push(ev)
      sessionLogs.set(session.id, list)
      session.seq = Math.max(session.seq, ev.seq)
      for (const fn of listeners.get('session/event') || []) {
        fn(session, ev)
      }
    },
    setDesktopResponder(fn) {
      desktopResponder = fn
    },
    async dispatchApproval(req) {
      const chain = [...(listeners.get('approval/request') || [])]
      const runAt = async (idx) => {
        if (idx >= chain.length) {
          if (desktopResponder) return desktopResponder(req)
          const err = new Error('no provider')
          err.code = 'NO_PROVIDER'
          throw err
        }
        return chain[idx].call(req.agent, req, () => runAt(idx + 1))
      }
      return runAt(0)
    },
    async dispatchQuestion(req) {
      const chain = [...(listeners.get('user-questions/request') || [])]
      const runAt = async (idx) => {
        if (idx >= chain.length) {
          if (desktopResponder) return desktopResponder(req)
          const err = new Error('no provider')
          err.code = 'NO_PROVIDER'
          throw err
        }
        return chain[idx].call(req.agent, req, () => runAt(idx + 1))
      }
      return runAt(0)
    },
    effect(setup) {
      const cleanup = setup()
      if (typeof cleanup === 'function') effects.push(cleanup)
    },
    async disposeAll() {
      while (effects.length > 0) {
        await effects.pop()()
      }
    },
  }

  return {
    ctx,
    mockSession,
    mockAgent,
    pendingRemoteEvents,
    cancelledRemoteEvents,
    gatewayInvokes,
    registeredWebRoutes,
  }
}

test('E2E 4: Concurrent Approval Race (prepend + cancelForwardedRequests + NO_PROVIDER) & Session Log Scan', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-4-'))
  const kernel = createDsh022Kernel()

  // Simulate Desktop WebUI handler registered BEFORE plugin loads (must NOT block Silkline thanks to prepend!)
  let desktopPendingResolve = null
  kernel.ctx.on('approval/request', (req) => {
    return new Promise((resolve) => {
      desktopPendingResolve = resolve
      kernel.pendingRemoteEvents.set('rem_1', {
        id: 'rem_1',
        source: { request: req },
        _cancel: () => resolve('cancelled'),
      })
    })
  })

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'concurrent',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  try {
    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Concurrent Phone', level: 3 },
    })
    const { token } = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
      })
    ).data

    // Record tool/call ONLY in session log (read via eventAt scan!)
    const logList = []
    kernel.mockSession.seq = 5
    kernel.mockSession.eventAt = (seq) =>
      seq === 5
        ? { seq: 5, type: 'tool/call', data: { callId: 'call_log_1', toolName: 'bash', arguments: '{"command":"rm -rf ./tmp_build"}' } }
        : logList[seq] ?? null

    const reqObj = {
      agent: kernel.mockAgent,
      toolName: 'bash',
      callId: 'call_log_1',
      reason: 'Delete temporary build directory',
    }
    const racePromise = kernel.ctx.dispatchApproval(reqObj)
    await new Promise((r) => setTimeout(r, 40))

    // Verify facts derived from session log scan!
    const pendingRes = await jsonReq(baseUrl, '/api/v1/approvals', { token })
    assert.equal(pendingRes.data.approvals.length, 1)
    assert.match(pendingRes.data.approvals[0].fact, /删除/)
    assert.equal(pendingRes.data.approvals[0].factHighlight, true)
    assert.equal(pendingRes.data.approvals[0].command, 'rm -rf ./tmp_build')

    // Mobile wins the race -> must resolve waterfall AND call cancelForwardedRequests on Desktop!
    const decideRes = await jsonReq(baseUrl, `/api/v1/approvals/${pendingRes.data.approvals[0].id}/decide`, {
      method: 'POST',
      token,
      body: { decision: 'allowed-once' },
    })
    assert.equal(decideRes.status, 200)
    assert.equal(await racePromise, 'allowed-once')
    assert.equal(kernel.cancelledRemoteEvents.length, 1, 'Must dismiss Desktop card when Mobile wins')
    assert.equal(typeof desktopPendingResolve, 'function')

    // Desktop wins the second race -> must withdraw Mobile pending card!
    const req2 = { agent: kernel.mockAgent, toolName: 'write_file', reason: 'Update file' }
    const race2 = kernel.ctx.dispatchApproval(req2)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal((await jsonReq(baseUrl, '/api/v1/approvals', { token })).data.approvals.length, 1)
    desktopPendingResolve('rejected')
    assert.equal(await race2, 'rejected')
    assert.equal((await jsonReq(baseUrl, '/api/v1/approvals', { token })).data.approvals.length, 0)
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 5: User Questions & Plan-Review Bridge + Telegram/Feishu/WeCom Callbacks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-5-'))
  const kernel = createDsh022Kernel()
  const imPayloads = []

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'concurrent',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  const im = applyIm(kernel.ctx, {
    disablePolling: true,
    telegram: { enabled: true, botToken: 'tg_tok', chatId: '1001', mode: 'webhook' },
    feishu: { enabled: true, webhookUrl: 'https://feishu.mock/hook', verificationToken: 'fs_tok_123' },
    wecom: { enabled: true, webhookUrl: 'https://wecom.mock/hook' },
    fetchImpl: async (url, opts) => {
      imPayloads.push({ url, body: JSON.parse(opts.body) })
      return {
        ok: true,
        async json() {
          return { ok: true, result: { message_id: 777 } }
        },
      }
    },
  })

  try {
    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Question Phone', level: 3 },
    })
    const { token } = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
      })
    ).data

    // 1. Dispatch plan-review question while NO_PROVIDER is returned by Desktop
    const qReq = {
      agent: kernel.mockAgent,
      questions: [
        {
          id: 'q_plan',
          header: 'Plan Review',
          question: '是否批准执行以下重构计划？',
          detail: '1. 升级适配器\n2. 运行全量测试',
          options: [{ label: '允许执行' }, { label: '暂缓修改' }],
          intent: { kind: 'plan-review', approve: '允许执行' },
        },
      ],
    }
    const qPromise = kernel.ctx.dispatchQuestion(qReq)
    await new Promise((r) => setTimeout(r, 40))

    // Verify Telegram + Feishu + WeCom all pushed question card
    assert.ok(imPayloads.some((p) => p.url.includes('telegram') && p.body.text.includes('提问')))
    assert.ok(imPayloads.some((p) => p.url.includes('feishu')))
    assert.ok(imPayloads.some((p) => p.url.includes('wecom')))

    const qList = await jsonReq(baseUrl, '/api/v1/questions', { token })
    assert.equal(qList.data.questions.length, 1)
    const qId = qList.data.questions[0].id

    // 2. Feishu webhook callback must fail closed when disabled/unauthenticated, then succeed after enabling with valid token & signature
    const fsDisabledRes = await jsonReq(baseUrl, '/api/v1/im/feishu/callback', {
      method: 'POST',
      body: { type: 'url_verification', challenge: 'xyz_challenge', token: 'fs_tok_123' },
    })
    assert.equal(fsDisabledRes.status, 403)

    const enableFs = await hostReq(kernel, '/im-config', {
      method: 'POST',
      body: { feishu: { enabled: true, verificationToken: 'fs_tok_123' } },
    })
    assert.equal(enableFs.status, 200)

    const fsWrongTok = await jsonReq(baseUrl, '/api/v1/im/feishu/callback', {
      method: 'POST',
      body: { type: 'url_verification', challenge: 'xyz_challenge', token: 'wrong_tok' },
    })
    assert.equal(fsWrongTok.status, 403)

    const challengeRes = await jsonReq(baseUrl, '/api/v1/im/feishu/callback', {
      method: 'POST',
      body: { type: 'url_verification', challenge: 'xyz_challenge', token: 'fs_tok_123' },
    })
    assert.equal(challengeRes.status, 200)
    assert.equal(challengeRes.data.challenge, 'xyz_challenge')

    const fsCallback = await jsonReq(baseUrl, '/api/v1/im/feishu/callback', {
      method: 'POST',
      body: {
        token: 'fs_tok_123',
        user_id: 'ou_alice',
        action: { value: { kind: 'question', id: qId, qId: 'q_plan', label: '允许执行' } },
      },
    })
    assert.equal(fsCallback.status, 200)
    assert.match(fsCallback.data.header.title.content, /提问已作答/)

    // 2b. Feishu encryptKey requires valid X-Lark-Signature
    const enableFsSig = await hostReq(kernel, '/im-config', {
      method: 'POST',
      body: { feishu: { enabled: true, verificationToken: 'fs_tok_123', encryptKey: 'fs_enc_key_456' } },
    })
    assert.equal(enableFsSig.status, 200)

    const badSigRes = await fetch(`${baseUrl}/api/v1/im/feishu/callback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Lark-Request-Timestamp': '1700000000',
        'X-Lark-Request-Nonce': 'nonce1',
        'X-Lark-Signature': 'deadbeef',
      },
      body: JSON.stringify({ type: 'url_verification', challenge: 'sig_ok', token: 'fs_tok_123' }),
    })
    assert.equal(badSigRes.status, 403)

    const rawSigBody = JSON.stringify({ type: 'url_verification', challenge: 'sig_ok', token: 'fs_tok_123' })
    const goodSig = crypto
      .createHash('sha256')
      .update('1700000000' + 'nonce1' + 'fs_enc_key_456' + rawSigBody, 'utf8')
      .digest('hex')
    const goodSigRes = await fetch(`${baseUrl}/api/v1/im/feishu/callback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Lark-Request-Timestamp': '1700000000',
        'X-Lark-Request-Nonce': 'nonce1',
        'X-Lark-Signature': goodSig,
      },
      body: rawSigBody,
    })
    assert.equal(goodSigRes.status, 200)
    assert.equal((await goodSigRes.json()).challenge, 'sig_ok')

    const qAnswer = await qPromise
    assert.deepEqual(qAnswer, { answers: [{ id: 'q_plan', selected: ['允许执行'] }] })

    // 3. Test Telegram inline button for question
    const q2Promise = kernel.ctx.dispatchQuestion({
      agent: kernel.mockAgent,
      questions: [{ id: 'q_db', question: '选择数据库', options: [{ label: 'PostgreSQL' }, { label: 'SQLite' }] }],
    })
    await new Promise((r) => setTimeout(r, 30))
    const q2Id = (await jsonReq(baseUrl, '/api/v1/questions', { token })).data.questions[0].id
    const tgQRes = await im.handleTelegramUpdate({
      callback_query: {
        id: 'cb_1',
        data: `silkline:q:${q2Id}:0:1`,
        from: { username: 'bob' },
        message: { chat: { id: '1001' } },
      },
    })
    assert.equal(tgQRes.handled, true)
    assert.deepEqual(await q2Promise, { answers: [{ id: 'q_db', selected: ['SQLite'] }] })
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 6: E2EE v2 (AES-256-GCM + Anti-Replay), Fail-Closed RBAC, Dormant Gateway & QR Host Panel', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-6-'))
  const kernel = createDsh022Kernel()

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'concurrent',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  try {
    // 1. Host control-plane route mounted on DSH webServer & pure-JS QR SVG generation
    assert.ok(kernel.registeredWebRoutes.some((r) => r.path === '/api/silkline/host'))
    const qrSvg = renderQrSvg('https://host.ts.net/#pair=pair_1.secret_1')
    assert.match(qrSvg, /^<svg[^>]+viewBox="/)

    const qrResp = await hostReq(kernel, '/pairings', {
      method: 'POST',
      body: { deviceName: 'QR Phone', level: 3 },
    })
    assert.equal(qrResp.status, 201)
    assert.match(qrResp.data.qrSvg, /^<svg/)

    // 2. Pair and obtain `token` + `deviceKey`
    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'E2EE Phone', level: 3 },
    })
    const redeemed = await jsonReq(baseUrl, '/api/v1/pair/redeem', {
      method: 'POST',
      body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
    })
    const { token, deviceKey } = redeemed.data
    assert.ok(deviceKey && deviceKey.length > 20)
    const keys = deriveSilklineKeys(deviceKey)

    // 3. Fail-Closed RBAC rejects unknown /api/v1/* endpoints
    const unknownRes = await jsonReq(baseUrl, '/api/v1/nonexistent_dangerous_op', {
      method: 'POST',
      token,
      body: {},
    })
    assert.equal(unknownRes.status, 403)
    assert.equal(unknownRes.data.error, 'permission_unclassified')

    // 4. Dormant sessions & history loaded via typertGateway
    const sessionsRes = await jsonReq(baseUrl, '/api/v1/sessions', { token })
    assert.ok(sessionsRes.data.sessions.some((s) => s.sessionId === 'sess_dormant' && s.dormant === true))

    const dormantHist = await jsonReq(baseUrl, '/api/v1/sessions/sess_dormant/events?sinceSeq=10', { token })
    assert.equal(dormantHist.data.events.length, 2)

    // 5. Encrypted E2EE v2 POST request & response + Anti-Replay check
    const ts = Date.now()
    const pathMode = '/api/v1/mode'
    const env = sealEnvelope(keys.up, { mode: 'takeover' }, buildHttpAad('up', 'POST', pathMode, ts), ts)
    const encResp = await fetch(`${baseUrl}${pathMode}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Silkline-Proto': '2',
      },
      body: JSON.stringify(env),
    })
    assert.equal(encResp.status, 200)
    assert.equal(encResp.headers.get('x-silkline-proto'), '2')
    const sealedBody = await encResp.json()
    const plainBody = openEnvelope(keys.down, sealedBody, buildHttpAad('down', 'POST', pathMode, sealedBody.ts))
    assert.equal(plainBody.mode, 'takeover')

    // Replay exact same envelope -> MUST be rejected with 401 e2ee_replay_detected!
    const replayResp = await fetch(`${baseUrl}${pathMode}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Silkline-Proto': '2',
      },
      body: JSON.stringify(env),
    })
    assert.equal(replayResp.status, 401)
    assert.equal((await replayResp.json()).error, 'e2ee_replay_detected')

    // 6. E2EE SSE stream (`?e2ee=1`) delivers `event: sealed` decryptable with `keys.down`
    const sseResp = await fetch(`${baseUrl}/api/v1/stream?e2ee=1`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(sseResp.status, 200)
    const reader = sseResp.body.getReader()
    let sseChunk = ''
    while (!sseChunk.includes('\n\n')) {
      const { value, done } = await reader.read()
      if (done) break
      sseChunk += new TextDecoder().decode(value)
    }
    await reader.cancel()
    assert.match(sseChunk, /event: sealed/)
    const dataLine = sseChunk.split('\n').find((l) => l.startsWith('data: '))
    const parsedSealed = JSON.parse(dataLine.slice(6))
    const decryptedEvent = openEnvelope(
      keys.down,
      parsedSealed.envelope,
      buildSseAad(parsedSealed.eventType, parsedSealed.envelope.ts)
    )
    assert.equal(parsedSealed.eventType, 'connected')
    assert.equal(decryptedEvent.approvalMode, 'takeover')

    // 7. Update IM config via host control plane & verify secrets remain masked
    const imSave = await hostReq(kernel, '/im-config', {
      method: 'POST',
      body: { bark: { enabled: true, deviceKey: 'secret_bark_999' } },
    })
    assert.equal(imSave.status, 200)
    assert.equal(imSave.data.imConfig.bark.hasDeviceKey, true)
    assert.ok(!JSON.stringify(imSave.data).includes('secret_bark_999'))
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 7: v0.3.0 Read-Only Git Diff, Model/Permission RBAC, Bearer SSE, Host SelfCheck/Diagnostics & IM Test', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-7-'))
  const repoDir = path.join(tmpDir, 'repo')
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'silkline@test.local'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Silkline Test'], { cwd: repoDir, stdio: 'ignore' })
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log("v1")\n', 'utf8')
  execFileSync('git', ['add', 'app.js'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log("v2")\n', 'utf8')

  const kernel = createDsh022Kernel()
  kernel.mockSession.workspace = repoDir
  let selectedModel = null
  let selectedPerm = null
  kernel.mockAgent.model = {
    current: () => selectedModel || { provider: 'deepseek', model: 'deepseek-chat' },
    async select(spec) {
      selectedModel = spec
    },
  }
  kernel.mockAgent.setPermission = async (p) => {
    selectedPerm = p
  }

  const imTestPayloads = []
  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'concurrent',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  applyIm(kernel.ctx, {
    disablePolling: true,
    highRiskOnlyForBark: true,
    bark: { enabled: true, serverUrl: 'https://bark.mock', deviceKey: 'bark_test_key' },
    fetchImpl: async (url, opts) => {
      imTestPayloads.push({ url, body: JSON.parse(opts.body) })
      return { ok: true, async json() { return { ok: true } } }
    },
  })

  try {
    // Pair L2 and L3 devices
    const pair2 = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Steer Tablet', level: 2 },
    })
    const l2Data = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair2.data.pairingId, secret: pair2.data.secret },
      })
    ).data

    const pair3 = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: 'Owner Phone', level: 3 },
    })
    const l3Data = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair3.data.pairingId, secret: pair3.data.secret },
      })
    ).data
    const l3Keys = deriveSilklineKeys(l3Data.deviceKey)

    // 1. E2EE GET /api/v1/sessions/sess_real/changes returns real git diff!
    const changesResp = await fetch(`${baseUrl}/api/v1/sessions/sess_real/changes`, {
      headers: {
        Authorization: `Bearer ${l3Data.token}`,
        'X-Silkline-Proto': '2',
      },
    })
    assert.equal(changesResp.status, 200)
    assert.equal(changesResp.headers.get('x-silkline-proto'), '2')
    const sealedChanges = await changesResp.json()
    const changes = openEnvelope(
      l3Keys.down,
      sealedChanges,
      buildHttpAad('down', 'GET', '/api/v1/sessions/sess_real/changes', sealedChanges.ts)
    )
    assert.equal(changes.isGitRepo, true)
    assert.equal(changes.files[0].path, 'app.js')
    assert.match(changes.diff, /\+console\.log\("v2"\)/)

    // 2. RBAC: L2 can switch model, but CANNOT switch permission preset (L3 required)
    const l2Model = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/model', {
      method: 'POST',
      token: l2Data.token,
      body: { provider: 'deepseek', model: 'deepseek-reasoner' },
    })
    assert.equal(l2Model.status, 200)
    assert.equal(selectedModel.model, 'deepseek-reasoner')

    const l2Perm = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/permission', {
      method: 'POST',
      token: l2Data.token,
      body: { permission: 'danger-full-access' },
    })
    assert.equal(l2Perm.status, 403)

    const l3Perm = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/permission', {
      method: 'POST',
      token: l3Data.token,
      body: { permission: 'workspace-write' },
    })
    assert.equal(l3Perm.status, 200)
    assert.equal(selectedPerm, 'workspace-write')

    // 3. Fetch SSE using Authorization Bearer header (no token in URL!)
    const sseResp = await fetch(`${baseUrl}/api/v1/stream?e2ee=1`, {
      headers: { Authorization: `Bearer ${l3Data.token}` },
    })
    assert.equal(sseResp.status, 200)
    const reader = sseResp.body.getReader()
    const firstChunk = new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    assert.match(firstChunk, /event: sealed/)

    // 4. Live device level downgrade (L3 -> L1) immediately blocks L3 endpoint
    const lvlRes = await hostReq(kernel, '/devices/level', {
      method: 'POST',
      body: { deviceId: l3Data.deviceId, level: 1 },
    })
    assert.equal(lvlRes.status, 200)
    const blockedAfterDowngrade = await jsonReq(baseUrl, '/api/v1/mode', {
      method: 'POST',
      token: l3Data.token,
      body: { mode: 'companion' },
    })
    assert.equal(blockedAfterDowngrade.status, 403)

    // 5. Self-check, sanitized diagnostics & IM one-click test
    const selfCheck = await hostReq(kernel, '/selfcheck')
    assert.equal(selfCheck.status, 200)
    assert.ok(selfCheck.data.checks.some((c) => c.id === 'local_port' && c.status === 'pass'))

    const diag = await hostReq(kernel, '/diagnostics')
    assert.equal(diag.status, 200)
    assert.ok(!JSON.stringify(diag.data).includes(l3Data.token), 'Diagnostics must never contain tokens')
    assert.ok(!JSON.stringify(diag.data).includes('bark_test_key'), 'Diagnostics must never contain IM keys')

    const imTest = await hostReq(kernel, '/im-test', {
      method: 'POST',
      body: { channel: 'bark' },
    })
    assert.equal(imTest.status, 200)
    assert.equal(imTestPayloads.length, 1)

    const transportHot = await hostReq(kernel, '/transport', {
      method: 'POST',
      body: { transport: 'lan' },
    })
    assert.equal(transportHot.status, 200)
    assert.equal(transportHot.data.tunnel.transport, 'lan')
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('E2E 8: Real DSH 0.2.2-rc.3 Contracts (modelCatalog, selectModel, permissionPresets.set, search, updateQueue, CSRF Origin Guard)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-test-8-'))
  const kernel = createDsh022Kernel()
  let setPresetCalls = []
  const queueItems = [
    { id: 'msg_q1', placement: 'queued', content: [{ type: 'text', text: 'Run tests next' }] },
  ]

  // Augment mock kernel with exact DSH 0.2.2-rc.3 service & Typert signatures
  const origInvoke = kernel.ctx.get('typertGateway').invoke
  kernel.ctx.get('typertGateway').invoke = async (req) => {
    kernel.gatewayInvokes.push(req)
    if (req.namespace === 'session' && req.method === 'modelCatalog') {
      return {
        default: { provider: 'deepseek', model: 'deepseek-chat' },
        routableProviders: ['deepseek'],
        groups: [
          {
            id: 'deepseek',
            name: 'DeepSeek',
            models: [
              { id: 'deepseek-chat', name: 'DeepSeek Chat' },
              { id: 'deepseek-reasoner', name: 'DeepSeek R1', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
            ],
          },
        ],
        failures: [],
      }
    }
    if (req.namespace === 'session' && req.method === 'selectModel') {
      return { selected: { provider: req.args.request.provider, model: req.args.request.model } }
    }
    if (req.namespace === 'session' && req.method === 'search') {
      return { items: [{ sessionId: 'sess_real', snippet: 'Matched auth refactor' }], hasMore: false }
    }
    if (req.namespace === 'session' && req.method === 'state') {
      return { cursor: 5, active: true, running: true, queue: queueItems, pendingInput: [] }
    }
    if (req.namespace === 'session' && req.method === 'updateQueue') {
      return { accepted: true }
    }
    if (req.namespace === 'session' && req.method === 'create') {
      return { sessionId: 'sess_created_022', agentPreset: 'default' }
    }
    return origInvoke(req)
  }

  kernel.ctx.provide('permissionPresets', {
    catalog: () => ({
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'workspace-write', name: 'Workspace write' },
        { value: 'auto', name: 'Auto' },
      ],
      defaultOptions: [],
      defaultPreset: 'workspace-write',
    }),
    set: (session, name) => {
      setPresetCalls.push({ sessionId: session.id, name })
    },
  })

  // Test fallback path where agent.model.select is absent so gateway session/selectModel is used
  delete kernel.mockAgent.model

  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
    approvalMode: 'concurrent',
    autoConfirmPairing: true,
    defaultDeviceLevel: 3,
  })
  const handle = await plugin.ready
  const baseUrl = `http://127.0.0.1:${handle.port}`

  try {
    // 1. Port 3091 must NOT expose /api/v1/host/* (404), and webServer /api/silkline/host rejects cross-site origins
    const portHostRes = await fetch(`${baseUrl}/api/v1/host/status`)
    assert.equal(portHostRes.status, 404)
    assert.equal((await portHostRes.json()).error, 'host_control_requires_dsh_webserver')

    const evilResp = await hostReq(kernel, '/status', {
      headers: { Origin: 'https://evil.example.com', 'Sec-Fetch-Site': 'cross-site' },
    })
    assert.equal(evilResp.status, 403)
    assert.equal(evilResp.data.error, 'host_local_only')

    const pair = await jsonReq(baseUrl, '/api/v1/pair/request', {
      method: 'POST',
      body: { deviceName: '0.2.2 Phone', level: 3 },
    })
    const { token } = (
      await jsonReq(baseUrl, '/api/v1/pair/redeem', {
        method: 'POST',
        body: { pairingId: pair.data.pairingId, secret: pair.data.secret },
      })
    ).data

    // 2. Model Catalog & Permission Presets match real 0.2.2-rc.3 shape
    const modelsRes = await jsonReq(baseUrl, '/api/v1/models', { token })
    assert.equal(modelsRes.status, 200)
    assert.equal(modelsRes.data.models.length, 2)
    assert.equal(modelsRes.data.models[1].model, 'deepseek-reasoner')
    assert.deepEqual(modelsRes.data.models[1].reasoningEfforts, ['high'])
    assert.equal(modelsRes.data.permissionPresets[2].value, 'auto')

    // 3. session/selectModel via gateway
    const selRes = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/model', {
      method: 'POST',
      token,
      body: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    })
    assert.equal(selRes.status, 200)
    assert.ok(kernel.gatewayInvokes.some((g) => g.namespace === 'session' && g.method === 'selectModel'))

    // 4. permissionPresets.set(session, name)
    const permRes = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/permission', {
      method: 'POST',
      token,
      body: { permission: 'auto' },
    })
    assert.equal(permRes.status, 200)
    assert.deepEqual(setPresetCalls, [{ sessionId: 'sess_real', name: 'auto' }])

    // 5. session/create (with cwd), session/search, session/state & session/updateQueue
    const createRes = await jsonReq(baseUrl, '/api/v1/sessions', {
      method: 'POST',
      token,
      body: { cwd: tmpDir, title: 'Created via 0.2.2' },
    })
    assert.equal(createRes.status, 201)
    assert.equal(createRes.data.session.sessionId, 'sess_created_022')

    const searchRes = await jsonReq(baseUrl, '/api/v1/sessions/search?q=auth', { token })
    assert.equal(searchRes.status, 200)
    assert.equal(searchRes.data.items[0].sessionId, 'sess_real')

    const stateRes = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/state', { token })
    assert.equal(stateRes.status, 200)
    assert.equal(stateRes.data.queue[0].id, 'msg_q1')

    const queueRes = await jsonReq(baseUrl, '/api/v1/sessions/sess_real/queue', {
      method: 'POST',
      token,
      body: { itemId: 'msg_q1', action: { kind: 'steer' } },
    })
    assert.equal(queueRes.status, 200)
    assert.ok(kernel.gatewayInvokes.some((g) => g.namespace === 'session' && g.method === 'updateQueue'))

    // 6. Host popover quick approval decide route
    const aprPromise = kernel.ctx.dispatchApproval({
      agent: kernel.mockAgent,
      toolName: 'bash',
      reason: 'Quick popover test',
    })
    await new Promise((r) => setTimeout(r, 30))
    const pendingList = (await hostReq(kernel, '/status')).data.pendingApprovals
    assert.equal(pendingList.length, 1)
    const hostDecide = await hostReq(kernel, '/approvals/decide', {
      method: 'POST',
      body: { approvalId: pendingList[0].id, decision: 'allowed-once' },
    })
    assert.equal(hostDecide.status, 200)
    assert.equal(await aprPromise, 'allowed-once')
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Unit 9: E2EE v2 Rejects Tampered Ciphertext, Wrong Key, Wrong AAD, Replay Nonce, and Timestamp Skew', () => {
  const deviceKey = generateDeviceKey()
  const otherKey = generateDeviceKey()
  const keys = deriveSilklineKeys(deviceKey)
  const wrongKeys = deriveSilklineKeys(otherKey)
  const ts = Date.now()
  const aad = buildHttpAad('up', 'POST', '/api/v1/mode', ts)

  const env = sealEnvelope(keys.up, { mode: 'takeover' }, aad, ts)
  assert.deepEqual(openEnvelope(keys.up, env, aad), { mode: 'takeover' })

  // 1. Wrong key fails GCM authentication
  assert.throws(() => openEnvelope(wrongKeys.up, env, aad))
  // 2. Wrong direction key (down vs up) fails
  assert.throws(() => openEnvelope(keys.down, env, aad))
  // 3. Wrong AAD (path tampering) fails
  assert.throws(() => openEnvelope(keys.up, env, buildHttpAad('up', 'POST', '/api/v1/other', ts)))
  // 4. Tampered ciphertext byte fails
  const rawCt = Buffer.from(env.c, 'base64url')
  rawCt[0] ^= 0xff
  assert.throws(() => openEnvelope(keys.up, { ...env, c: rawCt.toString('base64url') }, aad))

  // 5. Stateful manager rejects exact replay and out-of-window timestamp skew
  const mgr = createE2eeSessionManager()
  const device = { id: 'dev_unit', deviceKey }
  const first = mgr.openHttpRequest({ device, method: 'POST', pathname: '/api/v1/mode', envelope: env })
  assert.equal(first.ok, true)
  const replay = mgr.openHttpRequest({ device, method: 'POST', pathname: '/api/v1/mode', envelope: env })
  assert.equal(replay.ok, false)
  assert.equal(replay.error, 'e2ee_replay_detected')

  const staleTs = ts - 10 * 60 * 1000
  const staleEnv = sealEnvelope(keys.up, { mode: 'companion' }, buildHttpAad('up', 'POST', '/api/v1/mode', staleTs), staleTs)
  const staleRes = mgr.openHttpRequest({ device, method: 'POST', pathname: '/api/v1/mode', envelope: staleEnv })
  assert.equal(staleRes.ok, false)
  assert.equal(staleRes.error, 'e2ee_timestamp_skew')
})

test('Unit 10: Cordis 4.x Array Inject, No Plain Config Export & SSRF Webhook Rejection', async () => {
  assert.ok(Array.isArray(CorePlugin.inject), 'CorePlugin.inject must be a Cordis 4.x array')
  assert.equal(CorePlugin.Config, undefined, 'CorePlugin must not export a plain Config object')
  assert.ok(Array.isArray(ChannelImPlugin.inject), 'ChannelImPlugin.inject must be a Cordis 4.x array')
  assert.equal(ChannelImPlugin.Config, undefined, 'ChannelImPlugin must not export a plain Config object')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-unit-10-'))
  const kernel = createDsh022Kernel()
  const plugin = applySilkline(kernel.ctx, {
    host: '127.0.0.1',
    port: 0,
    stateDir: tmpDir,
  })
  await plugin.ready
  try {
    const badWebhook = await hostReq(kernel, '/im-config', {
      method: 'POST',
      body: { feishu: { enabled: true, webhookUrl: 'http://127.0.0.1:9090/hook' } },
    })
    assert.ok(badWebhook.status >= 400, 'Private/loopback webhook URL must be rejected')
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Unit 11: Real Cordis Provide Seam, DSH 0.2.3 Stream Chunks, 4-Arg Projections & toolCallId Correlation', async () => {
  const provided = new Set()
  const injectCallbacks = []
  const listeners = new Map()
  const effects = []
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-unit-11-'))

  const target = {
    get: (name) => target[name] ?? null,
    provide(name, inst) {
      provided.add(name)
      target[name] = inst
    },
    inject(deps, cb) {
      injectCallbacks.push({ deps, cb })
      return () => {}
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, [])
      listeners.get(ev).push(fn)
      return () => {}
    },
    effect(setup) {
      const cleanup = setup()
      if (typeof cleanup === 'function') effects.push(cleanup)
    },
    async disposeAll() {
      while (effects.length > 0) await effects.pop()()
    },
  }

  // Simulate Cordis 4.x strict property protection: cannot assign ctx.<prop> without ctx.provide(<prop>)
  const strictCtx = new Proxy(target, {
    set(obj, prop, val) {
      if (!provided.has(prop)) {
        throw new TypeError(`cannot set property "${String(prop)}" without provide`)
      }
      obj[prop] = val
      return true
    },
  })

  const plugin = applySilkline(strictCtx, { host: '127.0.0.1', port: 0, stateDir: tmpDir })
  await plugin.ready

  try {
    // 1. Loading channel-im with strict provide-enforcing ctx must succeed and register ctx.silklineIm
    const imCtrl = applyIm(strictCtx, {})
    assert.ok(provided.has('silklineIm'), 'channel-im must call ctx.provide("silklineIm", ...)')
    assert.equal(strictCtx.silklineIm, imCtrl)

    const emitted = []
    const offSub = plugin.bridge.adapter.subscribe((env) => emitted.push(env))

    // 2. Real DSH 0.2.3 nested frame.chunk payloads (`reasoning-delta`, `reasoning-end`, `text-delta`)
    const streamHandlers = listeners.get('agent/assistant-stream') || []
    assert.ok(streamHandlers.length > 0)
    for (const fn of streamHandlers) {
      fn({
        agent: { session: { id: 'sess_v023' } },
        frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'Plan step 1' } },
      })
      fn({
        agent: { session: { id: 'sess_v023' } },
        frame: { type: 'chunk', chunk: { type: 'reasoning-end', index: 0 } },
      })
      fn({
        agent: { session: { id: 'sess_v023' } },
        frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Final response' } },
      })
    }

    const streams = emitted.filter((e) => e.kind === 'assistant.stream')
    assert.equal(streams.length, 3)
    assert.equal(streams[0].channel, 'thinking')
    assert.equal(streams[0].phase, 'chunk')
    assert.equal(streams[0].delta, 'Plan step 1')
    assert.equal(streams[1].channel, 'thinking')
    assert.equal(streams[1].phase, 'end')
    assert.equal(streams[1].delta, '')
    assert.equal(streams[2].channel, 'text')
    assert.equal(streams[2].phase, 'chunk')
    assert.equal(streams[2].delta, 'Final response')

    // 3. Delayed ctx.inject(['sessionProjections'], ...) + 4-arg onChanged(session, key, value, seq)
    const projEntry = injectCallbacks.find((i) => Array.isArray(i.deps) && i.deps.includes('sessionProjections'))
    assert.ok(projEntry, 'adapter must subscribe to sessionProjections via ctx.inject')
    let onChangedFn = null
    projEntry.cb({
      sessionProjections: {
        onChanged(fn) {
          onChangedFn = fn
          return () => {}
        },
      },
    })
    assert.ok(typeof onChangedFn === 'function')
    onChangedFn({ id: 'sess_v023' }, 'todos', [{ text: 'Check stream', done: true }], 42)
    const projEv = emitted.find((e) => e.kind === 'projection.changed')
    assert.ok(projEv)
    assert.equal(projEv.sessionId, 'sess_v023')
    assert.equal(projEv.asOfSeq, 42)
    assert.deepEqual(projEv.units, [{ key: 'todos', value: [{ text: 'Check stream', done: true }] }])

    // 4. tool/call event with ev.data.message.toolCallId caches call facts for approval correlation
    const sessHandlers = listeners.get('session/event') || []
    for (const fn of sessHandlers) {
      fn(
        { id: 'sess_v023' },
        {
          seq: 7,
          type: 'tool/call',
          data: {
            message: {
              toolCallId: 'call_dsh_tools_7',
              name: 'bash',
              arguments: { command: 'npm test' },
            },
          },
        }
      )
    }
    const status = plugin.bridge.adapter.resolveToolCallArgs('sess_v023', 'call_dsh_tools_7')
    assert.ok(status, 'tool/call with data.message.toolCallId must be cached by adapter')
    assert.equal(status.toolName, 'bash')

    // 5. Verify mobile-web/dist/app.js extracts { key, val } todos and toolCallId for tool/result pairing
    const appJs = fs.readFileSync(path.join(process.cwd(), 'packages/mobile-web/dist/app.js'), 'utf8')
    assert.match(appJs, /u\.value \?\? u\.val/, 'extractTodosFromUnits must read both value and val')
    assert.match(appJs, /payload\?\.toolCallId/, 'mobile-web timeline must match ev.data.message.toolCallId')

    offSub()
  } finally {
    await strictCtx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('v0.3.3 security regressions: malformed Host/URI 400, DNS rebinding 403, oversized body 413, Chinese path', async () => {
  const http = await import('node:http')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silkline-测试 数据 (QA)-'))
  const kernel = createMockDshKernel()
  try {
    const plugin = applySilkline(kernel.ctx, {
      host: '127.0.0.1',
      port: 0,
      stateDir: tmpDir,
      autoConfirmPairing: true,
    })
    await plugin.ready
    const port = plugin.bridge.getPort()

    const badHostStatus = await new Promise((resolve, reject) => {
      const sock = http.default.request({
        host: '127.0.0.1',
        port,
        path: '/api/v1/health',
        method: 'GET',
        setHost: false,
        headers: { Host: '[' },
      }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      sock.on('error', reject)
      sock.end()
    })
    assert.equal(badHostStatus, 400)

    const badJsonRes = await fetch(`http://127.0.0.1:${port}/api/v1/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    })
    assert.equal(badJsonRes.status, 400)
    const badJsonBody = await badJsonRes.json()
    assert.equal(badJsonBody.error, 'invalid_json')

    const bigRes = await fetch(`http://127.0.0.1:${port}/api/v1/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: 'x'.repeat(270 * 1024) }),
    })
    assert.equal(bigRes.status, 413)

    const rebindRes = await hostReq(kernel, '/status', {
      method: 'GET',
      headers: { host: 'evil.rebind:3000' },
    })
    assert.equal(rebindRes.status, 403)
    assert.equal(rebindRes.data.error, 'host_local_only')

    const pairReq = await fetch(`http://127.0.0.1:${port}/api/v1/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: 'QA 手机', level: 3 }),
    })
    assert.equal(pairReq.status, 201)
    const ticket = await pairReq.json()
    const redeemRes = await fetch(`http://127.0.0.1:${port}/api/v1/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: ticket.pairingId, secret: ticket.secret }),
    })
    assert.equal(redeemRes.status, 200)
    const redeemed = await redeemRes.json()
    assert.ok(redeemed.token.startsWith('silk_'))
    const storedRaw = fs.readFileSync(path.join(tmpDir, 'devices.json'), 'utf8')
    assert.ok(!storedRaw.includes(redeemed.token))

    const badUriRes = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/%E0%A4%A/state`, {
      headers: { Authorization: `Bearer ${redeemed.token}` },
    })
    assert.equal(badUriRes.status, 400)
  } finally {
    await kernel.ctx.disposeAll()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
