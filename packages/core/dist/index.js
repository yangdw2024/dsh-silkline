import { createDshV02Adapter } from './adapters/dsh-v02.js'
import { createApprovalCoordinator } from './approval/coordinator.js'
import { createQuestionCoordinator } from './questions/coordinator.js'
import { createAuthGuard } from './security/auth.js'
import { createImConfigStore } from './security/im-config.js'
import { startTransport } from './transports/server.js'

export const name = 'dsh-silkline'

/**
 * Explicit Cordis service dependency declaration (array form required by Cordis 4.x).
 * Optional services (`webServer`, `sessionProjections`, `agents`, `approval`, etc.) are resolved lazily or via `ctx.inject`.
 */
export const inject = []

export const DEFAULT_CONFIG = {
  host: '127.0.0.1',
  port: 3091,
  transport: 'lan', // 'lan' | 'tailscale' | 'cloudflare-tunnel'
  approvalMode: 'concurrent', // 'concurrent' | 'companion' | 'takeover'
  approvalTimeoutSec: 180,
  defaultDeviceLevel: 1, // 1 | 2 | 3
  pairingTtlSec: 60,
}

/**
 * Functional Cordis plugin entry (`export function apply(ctx, config)`).
 * Registers `ctx.silklineBridge` seam for downstream consumers (`dsh-silkline/im`) and
 * binds all timers, sockets, and subprocesses inside `ctx.effect()`.
 */
export function apply(ctx, userConfig = {}) {
  const config = { ...DEFAULT_CONFIG, ...userConfig }
  const notificationListeners = new Set()
  const imCallbackHandlers = new Map() // channel -> async (payload) => result
  let imTester = null

  const adapter = createDshV02Adapter(ctx, {
    maxEventsPerSession: config.maxEventsPerSession ?? 500,
  })
  const auth = createAuthGuard(config)
  const imConfigStore = createImConfigStore(config)

  let transportRef = null

  const coordinator = createApprovalCoordinator({
    adapter,
    approvalTimeoutSec: config.approvalTimeoutSec,
    initialMode: config.approvalMode,
    onEvent: (ev) => {
      transportRef?.pushCoordinatorEvent(ev)
    },
  })

  const questionCoordinator = createQuestionCoordinator({
    adapter,
    onEvent: (ev) => {
      transportRef?.pushCoordinatorEvent(ev)
    },
  })

  const bridgeService = {
    getPublicUrl: () => transportRef?.getPublicUrl() ?? null,
    getPort: () => transportRef?.port ?? null,
    getTunnelStatus: () => transportRef?.getTunnelStatus() ?? null,
    auth,
    coordinator,
    questionCoordinator,
    adapter,
    imConfigStore,
    onNotification(fn) {
      notificationListeners.add(fn)
      return () => notificationListeners.delete(fn)
    },
    registerImCallback(channel, handler) {
      imCallbackHandlers.set(channel, handler)
      return () => {
        if (imCallbackHandlers.get(channel) === handler) {
          imCallbackHandlers.delete(channel)
        }
      }
    },
    async dispatchImCallback(channel, payload) {
      const handler = imCallbackHandlers.get(channel)
      if (!handler) return { handled: false, error: 'im_channel_not_registered' }
      return handler(payload)
    },
    registerImTester(fn) {
      imTester = fn
      return () => {
        if (imTester === fn) imTester = null
      }
    },
    async testImChannel(channel) {
      if (typeof imTester !== 'function') {
        return { ok: false, error: 'im_plugin_not_loaded' }
      }
      return imTester(channel)
    },
  }

  if (typeof ctx?.provide === 'function') {
    ctx.provide('silklineBridge', bridgeService)
  }
  ctx.silklineBridge = bridgeService

  const readyPromise = startTransport({
    config,
    adapter,
    auth,
    coordinator,
    questionCoordinator,
    imConfigStore,
    onImCallback: (channel, payload) => bridgeService.dispatchImCallback(channel, payload),
    onImTest: (channel) => bridgeService.testImChannel(channel),
    onNotification: (note) => {
      for (const listener of notificationListeners) {
        try {
          listener(note)
        } catch {
          // Isolate consumer failures
        }
      }
    },
  })
    .then((handle) => {
      transportRef = handle
      return handle
    })
    .catch((err) => {
      const logger = typeof ctx?.logger === 'function' ? ctx.logger('dsh-silkline') : config.logger
      logger?.error?.(`[dsh-silkline] transport startup failed: ${err?.message || err}`)
      return null
    })

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['webServer'], (wsCtx) => {
      if (!wsCtx?.webServer) return undefined
      let disposeRoute = null
      let cancelled = false
      void readyPromise.then((handle) => {
        if (!cancelled && handle?.mountWebServer) {
          disposeRoute = handle.mountWebServer(wsCtx.webServer)
        }
      })
      return () => {
        cancelled = true
        if (typeof disposeRoute === 'function') disposeRoute()
      }
    })
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => {
      return async () => {
        notificationListeners.clear()
        imCallbackHandlers.clear()
        imTester = null
        questionCoordinator.dispose()
        coordinator.dispose()
        auth.dispose()
        adapter.dispose()
        const resolved = await readyPromise.catch(() => null)
        if (resolved) await resolved.dispose()
      }
    })
  }

  return {
    ready: readyPromise,
    bridge: bridgeService,
  }
}
