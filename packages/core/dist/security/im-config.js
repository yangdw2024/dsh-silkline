import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
    if (cleanPatch.bark && cleanPatch.bark.deviceKey === '') delete cleanPatch.bark.deviceKey
    if (cleanPatch.telegram && cleanPatch.telegram.botToken === '') delete cleanPatch.telegram.botToken
    if (cleanPatch.feishu) {
      if (cleanPatch.feishu.webhookUrl === '') delete cleanPatch.feishu.webhookUrl
      if (cleanPatch.feishu.signingSecret === '') delete cleanPatch.feishu.signingSecret
      if (cleanPatch.feishu.verificationToken === '') delete cleanPatch.feishu.verificationToken
    }
    if (cleanPatch.wecom && cleanPatch.wecom.webhookUrl === '') delete cleanPatch.wecom.webhookUrl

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
