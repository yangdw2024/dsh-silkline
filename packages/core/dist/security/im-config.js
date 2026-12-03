import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true
  const ipVer = net.isIP(h)
  if (ipVer === 4) {
    const parts = h.split('.').map(Number)
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true
    if (parts[0] === 169 && parts[1] === 254) return true
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
    if (parts[0] === 192 && parts[1] === 168) return true
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true
    return false
  }
  if (ipVer === 6) {
    if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
      return true
    }
    if (h.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(h.slice(7))
    }
    return false
  }
  return false
}

function validateOptionalWebhookUrl(rawUrl, label) {
  const s = String(rawUrl || '').trim()
  if (!s) return ''
  let u
  try {
    u = new URL(s)
  } catch {
    throw new Error(`Invalid ${label} URL`)
  }
  if (u.protocol !== 'https:') {
    throw new Error(`${label} URL must use https:`)
  }
  if (isPrivateOrLoopbackHost(u.hostname)) {
    throw new Error(`${label} URL cannot target loopback or private networks`)
  }
  return u.toString()
}

const DEFAULT_IM_CONFIG = {
  notifyOnApproval: true,
  notifyOnQuestion: true,
  notifyOnTurnComplete: true,
  notifyOnTurnError: true,
  highRiskOnlyForBark: false,
  bark: {
    enabled: false,
    serverUrl: 'https://api.day.app',
    deviceKey: '',
  },
  telegram: {
    enabled: false,
    botToken: '',
    chatId: '',
    mode: 'polling', // 'polling' | 'webhook'
    webhookSecret: '',
  },
  feishu: {
    enabled: false,
    webhookUrl: '',
    signingSecret: '',
    verificationToken: '',
    encryptKey: '',
  },
  wecom: {
    enabled: false,
    webhookUrl: '',
  },
}

export function createImConfigStore(config = {}) {
  const stateDir =
    config.stateDir ??
    path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-silkline')
  const storePath = path.join(stateDir, 'im-config.json')
  const listeners = new Set()

  let current = load()

  function merge(base, patch = {}) {
    return {
      notifyOnApproval:
        typeof patch.notifyOnApproval === 'boolean' ? patch.notifyOnApproval : base.notifyOnApproval,
      notifyOnQuestion:
        typeof patch.notifyOnQuestion === 'boolean' ? patch.notifyOnQuestion : base.notifyOnQuestion,
      notifyOnTurnComplete:
        typeof patch.notifyOnTurnComplete === 'boolean'
          ? patch.notifyOnTurnComplete
          : base.notifyOnTurnComplete,
      notifyOnTurnError:
        typeof patch.notifyOnTurnError === 'boolean' ? patch.notifyOnTurnError : base.notifyOnTurnError,
      highRiskOnlyForBark:
        typeof patch.highRiskOnlyForBark === 'boolean'
          ? patch.highRiskOnlyForBark
          : base.highRiskOnlyForBark,
      bark: { ...base.bark, ...(patch.bark || {}) },
      telegram: { ...base.telegram, ...(patch.telegram || {}) },
      feishu: { ...base.feishu, ...(patch.feishu || {}) },
      wecom: { ...base.wecom, ...(patch.wecom || {}) },
    }
  }

  function load() {
    let loaded = merge(DEFAULT_IM_CONFIG, {})
    try {
      if (fs.existsSync(storePath)) {
        const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'))
        loaded = merge(loaded, raw)
      }
    } catch {
      // Ignore corrupt config and use defaults
    }
    if (!loaded.telegram.webhookSecret) {
      loaded.telegram.webhookSecret = crypto.randomBytes(16).toString('hex')
    }
    return loaded
  }

  function save(next) {
    try {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(storePath, `${JSON.stringify(next, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
    } catch {
      // Ignore ephemeral disk errors
    }
  }

  function get() {
    return current
  }

  function getMasked() {
    return {
      notifyOnApproval: current.notifyOnApproval,
      notifyOnQuestion: current.notifyOnQuestion,
      notifyOnTurnComplete: current.notifyOnTurnComplete,
      notifyOnTurnError: current.notifyOnTurnError,
      highRiskOnlyForBark: Boolean(current.highRiskOnlyForBark),
      bark: {
        enabled: Boolean(current.bark.enabled),
        serverUrl: current.bark.serverUrl || 'https://api.day.app',
        hasDeviceKey: Boolean(current.bark.deviceKey),
        deviceKeyMasked: maskSecret(current.bark.deviceKey),
      },
      telegram: {
        enabled: Boolean(current.telegram.enabled),
        hasBotToken: Boolean(current.telegram.botToken),
        botTokenMasked: maskSecret(current.telegram.botToken),
        chatId: current.telegram.chatId || '',
        mode: current.telegram.mode || 'polling',
        webhookSecret: current.telegram.webhookSecret,
      },
      feishu: {
        enabled: Boolean(current.feishu.enabled),
        hasWebhookUrl: Boolean(current.feishu.webhookUrl),
        webhookUrlMasked: maskUrl(current.feishu.webhookUrl),
        hasSigningSecret: Boolean(current.feishu.signingSecret),
        hasVerificationToken: Boolean(current.feishu.verificationToken),
        hasEncryptKey: Boolean(current.feishu.encryptKey),
      },
      wecom: {
        enabled: Boolean(current.wecom.enabled),
        hasWebhookUrl: Boolean(current.wecom.webhookUrl),
        webhookUrlMasked: maskUrl(current.wecom.webhookUrl),
      },
    }
  }

  function update(patch = {}) {
    const cleanPatch = { ...patch }
    // Preserve existing secrets if UI sends blank/masked values
    if (cleanPatch.bark) {
      cleanPatch.bark = { ...cleanPatch.bark }
      if (cleanPatch.bark.deviceKey === '') delete cleanPatch.bark.deviceKey
      if (cleanPatch.bark.serverUrl !== undefined) {
        cleanPatch.bark.serverUrl =
          validateOptionalWebhookUrl(cleanPatch.bark.serverUrl, 'Bark serverUrl') || 'https://api.day.app'
      }
    }
    if (cleanPatch.telegram && cleanPatch.telegram.botToken === '') delete cleanPatch.telegram.botToken
    if (cleanPatch.feishu) {
      cleanPatch.feishu = { ...cleanPatch.feishu }
      if (cleanPatch.feishu.webhookUrl === '') delete cleanPatch.feishu.webhookUrl
      else if (cleanPatch.feishu.webhookUrl !== undefined) {
        cleanPatch.feishu.webhookUrl = validateOptionalWebhookUrl(cleanPatch.feishu.webhookUrl, 'Feishu webhookUrl')
      }
      if (cleanPatch.feishu.signingSecret === '') delete cleanPatch.feishu.signingSecret
      if (cleanPatch.feishu.verificationToken === '') delete cleanPatch.feishu.verificationToken
      if (cleanPatch.feishu.encryptKey === '') delete cleanPatch.feishu.encryptKey
    }
    if (cleanPatch.wecom) {
      cleanPatch.wecom = { ...cleanPatch.wecom }
      if (cleanPatch.wecom.webhookUrl === '') delete cleanPatch.wecom.webhookUrl
      else if (cleanPatch.wecom.webhookUrl !== undefined) {
        cleanPatch.wecom.webhookUrl = validateOptionalWebhookUrl(cleanPatch.wecom.webhookUrl, 'WeCom webhookUrl')
      }
    }

    current = merge(current, cleanPatch)
    if (!current.telegram.webhookSecret) {
      current.telegram.webhookSecret = crypto.randomBytes(16).toString('hex')
    }
    save(current)
    for (const fn of listeners) {
      try {
        fn(current)
      } catch {
        // Isolate subscriber errors
      }
    }
    return current
  }

  function onChange(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  return {
    get,
    getMasked,
    update,
    onChange,
  }
}

function maskSecret(val) {
  if (!val || typeof val !== 'string') return ''
  if (val.length <= 6) return '***'
  return `${val.slice(0, 3)}***${val.slice(-3)}`
}

function maskUrl(val) {
  if (!val || typeof val !== 'string') return ''
  try {
    const u = new URL(val)
    return `${u.origin}${u.pathname.slice(0, 12)}...`
  } catch {
    return '***'
  }
}
