// Port of edge-tts 7.3.1 `edge_tts/drm.py` `generate_sec_ms_gec_v2` — the
// Sec-MS-GEC token Edge's read-aloud endpoint started requiring in place of
// the v1 SHA256-only value (v1 now handshakes as 403). Kept line-for-line
// against the reference so a future drift is caught by `drm.test.ts` vectors
// instead of by users' ears.

export const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
export const WIN_EPOCH = 11644473600

const MASK = 0xFFFFFFFFn

const SHA256_INITIAL = [
  0x6A09E667n, 0xBB67AE85n, 0x3C6EF372n, 0xA54FF53An,
  0x510E527Fn, 0x9B05688Cn, 0x1F83D9ABn, 0x5BE0CD19n,
]

const SHA256_STATE = [
  0xFD9FBEA2n, 0x91243CE7n, 0xBE499094n, 0xCD2E1E0An,
  0x6C006F49n, 0x04BD35ABn, 0xFEB0A7E4n, 0x03EFFBD2n,
]

const SHA256_SCHEDULE = [
  0xEB24BF9En, 0x1558691Fn, 0xA0C09EE2n, 0x0CFA32BAn,
  0xA622EE8Cn, 0xD1DD9491n, 0xC0DD25A0n, 0xF9E70AB6n,
  0xF0C31573n, 0x7058CE4En, 0x7188E606n, 0x00E5AB33n,
  0xD258B060n, 0x72766564n,
]

const SHA256_ROUND_CONSTANTS = [
  0x428A2F98n, 0x71374491n, 0xB5C0FBCFn, 0xE9B5DBA5n, 0x3956C25Bn, 0x59F111F1n,
  0x923F82A4n, 0xAB1C5ED5n, 0xD807AA98n, 0x12835B01n, 0x243185BEn, 0x550C7DC3n,
  0x72BE5D74n, 0x80DEB1FEn, 0x9BDC06A7n, 0xC19BF174n, 0xE49B69C1n, 0xEFBE4786n,
  0x0FC19DC6n, 0x240CA1CCn, 0x2DE92C6Fn, 0x4A7484AAn, 0x5CB0A9DCn, 0x76F988DAn,
  0x983E5152n, 0xA831C66Dn, 0xB00327C8n, 0xBF597FC7n, 0xC6E00BF3n, 0xD5A79147n,
  0x06CA6351n, 0x14292967n, 0x27B70A85n, 0x2E1B2138n, 0x4D2C6DFCn, 0x53380D13n,
  0x650A7354n, 0x766A0ABBn, 0x81C2C92En, 0x92722C85n, 0xA2BFE8A1n, 0xA81A664Bn,
  0xC24B8B70n, 0xC76C51A3n, 0xD192E819n, 0xD6990624n, 0xF40E3585n, 0x106AA070n,
  0x19A4C116n, 0x1E376C08n, 0x2748774Cn, 0x34B0BCB5n, 0x391C0CB3n, 0x4ED8AA4An,
  0x5B9CCA4Fn, 0x682E6FF3n, 0x748F82EEn, 0x78A5636Fn, 0x84C87814n, 0x8CC70208n,
  0x90BEFFFAn, 0xA4506CEBn, 0xBEF9A3F7n, 0xC67178F2n,
]

const SHA256_ADJUSTMENT = 0xC9DC06A7n
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
]
const SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80n
const SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0n

const CS64_COEFFICIENTS: [bigint, bigint][] = [
  [0xE82E91B1n, 0xB32700D0n], [0x44DE24C6n, 0x88DFF51Dn],
  [0x3BEB65BCn, 0x29514038n], [0xC89C5933n, 0xB328CBDFn],
  [0x8D1EC211n, 0xD405B4D5n], [0x314EF5D5n, 0x26E55F3Cn],
  [0xE92491B1n, 0x607801C6n], [0xF0A5B9D5n, 0x82B2C1FBn],
  [0x06064CF3n, 0xFA51A3DAn], [0xDA79FA60n, 0x207CC464n],
  [0xBED20560n, 0x3C3C74F3n], [0x89F9C9F8n, 0xD2D14B61n],
  [0x35FA38C6n, 0xBB04A2C1n], [0xCB49E3C6n, 0xC5626167n],
]
const CS64_FACTOR = 0x82893933n
const CS64_ADJUSTMENT0 = 0xF2F90B1An
const CS64_ADJUSTMENT1 = 0x0B1A0000n

const rol16 = (value: bigint): bigint => {
  const v = value & MASK
  return ((v << 16n) | (v >> 16n)) & MASK
}

const sigma0 = (value: bigint): bigint =>
  ((value >> 7n) ^ (value << 25n) ^ (value >> 18n) ^ (value << 14n) ^ (value >> 3n)) & MASK

const sigma1 = (value: bigint): bigint =>
  ((value >> 17n) ^ (value << 15n) ^ (value >> 19n) ^ (value << 13n) ^ (value >> 10n)) & MASK

// SHA-256 compression with an optional resume inside the first block. Rounds
// are unrolled eight at a time with rotating register roles, exactly as the
// reference does — the offsets are load-bearing, not cosmetics.
const sha256Rounds = (state: bigint[], words: bigint[], firstRound = 0): bigint[] => {
  let [a, b, c, d, e, f, g, h] = state
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS
  const aligned = Math.min(64, Math.floor((firstRound + 7) / 8) * 8)

  for (let index = firstRound; index < aligned; index++) {
    const rotE = e * 0x100000001n
    const rotA = a * 0x100000001n
    const t1 = h
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (g ^ (e & (f ^ g)))
      + constants[index]! + words[index]!
    const t2 = ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((a & b) | (c & (a | b)))
    const nextA = (t1 + t2) & MASK
    const nextE = (d + t1) & MASK
    const prev = [a, b, c, d, e, f, g]
    a = nextA
    b = prev[0]!
    c = prev[1]!
    d = prev[2]!
    e = nextE
    f = prev[4]!
    g = prev[5]!
    h = prev[6]!
  }

  for (let index = aligned; index < 64; index += 8) {
    let rotE = e * 0x100000001n
    let rotA = a * 0x100000001n
    let t1 = h
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (g ^ (e & (f ^ g)))
      + constants[index]! + words[index]!
    d = (d + t1) & MASK
    h = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((a & b) | (c & (a | b)))) & MASK

    rotE = d * 0x100000001n
    rotA = h * 0x100000001n
    t1 = g
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (f ^ (d & (e ^ f)))
      + constants[index + 1]! + words[index + 1]!
    c = (c + t1) & MASK
    g = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((h & a) | (b & (h | a)))) & MASK

    rotE = c * 0x100000001n
    rotA = g * 0x100000001n
    t1 = f
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (e ^ (c & (d ^ e)))
      + constants[index + 2]! + words[index + 2]!
    b = (b + t1) & MASK
    f = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((g & h) | (a & (g | h)))) & MASK

    rotE = b * 0x100000001n
    rotA = f * 0x100000001n
    t1 = e
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (d ^ (b & (c ^ d)))
      + constants[index + 3]! + words[index + 3]!
    a = (a + t1) & MASK
    e = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((f & g) | (h & (f | g)))) & MASK

    rotE = a * 0x100000001n
    rotA = e * 0x100000001n
    t1 = d
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (c ^ (a & (b ^ c)))
      + constants[index + 4]! + words[index + 4]!
    h = (h + t1) & MASK
    d = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((e & f) | (g & (e | f)))) & MASK

    rotE = h * 0x100000001n
    rotA = d * 0x100000001n
    t1 = c
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (b ^ (h & (a ^ b)))
      + constants[index + 5]! + words[index + 5]!
    g = (g + t1) & MASK
    c = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((d & e) | (f & (d | e)))) & MASK

    rotE = g * 0x100000001n
    rotA = c * 0x100000001n
    t1 = b
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (a ^ (g & (h ^ a)))
      + constants[index + 6]! + words[index + 6]!
    f = (f + t1) & MASK
    b = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((c & d) | (e & (c | d)))) & MASK

    rotE = f * 0x100000001n
    rotA = b * 0x100000001n
    t1 = a
      + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n))
      + (h ^ (f & (g ^ h)))
      + constants[index + 7]! + words[index + 7]!
    e = (e + t1) & MASK
    a = (t1
      + ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n))
      + ((b & c) | (d & (b | c)))) & MASK
  }

  return [a, b, c, d, e, f, g, h]
}

const expandSha256Schedule = (words: bigint[], firstWord = 16): void => {
  for (let index = firstWord; index < 64; index++) {
    const x = words[index - 2]!
    const y = words[index - 15]!
    const s1 = (x >> 17n) ^ (x << 15n) ^ (x >> 19n) ^ (x << 13n) ^ (x >> 10n)
    const s0 = (y >> 7n) ^ (y << 25n) ^ (y >> 18n) ^ (y << 14n) ^ (y >> 3n)
    words.push((s1 + words[index - 7]! + s0 + words[index - 16]!) & MASK)
  }
}

const u32be = (data: Uint8Array, offset: number, length: number): bigint => {
  let value = 0n
  for (let i = 0; i < length; i++) value = (value << 8n) | BigInt(data[offset + i]!)
  return value
}

const sha256Init = (data: Uint8Array): bigint[] => {
  const words: bigint[] = new Array<bigint>(14).fill(0n)
  words.push(u32be(data, 0, 3))
  words.push(u32be(data, 3, 4))
  for (let index = 16; index < 30; index++) {
    let value = SHA256_SCHEDULE[index - 16]!
    if (index - 2 >= 14) {
      value += index === 16
        ? (sigma1(words[index - 2]!) ^ SHA256_SIGMA1_ADJUSTMENT)
        : sigma1(words[index - 2]!)
    }
    if (index - 7 >= 14) value += words[index - 7]!
    if (index - 15 >= 14) {
      value += index === 29
        ? (sigma0(words[index - 15]!) ^ SHA256_SIGMA0_ADJUSTMENT)
        : sigma0(words[index - 15]!)
    }
    words.push(value & MASK)
  }
  words.push((sigma1(words[28]!) + words[23]! + sigma0(words[15]!)
    + words[14]! + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]!) & MASK)
  expandSha256Schedule(words, 31)
  const working = sha256Rounds(SHA256_STATE, words, 14)
  return SHA256_INITIAL.map((x, i) => (x + working[i]!) & MASK)
}

const sha256Digest = (data: Uint8Array): Uint8Array => {
  if (data.length < 7) throw new Error('Token salt must contain at least seven bytes')
  const length = 57 + data.length
  const padLength = ((55 - length) % 64 + 64) % 64
  const tail = new Uint8Array(1 + padLength + 8)
  tail[0] = 0x80
  new DataView(tail.buffer).setBigUint64(1 + padLength, BigInt(length * 8), false)
  const padded = new Uint8Array(data.length - 7 + tail.length)
  padded.set(data.subarray(7), 0)
  padded.set(tail, data.length - 7)

  let state = sha256Init(data.subarray(0, 7))
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: bigint[] = []
    for (let i = 0; i < 16; i++) words.push(u32be(padded, offset + i * 4, 4))
    expandSha256Schedule(words)
    const working = sha256Rounds(state, words)
    state = state.map((x, i) => (x + working[i]!) & MASK)
  }
  const out = new Uint8Array(32)
  const view = new DataView(out.buffer)
  state.forEach((word, i) => view.setUint32(i * 4, Number(word), false))
  return out
}

const wordsLe4Even = (data: Uint8Array): bigint[] => {
  const pad = (4 - (data.length % 4)) % 4
  const padded = new Uint8Array(data.length + pad)
  padded.set(data)
  if (!padded.length) return []
  const words: bigint[] = []
  for (let i = 0; i < padded.length; i += 4) {
    words.push(BigInt(padded[i]!) | (BigInt(padded[i + 1]!) << 8n)
      | (BigInt(padded[i + 2]!) << 16n) | (BigInt(padded[i + 3]!) << 24n))
  }
  if (words.length % 2) words.push(0n)
  return words
}

const cs64Digest = (data: Uint8Array, digest: Uint8Array): string => {
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  let keyA = BigInt(view.getUint32(0, true)) | 1n
  let keyB = BigInt(view.getUint32(4, true)) | 1n
  const factors = [(keyA * CS64_FACTOR) & MASK, (keyB * CS64_FACTOR) & MASK]
  const terms = CS64_COEFFICIENTS.map((coeff, index) =>
    (coeff[0] * factors[index % 2]!) & MASK)
  const offsets = CS64_COEFFICIENTS.map(coeff => coeff[1])

  const withZero = new Uint8Array(data.length + 1)
  withZero.set(data, 1)
  for (const [index, word] of wordsLe4Even(withZero).entries()) {
    let term = word * (index % 2 === 0 ? keyA : keyB)
    let offset = rol16(word) * (index % 2 === 0 ? 0xEF0569FBn : 0xC31713DBn)
    if (index === 0) {
      term += CS64_ADJUSTMENT0 * factors[0]!
      offset += CS64_ADJUSTMENT1
    }
    terms.push(term & MASK)
    offsets.push(offset & MASK)
  }

  let swapAcc = 0n
  let swapLast = 0n
  let state = 0n
  let acc = 0n
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index]!
    const y = terms[index + 1]!
    let t = rol16((offsets[index]! + x) & MASK)
    let q = (t * 0x76F50F34n) & MASK
    swapAcc += (rol16(q) * 0xC3EFEA97n + q) & MASK
    t = rol16((offsets[index + 1]! + y) & MASK)
    q = (t * 0x1881CE3Cn) & MASK
    swapLast = (rol16(q) * 0x35BD1EC9n + q) & MASK
    swapAcc = (swapAcc + swapLast) & MASK

    state = (state * keyA + x) & MASK
    state = (rol16(state) * 0xCF98B111n) & MASK
    state = (rol16(state) * 0x87085B9Fn) & MASK
    state = (rol16(state) * 0x12CEB96Dn) & MASK
    state = (rol16(state) * 0x257E1D83n) & MASK
    acc += state
    t = (state * keyB + y) & MASK
    t = (rol16(t) * 0xA27416F5n) & MASK
    t = (rol16(t) * 0xD38396FFn) & MASK
    state = (rol16((rol16(t) * 0x7C932B89n) & MASK) * 0xBFA49F69n) & MASK
    acc = (acc + state) & MASK
  }

  const w0 = swapLast ^ state
  const w1 = swapAcc ^ acc
  const out = new Uint8Array(8)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, Number(w0 & MASK), true)
  outView.setUint32(4, Number(w1 & MASK), true)
  return hexUpper(out)
}

const hexUpper = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('hex').toUpperCase()

export const generateSecMsGec = (unixTimestamp?: number): string => {
  let ticks = unixTimestamp === undefined ? Date.now() / 1000 : unixTimestamp
  ticks += WIN_EPOCH
  ticks -= ticks % 300
  ticks *= 1e9 / 100
  const data = Buffer.from(`${ticks.toFixed(0)}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  const digest = sha256Digest(data)
  const cs64 = cs64Digest(data, digest)
  return `${cs64}-${hexUpper(digest)}`
}
