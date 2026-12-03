import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateDeviceKey } from './e2ee.js'

/**
 * Zero-Trust Pairing & L1-L3 RBAC Guard
 * - Single-use short-TTL QR tickets + 6-digit Headless OTP confirmation
 * - Persists ONLY SHA-256 token hashes (mode 0600)
 * - Rate-limits failed pairing/auth attempts per IP
 */
export function createAuthGuard(config = {}) {
  const pairingTtlMs = (config.pairingTtlSec ?? 60) * 1000
  const defaultLevel = config.defaultDeviceLevel ?? 1
  const stateDir =
    config.stateDir ??
    path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-silkline')
  const storePath = path.join(stateDir, 'devices.json')

  const pendingPairings = new Map() // pairingId -> { id, secretHash, otp, deviceName, requestedLevel, createdAt, expiresAt, status, issuedToken? }
  const devices = new Map() // deviceId -> { id, name, tokenHash, level, createdAt, lastSeenAt, revokedAt }
  const rateBuckets = new Map() // ip -> { count, resetAt }
  const pairRequestBuckets = new Map() // ip -> { count, resetAt }
  const MAX_PENDING_PAIRINGS = config.maxPendingPairings ?? 20
  const MAX_PAIR_REQUESTS_PER_MIN = config.maxPairRequestsPerMin ?? 10

  loadDevices()

  const sweepTimer = setInterval(() => {
    const now = Date.now()
    for (const [id, ticket] of pendingPairings) {
      if (now > ticket.expiresAt + 30_000) {
        pendingPairings.delete(id)
      }
    }
    for (const [ip, bucket] of rateBuckets) {
      if (now > bucket.resetAt) rateBuckets.delete(ip)
    }
    for (const [ip, bucket] of pairRequestBuckets) {
      if (now > bucket.resetAt) pairRequestBuckets.delete(ip)
    }
  }, 15_000)
  sweepTimer.unref?.()

  function sha256(input) {
    return crypto.createHash('sha256').update(String(input)).digest('hex')
  }

  function loadDevices() {
    try {
      if (!fs.existsSync(storePath)) return
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'))
      if (Array.isArray(parsed?.devices)) {
        for (const dev of parsed.devices) {
          if (dev?.id && dev?.tokenHash) devices.set(dev.id, dev)
        }
      }
    } catch {
      // Start with empty registry if corrupted
    }
  }

  function saveDevices() {
    try {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
      const payload = JSON.stringify({ version: 1, devices: Array.from(devices.values()) }, null, 2)
      fs.writeFileSync(storePath, payload, { encoding: 'utf8', mode: 0o600 })
    } catch {
      // Non-fatal in ephemeral environments
    }
  }

  function checkRateLimit(ip = 'unknown') {
    const now = Date.now()
    let bucket = rateBuckets.get(ip)
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + 60_000 }
      rateBuckets.set(ip, bucket)
    }
    return bucket.count < 8
  }

  function recordFailure(ip = 'unknown') {
    const now = Date.now()
    let bucket = rateBuckets.get(ip)
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + 60_000 }
      rateBuckets.set(ip, bucket)
    }
    bucket.count += 1
  }

  /**
   * Initiates a 60-second single-use pairing session.
   * Returns { pairingId, secret, otp, qrFragment, expiresAt }.
   */
  function createPairingTicket({ deviceName = 'Mobile Browser', level = defaultLevel, ip = null } = {}) {
    const now = Date.now()
    for (const [existingId, existing] of pendingPairings) {
      if (now > existing.expiresAt) pendingPairings.delete(existingId)
    }
    if (ip) {
      let bucket = pairRequestBuckets.get(ip)
      if (!bucket || now > bucket.resetAt) {
        bucket = { count: 0, resetAt: now + 60_000 }
        pairRequestBuckets.set(ip, bucket)
      }
      if (bucket.count >= MAX_PAIR_REQUESTS_PER_MIN) {
        return { ok: false, status: 429, error: 'pair_rate_limited' }
      }
      bucket.count += 1
    }
    let activePending = 0
    for (const ticket of pendingPairings.values()) {
      if (ticket.status === 'pending' && now <= ticket.expiresAt) activePending += 1
    }
    if (activePending >= MAX_PENDING_PAIRINGS) {
      return { ok: false, status: 429, error: 'pairing_queue_full' }
    }

    const id = `pair_${crypto.randomBytes(8).toString('hex')}`
    const secret = crypto.randomBytes(24).toString('base64url')
    const otp = String(crypto.randomInt(100000, 999999))
    const normalizedLevel = clampLevel(level)

    const record = {
      id,
      secretHash: sha256(secret),
      otp,
      deviceName: String(deviceName).slice(0, 64),
      level: normalizedLevel,
      createdAt: now,
      expiresAt: now + pairingTtlMs,
      status: 'pending', // 'pending' | 'approved' | 'redeemed' | 'expired' | 'rejected'
      issuedToken: null,
      deviceId: null,
    }
    pendingPairings.set(id, record)

    return {
      pairingId: id,
      secret,
      otp,
      level: normalizedLevel,
      expiresAt: record.expiresAt,
      qrFragment: `#pair=${id}.${secret}`,
    }
  }

  /**
   * Host-side explicit confirmation (via Desktop loopback UI or Headless CLI OTP).
   */
  function confirmPairing({ pairingId, otp, level } = {}) {
    const now = Date.now()
    let target = pairingId ? pendingPairings.get(pairingId) : undefined
    if (!target && otp) {
      for (const candidate of pendingPairings.values()) {
        if (candidate.status === 'pending' && candidate.otp === String(otp).trim()) {
          target = candidate
          break
        }
      }
    }
    if (!target) {
      return { ok: false, error: 'pairing_not_found' }
    }
    if (now > target.expiresAt) {
      target.status = 'expired'
      return { ok: false, error: 'pairing_expired' }
    }
    if (target.status !== 'pending') {
      return { ok: false, error: `invalid_status_${target.status}` }
    }

    const grantedLevel = level !== undefined ? clampLevel(level) : target.level
    const rawToken = `silk_${crypto.randomBytes(32).toString('base64url')}`
    const deviceKey = generateDeviceKey()
    const deviceId = `dev_${crypto.randomBytes(6).toString('hex')}`

    const device = {
      id: deviceId,
      name: target.deviceName,
      tokenHash: sha256(rawToken),
      deviceKey,
      level: grantedLevel,
      createdAt: now,
      lastSeenAt: now,
      revokedAt: null,
    }
    devices.set(deviceId, device)
    saveDevices()

    target.status = 'approved'
    target.level = grantedLevel
    target.issuedToken = rawToken
    target.issuedDeviceKey = deviceKey
    target.deviceId = deviceId

    return {
      ok: true,
      deviceId,
      deviceName: device.name,
      level: grantedLevel,
    }
  }

  function rejectPairing({ pairingId, otp } = {}) {
    let target = pairingId ? pendingPairings.get(pairingId) : undefined
    if (!target && otp) {
      for (const candidate of pendingPairings.values()) {
        if (candidate.status === 'pending' && candidate.otp === String(otp).trim()) {
          target = candidate
          break
        }
      }
    }
    if (!target) return { ok: false, error: 'pairing_not_found' }
    if (target.status !== 'pending') return { ok: false, error: `invalid_status_${target.status}` }
    target.status = 'rejected'
    target.issuedToken = null
    target.issuedDeviceKey = null
    return { ok: true, pairingId: target.id }
  }

  /**
   * Mobile client redeems an approved single-use ticket using its secret.
   * Token & deviceKey are returned ONCE and immediately wiped from ticket memory.
   */
  function redeemPairing(pairingId, secret, ip = 'unknown') {
    if (!checkRateLimit(ip)) {
      return { ok: false, status: 429, error: 'rate_limited' }
    }
    const target = pendingPairings.get(pairingId)
    if (!target) {
      recordFailure(ip)
      return { ok: false, status: 404, error: 'pairing_not_found' }
    }
    if (Date.now() > target.expiresAt) {
      target.status = 'expired'
      target.issuedToken = null
      target.issuedDeviceKey = null
      return { ok: false, status: 410, error: 'pairing_expired' }
    }
    const expectedBuf = Buffer.from(target.secretHash, 'hex')
    const providedBuf = Buffer.from(sha256(secret), 'hex')
    if (
      expectedBuf.length !== providedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      recordFailure(ip)
      return { ok: false, status: 403, error: 'invalid_secret' }
    }

    if (target.status === 'pending') {
      return {
        ok: true,
        pending: true,
        pairingId: target.id,
        expiresAt: target.expiresAt,
      }
    }
    if (target.status !== 'approved' || !target.issuedToken) {
      return { ok: false, status: 409, error: `pairing_${target.status}` }
    }

    const token = target.issuedToken
    const deviceKey = target.issuedDeviceKey || null
    target.issuedToken = null // Single-use wipe!
    target.issuedDeviceKey = null
    target.status = 'redeemed'

    return {
      ok: true,
      pending: false,
      deviceId: target.deviceId,
      deviceName: target.deviceName,
      level: target.level,
      token,
      ...(deviceKey ? { deviceKey } : {}),
    }
  }

  function authenticateToken(rawToken, ip = 'unknown', userAgent = '') {
    if (!rawToken) return null
    if (!checkRateLimit(ip)) return { rateLimited: true }

    const candidateHash = Buffer.from(sha256(rawToken), 'hex')
    for (const dev of devices.values()) {
      if (dev.revokedAt) continue
      const storedBuf = Buffer.from(dev.tokenHash, 'hex')
      if (
        storedBuf.length === candidateHash.length &&
        crypto.timingSafeEqual(storedBuf, candidateHash)
      ) {
        dev.lastSeenAt = Date.now()
        if (ip && ip !== 'unknown') dev.lastIp = String(ip).slice(0, 64)
        if (userAgent) dev.userAgent = String(userAgent).slice(0, 140)
        return {
          id: dev.id,
          name: dev.name,
          level: dev.level,
          deviceKey: dev.deviceKey || null,
        }
      }
    }
    recordFailure(ip)
    return null
  }

  function listDevices() {
    const now = Date.now()
    return Array.from(devices.values()).map(({ tokenHash: _omit, deviceKey: _omitKey, ...safe }) => ({
      ...safe,
      online: !safe.revokedAt && Number.isFinite(safe.lastSeenAt) && now - safe.lastSeenAt < 90_000,
    }))
  }

  function listPendingPairings() {
    const now = Date.now()
    const out = []
    for (const p of pendingPairings.values()) {
      if (p.status === 'pending' && now <= p.expiresAt) {
        out.push({
          id: p.id,
          otp: p.otp,
          deviceName: p.deviceName,
          level: p.level,
          expiresAt: p.expiresAt,
        })
      }
    }
    return out
  }

  function updateDeviceLevel(deviceId, newLevel) {
    const dev = devices.get(deviceId)
    if (!dev || dev.revokedAt) return false
    dev.level = clampLevel(newLevel)
    saveDevices()
    return true
  }

  function revokeDevice(deviceId) {
    const dev = devices.get(deviceId)
    if (!dev) return false
    dev.revokedAt = Date.now()
    saveDevices()
    return true
  }

  function revokeAllDevices() {
    const now = Date.now()
    let count = 0
    for (const dev of devices.values()) {
      if (!dev.revokedAt) {
        dev.revokedAt = now
        count += 1
      }
    }
    if (count > 0) saveDevices()
    return count
  }

  function dispose() {
    clearInterval(sweepTimer)
    pendingPairings.clear()
  }

  return {
    createPairingTicket,
    confirmPairing,
    rejectPairing,
    redeemPairing,
    authenticateToken,
    listDevices,
    listPendingPairings,
    updateDeviceLevel,
    revokeDevice,
    revokeAllDevices,
    stateDir,
    dispose,
  }
}

function clampLevel(val) {
  const n = Number(val)
  if (n >= 3) return 3
  if (n === 2) return 2
  return 1
}
