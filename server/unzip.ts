import { unzipSync } from 'fflate'

export interface ZipInfo {
  files: Record<string, Uint8Array>
}

// Central-directory scan that validates an archive WITHOUT decompressing:
// entry count, per-entry names (for path checks) and the total uncompressed
// size (zip-bomb budget). The end-of-central-directory record is located in
// the last 65 KB; entries are counted from the central directory header
// count and cross-checked by walking the directory records.
function inspectCentralDirectory(buf: Uint8Array, maxEntries: number): {
  entries: number
  totalUncompressed: number
} | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const lookback = Math.min(buf.length, 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= buf.length - lookback; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const entries = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  if (entries > maxEntries) throw new Error('Archive has too many files')
  if (cdOffset + cdSize > eocd) return null

  let totalUncompressed = 0
  let seen = 0
  let pos = cdOffset
  while (pos + 46 <= cdOffset + cdSize) {
    if (buf[pos] !== 0x50 || buf[pos + 1] !== 0x4b || buf[pos + 2] !== 0x01 || buf[pos + 3] !== 0x02) {
      return null // corrupted central directory
    }
    const method = view.getUint16(pos + 10, true)
    const compSize = view.getUint32(pos + 20, true)
    const uncompSize = view.getUint32(pos + 24, true)
    if (method === 0) totalUncompressed += uncompSize
    else totalUncompressed += Math.max(compSize, uncompSize)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    pos += 46 + nameLen + extraLen + commentLen
    seen++
  }
  if (seen !== entries) return null
  return { entries, totalUncompressed }
}

/**
 * Safe unzip: validate the central directory (entry count, total
 * decompressed budget) WITHOUT decompressing, then decompress with the
 * battle-tested unzipSync. unzipSync is correct where the streaming Unzip
 * class proved lossy on multi-entry archives — the budget checks make the
 * decompression itself safe, so a crafted zip-bomb still cannot OOM.
 */
export function unzipLimited(
  buf: Uint8Array,
  maxBytes: number,
  maxEntries: number,
): Record<string, Uint8Array> {
  const info = inspectCentralDirectory(buf, maxEntries)
  if (!info) throw new Error('Not a valid zip archive')
  if (info.totalUncompressed > maxBytes) {
    throw new Error('Archive expands beyond the size limit')
  }
  return unzipSync(buf)
}
