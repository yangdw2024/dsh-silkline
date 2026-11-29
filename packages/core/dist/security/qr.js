/**
 * Zero-dependency pure-JS QR Code SVG generator (Byte mode, ECC Level M, Versions 1..10).
 * Supports up to 213 UTF-8 bytes (more than enough for LAN/Tailscale/CF pairing URLs).
 */

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount)
  const res = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ res[0]
    res.copyWithin(0, 1)
    res[ecCount - 1] = 0
    for (let j = 0; j < ecCount; j++) {
      res[j] ^= gfMul(gen[j + 1], factor)
    }
  }
  return res
}

// Level M tables for Versions 1..10: [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
const VERSION_TABLE = [
  null,
  [26, 10, 1, 16, 0, 0, []],
  [44, 16, 1, 28, 0, 0, [6, 18]],
  [70, 26, 1, 44, 0, 0, [6, 22]],
  [100, 18, 2, 32, 0, 0, [6, 26]],
  [134, 24, 2, 43, 0, 0, [6, 30]],
  [172, 16, 4, 27, 0, 0, [6, 34]],
  [196, 18, 4, 31, 0, 0, [6, 22, 38]],
  [242, 22, 2, 38, 2, 39, [6, 24, 42]],
  [292, 22, 3, 36, 2, 37, [6, 26, 46]],
  [346, 26, 4, 43, 1, 44, [6, 28, 50]],
]

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_TABLE[v]
    const totalDataBits = (g1b * g1d + g2b * g2d) * 8
    const charCountBits = v >= 10 ? 16 : 8
    const neededBits = 4 + charCountBits + byteLen * 8
    if (neededBits <= totalDataBits) return v
  }
  throw new Error('qr_payload_too_long')
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_TABLE[version]
  const totalData = g1b * g1d + g2b * g2d
  const bits = []
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, version >= 10 ? 16 : 8)
  for (const b of bytes) pushBits(b, 8)

  const maxBits = totalData * 8
  const term = Math.min(4, maxBits - bits.length)
  pushBits(0, term)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (data.length < totalData) {
    data.push(padBytes[padIdx % 2])
    padIdx += 1
  }

  const blocks = []
  const ecs = []
  let offset = 0
  for (let i = 0; i < g1b; i++) {
    const slice = data.slice(offset, offset + g1d)
    offset += g1d
    blocks.push(slice)
    ecs.push(rsComputeEcc(slice, ecPerBlock))
  }
  for (let i = 0; i < g2b; i++) {
    const slice = data.slice(offset, offset + g2d)
    offset += g2d
    blocks.push(slice)
    ecs.push(rsComputeEcc(slice, ecPerBlock))
  }

  const interleaved = []
  const maxDataLen = Math.max(g1d, g2d)
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) if (i < b.length) interleaved.push(b[i])
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecs) interleaved.push(ec[i])
  }
  return interleaved
}

function createMatrix(version) {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Int8Array(size).fill(-1))
  const reserved = Array.from({ length: size }, () => new Uint8Array(size))

  const setModule = (r, c, val, isFunc = true) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r][c] = val ? 1 : 0
    if (isFunc) reserved[r][c] = 1
  }

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr
        const c = c0 + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inBox &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setModule(r, c, dark)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setModule(6, i, i % 2 === 0)
    if (!reserved[i][6]) setModule(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const centers = VERSION_TABLE[version][6]
  for (const r0 of centers) {
    for (const c0 of centers) {
      if (reserved[r0][c0]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setModule(r0 + dr, c0 + dc, dark)
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) setModule(8, i, 0)
    if (!reserved[i][8]) setModule(i, 8, 0)
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][size - 1 - i]) setModule(8, size - 1 - i, 0)
    if (!reserved[size - 1 - i][8]) setModule(size - 1 - i, 8, 0)
  }
  setModule(size - 8, 8, 1)

  if (version >= 7) {
    let rem = version
    let vBits = version << 12
    for (let i = 0; i < 6; i++) {
      rem = version
      void rem
    }
    let bch = vBits
    for (let i = 17; i >= 12; i--) {
      if ((bch >>> i) & 1) bch ^= 0x1f25 << (i - 12)
    }
    const verInfo = vBits | bch
    for (let i = 0; i < 18; i++) {
      const bit = (verInfo >>> i) & 1
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setModule(r, c, bit)
      setModule(c, r, bit)
    }
  }

  return { size, modules, reserved }
}

function drawData(size, modules, reserved, codewords) {
  const bits = []
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bits.push((cw >>> b) & 1)
  }
  let bitIdx = 0
  let up = true
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i
      for (const c of [col, col - 1]) {
        if (!reserved[r][c]) {
          modules[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0
        }
      }
    }
    up = !up
  }
}

function applyMaskAndFormat(size, modules, reserved, mask) {
  const cloned = modules.map((row) => Int8Array.from(row))
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ][mask]

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && maskFn(r, c)) cloned[r][c] ^= 1
    }
  }

  // Format bits for ECC Level M (00) + mask (3 bits)
  const data = (0b00 << 3) | mask
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10)
  }
  const formatBits = ((data << 10) | rem) ^ 0x5412

  for (let i = 0; i <= 5; i++) cloned[8][i] = (formatBits >>> i) & 1
  cloned[8][7] = (formatBits >>> 6) & 1
  cloned[8][8] = (formatBits >>> 7) & 1
  cloned[7][8] = (formatBits >>> 8) & 1
  for (let i = 9; i < 15; i++) cloned[14 - i][8] = (formatBits >>> i) & 1

  for (let i = 0; i < 8; i++) cloned[size - 1 - i][8] = (formatBits >>> i) & 1
  for (let i = 8; i < 15; i++) cloned[8][size - 15 + i] = (formatBits >>> i) & 1

  return cloned
}

function penaltyScore(size, mat) {
  let score = 0
  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (mat[r][c] === mat[r][c - 1]) {
        run += 1
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else run = 1
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (mat[r][c] === mat[r - 1][c]) {
        run += 1
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else run = 1
    }
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mat[r][c]
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3
    }
  }
  return score
}

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8')
  const version = chooseVersion(bytes.length)
  const codewords = buildCodewords(bytes, version)
  const { size, modules, reserved } = createMatrix(version)
  drawData(size, modules, reserved, codewords)

  let bestMat = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(size, modules, reserved, mask)
    const s = penaltyScore(size, candidate)
    if (s < bestScore) {
      bestScore = s
      bestMat = candidate
    }
  }
  return { size, version, matrix: bestMat }
}

export function renderQrSvg(text, { margin = 2, darkColor = '#0f172a', lightColor = '#ffffff' } = {}) {
  const { size, matrix } = encodeQrMatrix(text)
  const total = size + margin * 2
  const parts = []
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c] === 1) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`)
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${parts.join('')}" fill="${darkColor}"/></svg>`
}
