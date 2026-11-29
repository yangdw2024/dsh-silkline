import crypto from 'node:crypto'

export const SILKLINE_PROTO_VERSION = 2
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const REPLAY_WINDOW_MS = 5 * 60 * 1000
const MAX_NONCE_CACHE = 4096

export function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url')
}

export function b64urlDecode(text) {
  const str = String(text || '')
  if (!str || !/^[A-Za-z0-9_-]*={0,2}$/.test(str)) {
    throw new Error('invalid_base64url')
  }
  return Buffer.from(str, 'base64url')
}

export function generateDeviceKey() {
  return b64urlEncode(crypto.randomBytes(KEY_BYTES))
}

function hkdf32(ikm, info) {
  return Buffer.from(
    crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), KEY_BYTES)
  )
}

export function deriveSilklineKeys(deviceKeyB64) {
  const ikm = b64urlDecode(deviceKeyB64)
  if (ikm.length !== KEY_BYTES) {
    throw new Error('device_key_invalid_length')
  }
  return {
    up: hkdf32(ikm, 'silkline-v2|up'),
    down: hkdf32(ikm, 'silkline-v2|down'),
  }
}

export function buildHttpAad(direction, method, pathname, ts) {
  return Buffer.from(`${direction}|${String(method || 'GET').toUpperCase()}|${pathname}|${ts}`, 'utf8')
}

export function buildSseAad(eventType, ts) {
  return Buffer.from(`sse|${eventType}|${ts}`, 'utf8')
}

export function sealEnvelope(key, plainObj, aadBuf, ts = Date.now()) {
  const nonce = crypto.randomBytes(NONCE_BYTES)
  const plain = Buffer.from(JSON.stringify(plainObj ?? {}), 'utf8')
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES })
  if (aadBuf) cipher.setAAD(aadBuf)
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  return {
    v: SILKLINE_PROTO_VERSION,
    ts,
    n: b64urlEncode(nonce),
    c: b64urlEncode(ct),
  }
}

export function openEnvelope(key, envelope, aadBuf) {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== SILKLINE_PROTO_VERSION) {
    throw new Error('e2ee_bad_version')
  }
  const nonce = b64urlDecode(envelope.n)
  const packed = b64urlDecode(envelope.c)
  if (nonce.length !== NONCE_BYTES || packed.length < TAG_BYTES) {
    throw new Error('e2ee_malformed_ciphertext')
  }
  const ct = packed.subarray(0, packed.length - TAG_BYTES)
  const tag = packed.subarray(packed.length - TAG_BYTES)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES })
  if (aadBuf) decipher.setAAD(aadBuf)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(ct), decipher.final()])
  return JSON.parse(plain.toString('utf8'))
}

/**
 * Stateful anti-replay & envelope middleware helper.
 */
export function createE2eeSessionManager() {
  const seenNonces = new Map() // `${deviceId}:${nonce}` -> expiresAt

  function checkAndRecordNonce(deviceId, nonce, ts) {
    const now = Date.now()
    if (!Number.isFinite(ts) || Math.abs(now - ts) > REPLAY_WINDOW_MS) {
      return { ok: false, error: 'e2ee_timestamp_skew' }
    }
    if (seenNonces.size >= MAX_NONCE_CACHE) {
      for (const [k, exp] of seenNonces) {
        if (exp <= now) seenNonces.delete(k)
      }
      if (seenNonces.size >= MAX_NONCE_CACHE) {
        const oldest = seenNonces.keys().next().value
        if (oldest) seenNonces.delete(oldest)
      }
    }
    const key = `${deviceId}:${nonce}`
    if (seenNonces.has(key)) {
      return { ok: false, error: 'e2ee_replay_detected' }
    }
    seenNonces.set(key, now + REPLAY_WINDOW_MS)
    return { ok: true }
  }

  function openHttpRequest({ device, method, pathname, envelope }) {
    if (!device?.deviceKey) {
      return { ok: false, status: 400, error: 'e2ee_device_key_missing' }
    }
    if (!envelope || typeof envelope !== 'object' || !envelope.n || !Number.isFinite(envelope.ts)) {
      return { ok: false, status: 400, error: 'e2ee_bad_envelope' }
    }
    const replay = checkAndRecordNonce(device.id, envelope.n, envelope.ts)
    if (!replay.ok) {
      return { ok: false, status: 401, error: replay.error }
    }
    try {
      const keys = deriveSilklineKeys(device.deviceKey)
      const aad = buildHttpAad('up', method, pathname, envelope.ts)
      const body = openEnvelope(keys.up, envelope, aad)
      return { ok: true, body, keys }
    } catch {
      return { ok: false, status: 401, error: 'e2ee_decrypt_failed' }
    }
  }

  function sealHttpResponse({ keys, method, pathname, payload }) {
    const ts = Date.now()
    const aad = buildHttpAad('down', method, pathname, ts)
    return sealEnvelope(keys.down, payload, aad, ts)
  }

  function sealSseFrame({ deviceKey, eventType, payload }) {
    const ts = Date.now()
    const keys = deriveSilklineKeys(deviceKey)
    const aad = buildSseAad(eventType, ts)
    return {
      eventType,
      envelope: sealEnvelope(keys.down, payload, aad, ts),
    }
  }

  return {
    openHttpRequest,
    sealHttpResponse,
    sealSseFrame,
  }
}
