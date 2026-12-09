import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createE2eeSessionManager, deriveSilklineKeys } from '../security/e2ee.js'
import { renderQrSvg } from '../security/qr.js'
import { checkRoutePermission } from '../security/rbac.js'
import { createTunnelSupervisor } from './tunnel.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_MOBILE_WEB_DIR = path.resolve(__dirname, '../../../mobile-web/dist')
const PACKAGE_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8')).version
  } catch {
    return '0.3.3'
  }
})()

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

/**
 * Starts the Silkline HTTP/HTTPS + SSE server, supervised Tunnel, and DSH WebServer host control-plane routes.
 */
export async function startTransport({
  config = {},
  adapter,
  auth,
  coordinator,
  questionCoordinator,
  imConfigStore,
  onImCallback,
  onImTest,
  onNotification,
}) {
  const host = config.host ?? '127.0.0.1'
  const requestedPort = config.port ?? 3091
  const mobileWebDir = config.mobileWebDir ?? DEFAULT_MOBILE_WEB_DIR
  const sseClients = new Set() // Set<{ res, device, sessionFilter, e2ee }>
  const sockets = new Set()
  const e2ee = createE2eeSessionManager()

  let publicEndpoint = null
  let actualPort = requestedPort
  let tunnelSupervisor = null
  const webServerDisposers = []
  const mountedWebServers = new WeakSet()

  function formatSseFrame(client, eventType, payload) {
    const seqPart = !client.e2ee && typeof payload?.seq === 'number' ? `id: ${payload.seq}\n` : ''
    if (client.e2ee && client.device?.deviceKey) {
      const sealed = e2ee.sealSseFrame({
        deviceKey: client.device.deviceKey,
        eventType,
        payload,
      })
      return `event: sealed\ndata: ${JSON.stringify(sealed)}\n\n`
    }
    return `${seqPart}event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`
  }

  function broadcastSse(eventType, payload, minLevel = 1) {
    for (const client of sseClients) {
      if (client.device.level < minLevel) continue
      if (
        client.sessionFilter &&
        payload?.sessionId &&
        client.sessionFilter !== payload.sessionId
      ) {
        continue
      }
      try {
        client.res.write(formatSseFrame(client, eventType, payload))
      } catch {
        sseClients.delete(client)
      }
    }
  }

  // Forward adapter session/stream/status updates to SSE + notification hooks
  const offAdapter = adapter.subscribe((envelope) => {
    if (envelope.kind === 'session.event') {
      broadcastSse('session.event', {
        seq: envelope.event.seq,
        sessionId: envelope.sessionId,
        event: envelope.event,
      })
    } else if (envelope.kind === 'assistant.stream') {
      broadcastSse('assistant.stream', envelope)
    } else if (envelope.kind === 'agent.status') {
      broadcastSse('agent.status', envelope)
    } else if (envelope.kind === 'projection.changed') {
      broadcastSse('projection.changed', envelope)
    } else if (envelope.kind === 'turn.ended') {
      broadcastSse('turn.ended', envelope)
      onNotification?.({
        kind: 'turn.ended',
        sessionId: envelope.sessionId,
        outcome: envelope.outcome,
        publicUrl: publicEndpoint,
      })
    }
  })

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(': heartbeat\n\n')
      } catch {
        sseClients.delete(client)
      }
    }
  }, 20_000)
  heartbeatTimer.unref?.()

  function buildHostStatus() {
    const devices = auth.listDevices()
    const tunnel = tunnelSupervisor?.status() ?? {
      transport: config.transport ?? 'lan',
      state: 'off',
      url: null,
    }
    return {
      ok: true,
      service: 'dsh-silkline',
      version: PACKAGE_VERSION,
      port: actualPort,
      host,
      publicUrl: publicEndpoint,
      transport: tunnel.transport ?? config.transport ?? 'lan',
      tunnel,
      approvalMode: coordinator.getMode(),
      pairings: auth.listPendingPairings(),
      devices,
      deviceCount: devices.filter((d) => !d.revokedAt).length,
      onlineDeviceCount: devices.filter((d) => d.online).length,
      pendingApprovals: coordinator.listPending(),
      pendingQuestions: questionCoordinator?.listPending() ?? [],
      imConfig: imConfigStore?.getMasked() ?? null,
    }
  }

  async function handleHostControlRequest(req, res, subpath) {
    if (req.method === 'GET' && subpath === '/status') {
      return sendJson(res, 200, buildHostStatus())
    }
    if (req.method === 'POST' && subpath === '/pairings') {
      const body = await readJsonBody(req)
      const ticket = auth.createPairingTicket({
        deviceName: body?.deviceName || 'Mobile PWA',
        level: body?.level ?? config.defaultDeviceLevel ?? 3,
      })
      if (ticket?.ok === false) {
        return sendJson(res, ticket.status || 429, { error: ticket.error })
      }
      const base = publicEndpoint || `http://${resolveLanIp()}:${actualPort}`
      const pairUrl = `${base}/${ticket.qrFragment}`
      let qrSvg = ''
      try {
        qrSvg = renderQrSvg(pairUrl)
      } catch {
        qrSvg = ''
      }
      return sendJson(res, 201, {
        ...ticket,
        pairUrl,
        qrSvg,
      })
    }
    if (req.method === 'GET' && subpath === '/pairings') {
      return sendJson(res, 200, {
        pairings: auth.listPendingPairings(),
        devices: auth.listDevices(),
      })
    }
    if (req.method === 'POST' && subpath === '/pairings/confirm') {
      const body = await readJsonBody(req)
      const result = auth.confirmPairing({
        pairingId: body?.pairingId,
        otp: body?.otp,
        level: body?.level,
      })
      return sendJson(res, result.ok ? 200 : 400, result)
    }
    if (req.method === 'POST' && subpath === '/pairings/reject') {
      const body = await readJsonBody(req)
      const result = auth.rejectPairing({
        pairingId: body?.pairingId,
        otp: body?.otp,
      })
      return sendJson(res, result.ok ? 200 : 400, result)
    }
    if (req.method === 'POST' && subpath === '/devices/revoke') {
      const body = await readJsonBody(req)
      const ok = auth.revokeDevice(body?.deviceId)
      return sendJson(res, ok ? 200 : 404, { ok })
    }
    if (req.method === 'POST' && subpath === '/devices/revoke-all') {
      const count = auth.revokeAllDevices()
      return sendJson(res, 200, { ok: true, revokedCount: count })
    }
    if (req.method === 'POST' && subpath === '/devices/level') {
      const body = await readJsonBody(req)
      const ok = auth.updateDeviceLevel(body?.deviceId, body?.level)
      return sendJson(res, ok ? 200 : 404, { ok })
    }
    if (req.method === 'POST' && subpath === '/mode') {
      const body = await readJsonBody(req)
      const mode = coordinator.setMode(body?.mode)
      return sendJson(res, 200, { ok: true, mode })
    }
    if (req.method === 'POST' && subpath === '/approvals/decide') {
      const body = await readJsonBody(req)
      const out = await coordinator.decide(body?.approvalId, {
        decision: body?.decision,
        note: body?.note,
        actor: 'desktop-host-panel',
      })
      return sendJson(res, out.ok ? 200 : out.status || 400, out)
    }
    if (req.method === 'POST' && subpath === '/transport') {
      const body = await readJsonBody(req)
      const nextTransport =
        body?.transport === 'tailscale' || body?.transport === 'cloudflare-tunnel'
          ? body.transport
          : 'lan'
      const nextStatus = await tunnelSupervisor.reconfigure({
        transport: nextTransport,
        cloudflareTunnelToken: body?.cloudflareTunnelToken,
        cloudflarePublicHostname: body?.cloudflarePublicHostname,
      })
      const scheme = config.tlsCert ? 'https' : 'http'
      const localBase = `${scheme}://${host === '0.0.0.0' ? resolveLanIp() : host}:${actualPort}`
      publicEndpoint = nextStatus?.url || localBase
      return sendJson(res, 200, { ok: true, tunnel: nextStatus, publicUrl: publicEndpoint })
    }
    if (req.method === 'GET' && subpath === '/selfcheck') {
      const result = await tunnelSupervisor.runSelfCheck({
        publicUrl: publicEndpoint,
        hasTls: Boolean(config.tlsCert && config.tlsKey),
        imConfig: imConfigStore?.getMasked() ?? null,
      })
      return sendJson(res, 200, result)
    }
    if (req.method === 'GET' && subpath === '/diagnostics') {
      const selfCheck = await tunnelSupervisor.runSelfCheck({
        publicUrl: publicEndpoint,
        hasTls: Boolean(config.tlsCert && config.tlsKey),
        imConfig: imConfigStore?.getMasked() ?? null,
      })
      const st = buildHostStatus()
      return sendJson(res, 200, {
        exportedAt: new Date().toISOString(),
        service: st.service,
        version: st.version,
        runtime: {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        },
        listener: {
          host: st.host,
          port: st.port,
          hasTls: Boolean(config.tlsCert && config.tlsKey),
          publicUrl: st.publicUrl,
        },
        transport: st.transport,
        tunnel: st.tunnel,
        approvalMode: st.approvalMode,
        counts: {
          activeDevices: st.deviceCount,
          onlineDevices: st.onlineDeviceCount,
          pendingPairings: st.pairings.length,
          pendingApprovals: st.pendingApprovals.length,
          pendingQuestions: st.pendingQuestions.length,
        },
        devices: st.devices.map((d) => ({
          id: d.id,
          name: d.name,
          level: d.level,
          online: d.online,
          revoked: Boolean(d.revokedAt),
          lastSeenAt: d.lastSeenAt,
        })),
        imChannels: {
          bark: Boolean(st.imConfig?.bark?.enabled && st.imConfig?.bark?.hasDeviceKey),
          telegram: Boolean(st.imConfig?.telegram?.enabled && st.imConfig?.telegram?.hasBotToken),
          feishu: Boolean(st.imConfig?.feishu?.enabled && st.imConfig?.feishu?.hasWebhookUrl),
          wecom: Boolean(st.imConfig?.wecom?.enabled && st.imConfig?.wecom?.hasWebhookUrl),
          highRiskOnlyForBark: Boolean(st.imConfig?.highRiskOnlyForBark),
        },
        selfCheck,
      })
    }
    if (req.method === 'GET' && subpath === '/im-config') {
      return sendJson(res, 200, { ok: true, imConfig: imConfigStore?.getMasked() ?? null })
    }
    if (req.method === 'POST' && subpath === '/im-config') {
      const body = await readJsonBody(req)
      if (imConfigStore) imConfigStore.update(body || {})
      return sendJson(res, 200, { ok: true, imConfig: imConfigStore?.getMasked() ?? null })
    }
    if (req.method === 'POST' && subpath === '/im-test') {
      const body = await readJsonBody(req)
      const resTest = (await onImTest?.(body?.channel)) ?? { ok: false, error: 'im_unavailable' }
      return sendJson(res, resTest.ok ? 200 : 400, resTest)
    }
    return sendJson(res, 404, { error: 'host_endpoint_not_found' })
  }

  const requestListener = async (req, res) => {
    setSecurityHeaders(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const clientIp = req.socket?.remoteAddress || 'unknown'

    try {
      let parsedUrl
      try {
        const rawHost = String(req.headers.host || 'localhost').trim()
        if (!rawHost || /[\s/\\@]/.test(rawHost)) {
          return sendJson(res, 400, { error: 'invalid_host' })
        }
        parsedUrl = new URL(req.url || '/', `http://${rawHost}`)
      } catch {
        return sendJson(res, 400, { error: 'invalid_url' })
      }
      const pathname = parsedUrl.pathname
      // 1. Public Health Endpoint
      if (req.method === 'GET' && pathname === '/api/v1/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'dsh-silkline',
          version: PACKAGE_VERSION,
          transport: config.transport ?? 'lan',
          tunnel: tunnelSupervisor?.status() ?? null,
          approvalMode: coordinator.getMode(),
          publicUrl: publicEndpoint,
        })
      }

      // 2. Host-Local Admin Endpoints are served exclusively via DSH WebServer (/api/silkline/host)
      if (pathname === '/api/v1/host' || pathname.startsWith('/api/v1/host/')) {
        return sendJson(res, 404, { error: 'host_control_requires_dsh_webserver' })
      }

      // 3. IM Webhook Inbound Callbacks (fail-closed verification)
      const tgWebhookMatch = pathname.match(/^\/api\/v1\/im\/telegram\/webhook\/([^/]+)$/)
      if (req.method === 'POST' && tgWebhookMatch) {
        const tgCfg = imConfigStore?.get()?.telegram
        const expectedSecret = tgCfg?.webhookSecret
        if (!tgCfg?.enabled || !expectedSecret || !timingSafeStringEqual(decodeURIComponent(tgWebhookMatch[1]), expectedSecret)) {
          return sendJson(res, 403, { error: 'invalid_telegram_webhook_secret' })
        }
        const body = await readJsonBody(req)
        const out = (await onImCallback?.('telegram', body)) ?? { handled: false }
        return sendJson(res, 200, { ok: true, ...out })
      }

      if (req.method === 'POST' && pathname === '/api/v1/im/feishu/callback') {
        const fsCfg = imConfigStore?.get()?.feishu
        if (!fsCfg || fsCfg.enabled !== true) {
          return sendJson(res, 403, { error: 'feishu_disabled' })
        }
        const expectedToken = String(fsCfg.verificationToken || '')
        const encryptKey = String(fsCfg.encryptKey || '')
        if (!expectedToken && !encryptKey) {
          return sendJson(res, 403, { error: 'feishu_credentials_not_configured' })
        }

        const rawBody = await readRawBody(req)
        let body = {}
        try {
          body = rawBody ? JSON.parse(rawBody) : {}
        } catch {
          return sendJson(res, 400, { error: 'invalid_json' })
        }

        if (expectedToken) {
          const incomingToken = String(body?.token ?? body?.header?.token ?? '')
          if (!timingSafeStringEqual(incomingToken, expectedToken)) {
            return sendJson(res, 403, { error: 'invalid_feishu_verification_token' })
          }
        }
        if (encryptKey) {
          const ts = String(req.headers['x-lark-request-timestamp'] || '')
          const nonce = String(req.headers['x-lark-request-nonce'] || '')
          const sig = String(req.headers['x-lark-signature'] || '')
          const expectedSig = crypto
            .createHash('sha256')
            .update(`${ts}${nonce}${encryptKey}${rawBody}`, 'utf8')
            .digest('hex')
          if (!sig || !timingSafeStringEqual(sig.toLowerCase(), expectedSig.toLowerCase())) {
            return sendJson(res, 403, { error: 'invalid_feishu_signature' })
          }
        }

        if (body?.type === 'url_verification' && typeof body?.challenge === 'string') {
          return sendJson(res, 200, { challenge: body.challenge })
        }
        const out = (await onImCallback?.('feishu', body)) ?? { handled: false }
        if (out?.error === 'feishu_disabled') {
          return sendJson(res, 403, { error: 'feishu_disabled' })
        }
        return sendJson(res, 200, out.cardResponse ?? { ok: true, ...out })
      }

      // 4. Mobile Pairing Request & Single-Use Token Redemption
      if (req.method === 'POST' && pathname === '/api/v1/pair/request') {
        const body = await readJsonBody(req)
        const ticket = auth.createPairingTicket({
          deviceName: body?.deviceName || 'Mobile Browser',
          level: body?.level ?? config.defaultDeviceLevel ?? 1,
          ip: clientIp,
        })
        if (ticket?.ok === false) {
          return sendJson(res, ticket.status || 429, { error: ticket.error })
        }
        if (config.autoConfirmPairing === true) {
          auth.confirmPairing({ pairingId: ticket.pairingId, level: ticket.level })
        } else {
          config.logger?.info?.(
            `[dsh-silkline] Pairing requested by "${body?.deviceName || 'Mobile Browser'}" — Headless OTP: ${ticket.otp} (valid ${config.pairingTtlSec ?? 60}s)`
          )
        }
        return sendJson(res, 201, {
          pairingId: ticket.pairingId,
          secret: ticket.secret,
          level: ticket.level,
          expiresAt: ticket.expiresAt,
        })
      }

      if (req.method === 'POST' && pathname === '/api/v1/pair/redeem') {
        const body = await readJsonBody(req)
        const resRedeem = auth.redeemPairing(body?.pairingId, body?.secret, clientIp)
        if (!resRedeem.ok) {
          return sendJson(res, resRedeem.status || 400, { error: resRedeem.error })
        }
        return sendJson(res, 200, resRedeem)
      }

      // 5. Authenticated Mobile Endpoints (Fail-Closed RBAC + Optional E2EE v2 Envelope)
      if (pathname.startsWith('/api/v1/')) {
        const rawToken = extractBearerToken(req, parsedUrl)
        const device = auth.authenticateToken(rawToken, clientIp, req.headers['user-agent'] || '')
        if (!device) {
          return sendJson(res, 401, { error: 'unauthorized' })
        }
        if (device.rateLimited) {
          return sendJson(res, 429, { error: 'rate_limited' })
        }

        const perm = checkRoutePermission(device, req.method, pathname)
        if (!perm.allowed) {
          return sendJson(res, perm.status, { error: perm.error })
        }

        const isE2ee = req.headers['x-silkline-proto'] === '2' || req.headers['x-kite-proto'] === '2'
        let e2eeKeys = null
        let reqBody = undefined

        const readRequestPayload = async () => {
          if (reqBody !== undefined) return reqBody
          const parsed = await readJsonBody(req)
          if (!isE2ee) {
            reqBody = parsed
            return reqBody
          }
          return parsed
        }

        if (isE2ee) {
          if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
            const envelope = await readJsonBody(req)
            const opened = e2ee.openHttpRequest({
              device,
              method: req.method,
              pathname,
              envelope,
            })
            if (!opened.ok) {
              return sendJson(res, opened.status, { error: opened.error })
            }
            reqBody = opened.body
            e2eeKeys = opened.keys
          } else {
            // GET/HEAD with X-Silkline-Proto: 2 seals response when deviceKey is available
            if (!device.deviceKey) {
              return sendJson(res, 400, { error: 'e2ee_device_key_missing' })
            }
            const envelopeHeader = req.headers['x-silkline-envelope'] || req.headers['x-kite-envelope']
            if (typeof envelopeHeader === 'string' && envelopeHeader) {
              let parsedHeaderEnv = null
              try {
                parsedHeaderEnv = JSON.parse(envelopeHeader)
              } catch {
                return sendJson(res, 400, { error: 'e2ee_bad_envelope' })
              }
              const opened = e2ee.openHttpRequest({
                device,
                method: req.method,
                pathname,
                envelope: parsedHeaderEnv,
              })
              if (!opened.ok) {
                return sendJson(res, opened.status, { error: opened.error })
              }
              e2eeKeys = opened.keys
            } else {
              try {
                e2eeKeys = deriveSilklineKeys(device.deviceKey)
              } catch {
                return sendJson(res, 400, { error: 'e2ee_key_invalid' })
              }
            }
          }
        }

        const sendReply = (status, payload) => {
          if (isE2ee && e2eeKeys) {
            const sealed = e2ee.sealHttpResponse({
              keys: e2eeKeys,
              method: req.method,
              pathname,
              payload,
            })
            return sendJson(res, status, sealed, { 'X-Silkline-Proto': '2' })
          }
          return sendJson(res, status, payload)
        }

        const safeDevice = { id: device.id, name: device.name, level: device.level }

        if (req.method === 'GET' && pathname === '/api/v1/me') {
          return sendReply(200, {
            device: safeDevice,
            approvalMode: coordinator.getMode(),
            pendingApprovals: coordinator.listPending(),
            pendingQuestions: questionCoordinator?.listPending() ?? [],
          })
        }

        if (req.method === 'GET' && pathname === '/api/v1/ping') {
          return sendReply(200, { ok: true, ts: Date.now() })
        }

        if (req.method === 'GET' && pathname === '/api/v1/models') {
          const catalog = await adapter.listModels()
          return sendReply(200, catalog)
        }

        // L1: Sessions & Snapshot Read (Live + Dormant via typertGateway)
        if (req.method === 'GET' && pathname === '/api/v1/sessions') {
          const sessions = await adapter.listAllSessions()
          return sendReply(200, {
            sessions,
            approvalMode: coordinator.getMode(),
            pendingApprovals: coordinator.listPending(),
            pendingQuestions: questionCoordinator?.listPending() ?? [],
          })
        }

        if (req.method === 'GET' && pathname === '/api/v1/sessions/search') {
          const q = parsedUrl.searchParams.get('q') || ''
          const out = await adapter.searchSessions(q)
          return sendReply(200, out)
        }

        // L2: Create new session in existing workspace
        if (req.method === 'POST' && pathname === '/api/v1/sessions') {
          const body = await readRequestPayload()
          const out = await adapter.createSession(body || {})
          return sendReply(201, out)
        }

        const changesMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/changes$/)
        if (req.method === 'GET' && changesMatch) {
          const sessionId = decodeURIComponent(changesMatch[1])
          const changes = await adapter.getSessionChanges(sessionId)
          return sendReply(200, changes)
        }

        const stateMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/state$/)
        if (req.method === 'GET' && stateMatch) {
          const sessionId = decodeURIComponent(stateMatch[1])
          const st = await adapter.getSessionState(sessionId)
          return sendReply(200, st)
        }

        const eventsMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/events$/)
        if (req.method === 'GET' && eventsMatch) {
          const sessionId = decodeURIComponent(eventsMatch[1])
          const sinceSeq = Number(parsedUrl.searchParams.get('sinceSeq') || 0)
          const agent = adapter.getAgent(sessionId)
          const events = await adapter.loadSessionHistory(sessionId, sinceSeq)
          return sendReply(200, {
            sessionId,
            summary: agent ? adapter.formatAgentSummary(agent) : null,
            events,
          })
        }

        // L1: SSE Real-Time Stream with Cursor Gap-Fill (`sinceSeq` or `Last-Event-ID`) & Optional E2EE
        if (req.method === 'GET' && pathname === '/api/v1/stream') {
          const sessionFilter = parsedUrl.searchParams.get('sessionId') || null
          const lastEventHeader = req.headers['last-event-id']
          const sinceSeq = Number(
            parsedUrl.searchParams.get('sinceSeq') ?? lastEventHeader ?? 0
          )
          const wantE2ee = parsedUrl.searchParams.get('e2ee') === '1'
          if (wantE2ee && !device.deviceKey) {
            return sendJson(res, 400, { error: 'e2ee_device_key_missing' })
          }
          const useE2ee = wantE2ee && Boolean(device.deviceKey)

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          })

          const clientEntry = { res, device, sessionFilter, e2ee: useE2ee }

          res.write(
            formatSseFrame(clientEntry, 'connected', {
              device: safeDevice,
              approvalMode: coordinator.getMode(),
              pendingApprovals: coordinator.listPending(),
              pendingQuestions: questionCoordinator?.listPending() ?? [],
            })
          )

          // Replay missed durable events on reconnect
          if (sessionFilter) {
            const missed = adapter.getEventsSince(sessionFilter, sinceSeq)
            for (const ev of missed) {
              res.write(
                formatSseFrame(clientEntry, 'session.event', {
                  seq: ev.seq,
                  sessionId: sessionFilter,
                  event: ev,
                })
              )
            }
          } else {
            for (const s of adapter.listAgents()) {
              const missed = adapter.getEventsSince(s.sessionId, sinceSeq)
              for (const ev of missed) {
                res.write(
                  formatSseFrame(clientEntry, 'session.event', {
                    seq: ev.seq,
                    sessionId: s.sessionId,
                    event: ev,
                  })
                )
              }
            }
          }

          sseClients.add(clientEntry)
          req.on('close', () => sseClients.delete(clientEntry))
          return
        }

        // L2: Followup, Steer, Cancel
        const followupMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/followup$/)
        if (req.method === 'POST' && followupMatch) {
          const sessionId = decodeURIComponent(followupMatch[1])
          const body = await readRequestPayload()
          if (!body?.text || !String(body.text).trim()) {
            return sendReply(400, { error: 'empty_text' })
          }
          const out = await adapter.sendFollowup(sessionId, String(body.text).trim())
          return sendReply(200, out)
        }

        const steerMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/steer$/)
        if (req.method === 'POST' && steerMatch) {
          const sessionId = decodeURIComponent(steerMatch[1])
          const body = await readRequestPayload()
          if (!body?.text || !String(body.text).trim()) {
            return sendReply(400, { error: 'empty_text' })
          }
          const out = await adapter.sendSteer(sessionId, String(body.text).trim())
          return sendReply(200, out)
        }

        const cancelMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/cancel$/)
        if (req.method === 'POST' && cancelMatch) {
          const sessionId = decodeURIComponent(cancelMatch[1])
          const body = await readRequestPayload()
          const out = await adapter.cancelTurn(sessionId, body?.keepInbox ?? true)
          return sendReply(200, out)
        }

        const queueMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/queue$/)
        if (req.method === 'POST' && queueMatch) {
          const sessionId = decodeURIComponent(queueMatch[1])
          const body = await readRequestPayload()
          const out = await adapter.updateQueue(sessionId, body || {})
          return sendReply(200, out)
        }

        const modelMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/model$/)
        if (req.method === 'POST' && modelMatch) {
          const sessionId = decodeURIComponent(modelMatch[1])
          const body = await readRequestPayload()
          const out = await adapter.setSessionModel(sessionId, body || {})
          return sendReply(200, out)
        }

        const permMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/permission$/)
        if (req.method === 'POST' && permMatch) {
          const sessionId = decodeURIComponent(permMatch[1])
          const body = await readRequestPayload()
          const out = await adapter.setSessionPermission(sessionId, body?.permission)
          return sendReply(200, out)
        }

        // L1 Read / L3 Decide Approvals & Questions & Mode Switch
        if (req.method === 'GET' && pathname === '/api/v1/approvals') {
          return sendReply(200, {
            mode: coordinator.getMode(),
            approvals: coordinator.listPending(),
          })
        }

        const decideMatch = pathname.match(/^\/api\/v1\/approvals\/([^/]+)\/decide$/)
        if (req.method === 'POST' && decideMatch) {
          const approvalId = decodeURIComponent(decideMatch[1])
          const body = await readRequestPayload()
          const result = await coordinator.decide(approvalId, {
            decision: body?.decision,
            note: body?.note,
            actor: `device:${device.name}`,
          })
          return sendReply(result.ok ? 200 : result.status || 400, result)
        }

        if (req.method === 'GET' && pathname === '/api/v1/questions') {
          return sendReply(200, {
            questions: questionCoordinator?.listPending() ?? [],
          })
        }

        const answerMatch = pathname.match(/^\/api\/v1\/questions\/([^/]+)\/answer$/)
        if (req.method === 'POST' && answerMatch) {
          const questionId = decodeURIComponent(answerMatch[1])
          const body = await readRequestPayload()
          if (!questionCoordinator) {
            return sendReply(501, { error: 'questions_not_mounted' })
          }
          const result = await questionCoordinator.answer(questionId, {
            answers: body?.answers,
            actor: `device:${device.name}`,
          })
          return sendReply(result.ok ? 200 : result.status || 400, result)
        }

        if (req.method === 'POST' && pathname === '/api/v1/mode') {
          const body = await readRequestPayload()
          const updated = coordinator.setMode(body?.mode)
          return sendReply(200, { ok: true, mode: updated })
        }

        return sendJson(res, 404, { error: 'endpoint_not_found' })
      }

      // 6. Static Mobile PWA Assets
      serveStaticFile(mobileWebDir, pathname, res)
    } catch (err) {
      const classified = classifyHttpError(err)
      sendJson(res, classified.status, { error: classified.error }, classified.status === 413 ? { Connection: 'close' } : {})
    }
  }

  const server =
    config.tlsCert && config.tlsKey
      ? https.createServer(
          {
            cert: fs.readFileSync(config.tlsCert),
            key: fs.readFileSync(config.tlsKey),
          },
          requestListener
        )
      : http.createServer(requestListener)

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(requestedPort, host, resolve)
  })

  const addr = server.address()
  actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort
  const scheme = config.tlsCert ? 'https' : 'http'
  publicEndpoint = `${scheme}://${host === '0.0.0.0' ? resolveLanIp() : host}:${actualPort}`

  // Supervised Tunnel Lifecycle (Tailscale Serve / Cloudflare Tunnel)
  tunnelSupervisor = createTunnelSupervisor({
    transport: config.transport ?? 'lan',
    localPort: actualPort,
    cloudflareTunnelToken: config.cloudflareTunnelToken,
    cloudflarePublicHostname: config.cloudflarePublicHostname,
    logger: config.logger,
    onUrlChange: (newUrl) => {
      if (newUrl) publicEndpoint = newUrl
    },
  })
  const tunnelStatus = await tunnelSupervisor.start()
  if (tunnelStatus?.url) publicEndpoint = tunnelStatus.url

  function mountWebServer(webServer) {
    if (!webServer || typeof webServer.register !== 'function') return () => {}
    if (mountedWebServers.has(webServer)) return () => {}
    mountedWebServers.add(webServer)
    try {
      const disposeRoute = webServer.register({
        kind: 'prefix',
        path: '/api/silkline/host',
        handler: async (req, res) => {
          if (isForwardedRelayRequest(req) || !isTrustedLocalOrigin(req)) {
            return sendJson(res, 403, { error: 'host_local_only' })
          }
          try {
            let u
            try {
              u = new URL(req.url || '/', 'http://localhost')
            } catch {
              return sendJson(res, 400, { error: 'invalid_url' })
            }
            const subpath = u.pathname.slice('/api/silkline/host'.length) || '/status'
            await handleHostControlRequest(req, res, subpath)
          } catch (err) {
            const classified = classifyHttpError(err)
            sendJson(res, classified.status, { error: classified.error }, classified.status === 413 ? { Connection: 'close' } : {})
          }
        },
      })
      if (typeof disposeRoute === 'function') {
        webServerDisposers.push(disposeRoute)
        return disposeRoute
      }
    } catch {
      // Ignore if route collision or webServer unavailable
    }
    return () => {}
  }

  // Register Host Control Plane prefix on DSH's own webServer when available immediately
  mountWebServer(adapter.getService?.('webServer'))

  function pushCoordinatorEvent(ev) {
    if (ev.type === 'approval.requested') {
      broadcastSse('approval.requested', ev.approval, 1)
      onNotification?.({
        kind: 'approval.requested',
        approval: ev.approval,
        publicUrl: publicEndpoint,
      })
    } else if (ev.type === 'approval.withdrawn') {
      broadcastSse('approval.withdrawn', ev, 1)
      onNotification?.({
        kind: 'approval.withdrawn',
        ...ev,
      })
    } else if (ev.type === 'question.requested') {
      broadcastSse('question.requested', ev.question, 1)
      onNotification?.({
        kind: 'question.requested',
        question: ev.question,
        publicUrl: publicEndpoint,
      })
    } else if (ev.type === 'question.withdrawn') {
      broadcastSse('question.withdrawn', ev, 1)
      onNotification?.({
        kind: 'question.withdrawn',
        ...ev,
      })
    } else if (ev.type === 'mode.changed') {
      broadcastSse('mode.changed', ev, 1)
    }
  }

  async function dispose() {
    clearInterval(heartbeatTimer)
    offAdapter?.()
    while (webServerDisposers.length > 0) {
      const fn = webServerDisposers.pop()
      try {
        fn()
      } catch {
        // Ignore
      }
    }
    if (tunnelSupervisor) await tunnelSupervisor.dispose()
    for (const client of sseClients) {
      try {
        client.res.end()
      } catch {
        // Ignore
      }
    }
    sseClients.clear()
    for (const sock of sockets) {
      sock.destroy()
    }
    sockets.clear()
    await new Promise((resolve) => server.close(() => resolve()))
  }

  return {
    port: actualPort,
    host,
    getPublicUrl: () => publicEndpoint,
    getTunnelStatus: () => tunnelSupervisor?.status() ?? null,
    mountWebServer,
    pushCoordinatorEvent,
    dispose,
  }
}

function isForwardedRelayRequest(req) {
  const headers = req?.headers || {}
  if (headers['x-dsh-via'] || headers['x-dsh-instance']) return true
  return false
}

function isLoopbackHostName(hostname = '') {
  const clean = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1'
}

function isTrustedLocalOrigin(req) {
  const remoteAddr = req?.socket?.remoteAddress
  if (remoteAddr && !isLoopbackAddress(remoteAddr)) return false
  const headers = req?.headers || {}
  const fetchSite = String(headers['sec-fetch-site'] || '').toLowerCase()
  if (fetchSite === 'cross-site') return false
  if (headers.host !== undefined) {
    try {
      const hu = new URL(`http://${String(headers.host).trim()}`)
      if (!isLoopbackHostName(hu.hostname)) return false
    } catch {
      return false
    }
  }
  const origin = headers.origin
  if (!origin) return true
  try {
    const u = new URL(origin)
    return isLoopbackHostName(u.hostname)
  } catch {
    return false
  }
}

function serveStaticFile(rootDir, pathname, res) {
  const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const rootResolved = path.resolve(rootDir)
  const resolved = path.resolve(rootResolved, safeRel)
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return sendJson(res, 403, { error: 'forbidden_path' })
  }
  let target = resolved
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.resolve(rootDir, 'index.html')
  }
  if (!fs.existsSync(target)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Mobile PWA bundle not found')
    return
  }
  const ext = path.extname(target).toLowerCase()
  const mime = MIME_TYPES[ext] || 'application/octet-stream'
  res.writeHead(200, { 'Content-Type': mime })
  fs.createReadStream(target).pipe(res)
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'"
  )
}

function classifyHttpError(err) {
  if (err instanceof URIError) {
    return { status: 400, error: 'invalid_uri' }
  }
  const msg = String(err?.message || '')
  if (msg === 'payload_too_large') {
    return { status: 413, error: 'payload_too_large' }
  }
  if (msg === 'invalid_json') {
    return { status: 400, error: 'invalid_json' }
  }
  if (/^(Invalid .+ URL|.+ URL must use https:|.+ URL cannot target loopback)/i.test(msg)) {
    return { status: 400, error: msg }
  }
  return { status: 500, error: 'internal_error' }
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return
  if (res.headersSent) {
    try { res.end() } catch {}
    return
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(data))
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    let bytes = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      if (tooLarge) return
      bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk))
      if (bytes > 256 * 1024) {
        tooLarge = true
        if (bytes > 4 * 1024 * 1024) {
          req.destroy()
          reject(new Error('payload_too_large'))
        }
        return
      }
      raw += chunk
    })
    req.on('end', () => { if (tooLarge) reject(new Error('payload_too_large')); else resolve(raw) })
    req.on('error', (err) => { if (!tooLarge) reject(err) })
  })
}

async function readJsonBody(req) {
  const raw = await readRawBody(req)
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('invalid_json')
  }
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8')
  const bufB = Buffer.from(String(b ?? ''), 'utf8')
  if (bufA.length === 0 || bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || ''
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }
  return ''
}

function isLoopbackAddress(ip = '') {
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1' ||
    ip === 'localhost'
  )
}

function resolveLanIp() {
  const nets = os.networkInterfaces()
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address
    }
  }
  return '127.0.0.1'
}
