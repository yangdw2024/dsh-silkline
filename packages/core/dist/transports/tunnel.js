import { execFile, spawn } from 'node:child_process'
import net from 'node:net'

const BACKOFF_MS = [1000, 2000, 5000, 15000, 30000]

/**
 * Supervised Tunnel Lifecycle (`lan` | `tailscale` | `cloudflare-tunnel`).
 * Isolates child tunnel crashes with bounded exponential backoff, live reconfiguration,
 * Tailscale Serve inspection, and clean SIGTERM/SIGKILL disposal.
 */
export function createTunnelSupervisor({
  transport = 'lan',
  localPort,
  cloudflareTunnelToken,
  cloudflarePublicHostname,
  logger,
  onUrlChange,
}) {
  let disposed = false
  let child = null
  let restartTimer = null
  let currentTransport = transport
  let currentCfToken = cloudflareTunnelToken
  let currentCfHost = cloudflarePublicHostname
  let state = currentTransport === 'lan' ? 'off' : 'starting'
  let publicUrl = null
  let restarts = 0
  let lastError = null
  let tailscaleDetail = null

  function setStatus(nextState, nextUrl, errMsg = null) {
    state = nextState
    lastError = errMsg
    if (nextUrl !== undefined && nextUrl !== publicUrl) {
      publicUrl = nextUrl
      onUrlChange?.(publicUrl)
    }
  }

  function status() {
    return {
      transport: currentTransport,
      state,
      url: publicUrl,
      restarts,
      lastError,
      tailscaleDetail,
    }
  }

  async function stopChild() {
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (child && !child.killed) {
      const proc = child
      child = null
      try {
        proc.kill('SIGTERM')
        await new Promise((r) => setTimeout(r, 200))
        if (!proc.killed) proc.kill('SIGKILL')
      } catch {
        // Ignore
      }
    }
  }

  async function start() {
    if (disposed) return status()
    if (currentTransport === 'lan') {
      tailscaleDetail = null
      setStatus('off', null, null)
      return status()
    }
    if (currentTransport === 'tailscale') {
      const ts = await detectTailscaleDetail(localPort)
      tailscaleDetail = ts
      if (ts.url && ts.serveActive) {
        setStatus('connected', ts.url, null)
      } else if (ts.url) {
        setStatus('error', ts.url, 'tailscale_serve_not_configured')
      } else {
        setStatus('error', null, ts.error || 'tailscale_unavailable')
      }
      return status()
    }
    if (currentTransport === 'cloudflare-tunnel') {
      tailscaleDetail = null
      await spawnCloudflareOnce()
      return status()
    }
    return status()
  }

  async function reconfigure(nextOpts = {}) {
    await stopChild()
    if (nextOpts.transport) currentTransport = nextOpts.transport
    if (nextOpts.cloudflareTunnelToken !== undefined) {
      currentCfToken = nextOpts.cloudflareTunnelToken
    }
    if (nextOpts.cloudflarePublicHostname !== undefined) {
      currentCfHost = nextOpts.cloudflarePublicHostname
    }
    restarts = 0
    lastError = null
    setStatus(currentTransport === 'lan' ? 'off' : 'starting', null, null)
    return start()
  }

  function spawnCloudflareOnce() {
    if (disposed) return Promise.resolve(null)
    const localUrl = `http://127.0.0.1:${localPort}`
    const args = currentCfToken
      ? ['tunnel', '--no-autoupdate', 'run', '--token', currentCfToken]
      : ['tunnel', '--no-autoupdate', '--url', localUrl]

    return new Promise((resolve) => {
      let proc
      try {
        proc = spawn('cloudflared', args, { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (err) {
        setStatus('error', null, err?.message || 'cloudflared_not_found')
        logger?.warn?.('[dsh-silkline] cloudflared binary not found; falling back to local listener')
        return resolve(null)
      }

      child = proc
      let settled = false
      const finish = (url) => {
        if (settled) return
        settled = true
        if (url) {
          setStatus('connected', url, null)
        }
        resolve(url)
      }

      proc.on('error', (err) => {
        setStatus('error', null, err?.message || 'cloudflared_spawn_error')
        finish(null)
      })

      proc.on('exit', (code, sig) => {
        if (child === proc) child = null
        if (disposed) return
        const reason = `cloudflared exited (${code ?? sig ?? 'unknown'})`
        setStatus('error', publicUrl, reason)
        scheduleRestart()
        finish(null)
      })

      if (currentCfToken && currentCfHost) {
        setTimeout(() => finish(`https://${currentCfHost}`), 400)
        return
      }

      const onOutput = (chunk) => {
        const text = String(chunk)
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)
        if (match) {
          logger?.warn?.(
            '[dsh-silkline] Quick Tunnel active (ephemeral origin — use Tailscale Serve or Named Tunnel for persistent iOS PWA)'
          )
          finish(match[0])
        }
      }
      proc.stdout?.on('data', onOutput)
      proc.stderr?.on('data', onOutput)
      setTimeout(() => finish(null), 4000)
    })
  }

  function scheduleRestart() {
    if (disposed || restartTimer) return
    const delay = BACKOFF_MS[Math.min(restarts, BACKOFF_MS.length - 1)]
    restarts += 1
    setStatus('starting', publicUrl, lastError)
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (!disposed && currentTransport === 'cloudflare-tunnel') {
        void spawnCloudflareOnce()
      }
    }, delay)
    restartTimer.unref?.()
  }

  async function runSelfCheck({ publicUrl: currentPublicUrl, hasTls = false, imConfig = null } = {}) {
    const checks = []
    const portOpen = await checkTcpPort('127.0.0.1', localPort)
    checks.push({
      id: 'local_port',
      label: `本地监听端口 (${localPort})`,
      status: portOpen ? 'pass' : 'fail',
      detail: portOpen ? `127.0.0.1:${localPort} 正在监听` : `端口 ${localPort} 未响应`,
    })

    if (currentTransport === 'tailscale') {
      const ts = await detectTailscaleDetail(localPort)
      tailscaleDetail = ts
      checks.push({
        id: 'tailscale',
        label: 'Tailscale Serve HTTPS 穿透',
        status: ts.url && ts.serveActive ? 'pass' : ts.url ? 'warn' : 'fail',
        detail:
          ts.url && ts.serveActive
            ? `已转发至 ${ts.url}`
            : ts.url
              ? `节点在线 (${ts.dnsName})，但未检测到 tailscale serve 指向 ${localPort}。请运行: tailscale serve --bg ${localPort}`
              : ts.error || '未检测到 Tailscale CLI 或未登录',
      })
    } else if (currentTransport === 'cloudflare-tunnel') {
      const cfReady = state === 'connected' && Boolean(publicUrl)
      checks.push({
        id: 'cloudflare',
        label: 'Cloudflare Tunnel 穿透',
        status: cfReady ? 'pass' : 'warn',
        detail: cfReady ? `隧道已就绪: ${publicUrl}` : lastError || '隧道连接中或 cloudflared 未安装',
      })
    } else {
      checks.push({
        id: 'tunnel_mode',
        label: '当前传输模式',
        status: 'pass',
        detail: 'LAN 直连模式（公网访问请切换 Tailscale 或 Cloudflare Tunnel）',
      })
    }

    const effectiveUrl = currentPublicUrl || publicUrl || ''
    const isHttpsOrLocal =
      effectiveUrl.startsWith('https://') ||
      effectiveUrl.startsWith('http://127.0.0.1') ||
      effectiveUrl.startsWith('http://localhost') ||
      hasTls
    checks.push({
      id: 'e2ee_webcrypto',
      label: 'Web Crypto E2EE / Safari PWA 安全上下文',
      status: isHttpsOrLocal ? 'pass' : 'warn',
      detail: isHttpsOrLocal
        ? '满足安全上下文要求（AES-256-GCM 与 PWA 离线缓存可用）'
        : `当前访问地址为局域网 HTTP (${effectiveUrl})；部分手机浏览器会限制非 HTTPS 的 Web Crypto / PWA 特性，建议启用 Tailscale Serve 或 TLS`,
    })

    const enabledIm = []
    if (imConfig?.bark?.enabled && imConfig.bark?.hasDeviceKey) enabledIm.push('Bark')
    if (imConfig?.telegram?.enabled && imConfig.telegram?.hasBotToken) enabledIm.push('Telegram')
    if (imConfig?.feishu?.enabled && imConfig.feishu?.hasWebhookUrl) enabledIm.push('飞书')
    if (imConfig?.wecom?.enabled && imConfig.wecom?.hasWebhookUrl) enabledIm.push('企业微信')
    checks.push({
      id: 'im_channels',
      label: 'IM 异步推送通道',
      status: enabledIm.length > 0 ? 'pass' : 'warn',
      detail:
        enabledIm.length > 0
          ? `已启用: ${enabledIm.join(' · ')}`
          : '未配置任何 IM 推送通道，离席后仅可通过 PWA 查看审批',
    })

    return {
      ok: checks.every((c) => c.status !== 'fail'),
      checkedAt: Date.now(),
      checks,
    }
  }

  async function dispose() {
    disposed = true
    await stopChild()
    setStatus('off', null, null)
  }

  return {
    start,
    reconfigure,
    runSelfCheck,
    status,
    dispose,
  }
}

function checkTcpPort(host, port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port })
    const done = (ok) => {
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(1200)
    sock.once('connect', () => done(true))
    sock.once('timeout', () => done(false))
    sock.once('error', () => done(false))
  })
}

function execFileJson(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) return resolve({ ok: false, error: err?.message || 'exec_failed' })
      try {
        return resolve({ ok: true, data: JSON.parse(stdout) })
      } catch {
        return resolve({ ok: false, error: 'invalid_json' })
      }
    })
  })
}

async function detectTailscaleDetail(port) {
  const statusRes = await execFileJson('tailscale', ['status', '--json'])
  if (!statusRes.ok) {
    return { url: null, serveActive: false, dnsName: null, error: 'tailscale_unavailable' }
  }
  const dnsName = statusRes.data?.Self?.DNSName?.replace(/\.$/, '') || null
  if (!dnsName) {
    return { url: null, serveActive: false, dnsName: null, error: 'tailscale_not_logged_in' }
  }
  const serveRes = await execFileJson('tailscale', ['serve', 'status', '--json'])
  let serveActive = false
  if (serveRes.ok && serveRes.data) {
    const serialized = JSON.stringify(serveRes.data)
    serveActive = serialized.includes(`:${port}`) || serialized.includes(`127.0.0.1:${port}`)
  }
  return {
    url: `https://${dnsName}`,
    serveActive,
    dnsName,
    error: null,
  }
}
