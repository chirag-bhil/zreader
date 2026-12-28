import { createHash } from 'node:crypto'
import path from 'node:path'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { parseEpubMeta, type EpubMeta } from './meta.ts'

/* TXT → EPUB conversion, ported from Readest's utils/txt.ts + txt-worker.ts
   (chapter detection regexes kept 1:1). Runs server-side so the client
   upload path stays unchanged: a .txt upload becomes a proper EPUB with
   one section per detected chapter. */

interface TxtChapter {
  title: string
  content: string
  isVolume: boolean
  detected?: boolean
}

interface ChapterOptions {
  linesBetweenSegments: number
  fallbackParagraphsPerChapter: number
}

export interface TxtConversion {
  epub: Uint8Array
  meta: EpubMeta | null
  chapterCount: number
  language: string
}

const escapeXml = (str: string): string => {
  if (!str) return ''
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/* ---------- filename + header metadata ---------- */

const stripWrappingPunctuation = (text: string): string => {
  const trimmed = text.trim()
  try {
    return trimmed.replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
  } catch {
    return trimmed
  }
}

const parseLabeledAuthor = (text: string): string => {
  const labeled = text.match(/作者\s*[：:\s]\s*(.+)$/)
  return labeled ? stripWrappingPunctuation(labeled[1]!) : ''
}

const parseAuthorFragment = (text: string): string => {
  if (!text) return ''
  const labeled = parseLabeledAuthor(text)
  if (labeled) return labeled
  const bracketed = text.match(/[[(（【［]\s*([^\])）】］]+?)\s*[\])）】］]/)
  if (bracketed) return stripWrappingPunctuation(bracketed[1]!)
  return stripWrappingPunctuation(text)
}

// 《书名》作者：张三.txt / 《书名》[张三].txt / 【书名】1-129 作者：起落.txt…
function extractTxtFilenameMetadata(filename: string): { title: string; author?: string } {
  const base = path.basename(filename, path.extname(filename))
  const cjkMatch = base.match(/《([^》]+)》(.*)/)
  if (!cjkMatch) {
    const author = parseLabeledAuthor(base)
    return author ? { title: base, author } : { title: base }
  }
  const title = cjkMatch[1]!.trim()
  const rest = (cjkMatch[2] ?? '').trim()
  const author = parseAuthorFragment(rest)
  return author ? { title, author } : { title }
}

// reject metadata blobs ("作者：2024/08/01发表于：…"), keep short pen names
const isPlausibleAuthorName = (name: string): boolean =>
  name.length > 0 && name.length <= 20 && !/[:：]/.test(name) && !/\d{4,}/.test(name)

const detectLanguage = (header: string): string =>
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(header)
    ? 'zh'
    : 'en'

/* ---------- encoding detection (utf-8 strict/tolerant, BOMs, gbk/sjis) ---------- */

function assertStrictUtf8Sample(sample: Uint8Array): void {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    decoder.decode(sample)
    return
  } catch {
    const maxOffset = Math.min(3, sample.length - 1)
    for (let startOffset = 0; startOffset <= maxOffset; startOffset++) {
      for (let endOffset = 0; endOffset <= maxOffset; endOffset++) {
        if (startOffset === 0 && endOffset === 0) continue
        const end = sample.length - endOffset
        if (end - startOffset < 16) continue
        try {
          decoder.decode(sample.subarray(startOffset, end))
          return
        } catch { /* try next offsets */ }
      }
    }
    throw new Error('invalid utf-8 sample')
  }
}

function detectEncoding(buffer: Uint8Array): string {
  // NUL-byte density first: UTF-16 encodes ASCII with a 0x00 on every other
  // byte — ASCII-heavy UTF-16 files pass every UTF-8 heuristic (NUL is valid
  // UTF-8) and used to decode to NUL-laden garbage that corrupted the EPUB
  const nulSample = Math.min(buffer.length, 4096)
  let nulCount = 0
  for (let i = 0; i < nulSample; i++) if (buffer[i] === 0) nulCount++
  if (nulCount > nulSample * 0.2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le'
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be'
    return 'utf-16le'
  }

  const headSampleSize = Math.min(buffer.length, 64 * 1024)
  const headSample = buffer.subarray(0, headSampleSize)
  try {
    assertStrictUtf8Sample(headSample)
    if (buffer.length > headSampleSize * 2) {
      const midSize = Math.min(8192, buffer.length - headSampleSize)
      const midStart = Math.floor((buffer.length - midSize) / 2)
      assertStrictUtf8Sample(buffer.subarray(midStart, midStart + midSize))
    }
    return 'utf-8'
  } catch {
    // tolerant utf-8: how much of the head is decodable?
    let validBytes = 0
    let checkedBytes = 0
    const sampleSize = Math.min(headSample.length, 10000)
    for (let i = 0; i < sampleSize; i++) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(headSample.slice(i, i + 100))
        validBytes += 100
        checkedBytes += 100
        i += 99
      } catch {
        checkedBytes++
      }
    }
    const validPercentage = checkedBytes > 0 ? (validBytes / checkedBytes) * 100 : 0
    if (validPercentage > 80) return 'utf-8'
  }

  if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le'
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be'
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf-8'

  const sample = buffer.subarray(0, Math.min(1024, buffer.length))
  let highByteCount = 0
  for (const b of sample) if (b >= 0x80) highByteCount++
  const highByteRatio = sample.length > 0 ? highByteCount / sample.length : 0
  if (highByteRatio > 0.3) return 'gbk'
  if (highByteRatio > 0.1) {
    for (let i = 0; i < sample.length - 1; i++) {
      const b1 = sample[i]!
      const b2 = sample[i + 1]!
      if (
        ((b1 >= 0x81 && b1 <= 0x9f) || (b1 >= 0xe0 && b1 <= 0xfc)) &&
        ((b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0x80 && b2 <= 0xfc))
      ) {
        return 'shift-jis'
      }
    }
    return 'gb18030'
  }
  return 'utf-8'
}

function resolveSupportedEncoding(detected: string): string {
  const normalized = detected.toLowerCase()
  const candidates = [
    normalized,
    ...(normalized === 'gbk' ? ['gb18030', 'gb2312'] : []),
    ...(normalized === 'gb18030' ? ['gbk', 'gb2312'] : []),
    ...(normalized === 'shift-jis' ? ['shift_jis', 'sjis'] : []),
    ...(normalized === 'utf-16' ? ['utf-16le', 'utf-16be'] : []),
    'utf-8',
  ]
  for (const encoding of candidates) {
    try {
      new TextDecoder(encoding)
      return encoding
    } catch { /* try next */ }
  }
  return 'utf-8'
}

/* ---------- chapter extraction ---------- */

const createSegmentRegex = (linesBetweenSegments: number): RegExp =>
  new RegExp(`(?:\\r?\\n){${linesBetweenSegments},}|-{8,}\\r?\\n`)

const formatSegment = (segment: string): string => {
  segment = escapeXml(segment)
  return segment
    .replace(/-{8,}|_{8,}/g, '\n')
    .split(/\n+/)
    .map(line => line.trim())
    .filter(line => line)
    .join('</p><p>')
}

const joinAroundUndefined = (arr: (string | undefined)[]): string[] =>
  arr.reduce<string[]>((acc, curr, i, src) => {
    if (
      curr === undefined &&
      i > 0 &&
      i < src.length - 1 &&
      src[i - 1] !== undefined &&
      src[i + 1] !== undefined
    ) {
      acc[acc.length - 1] += src[i + 1]!
      return acc
    }
    if (curr !== undefined && (i === 0 || src[i - 1] !== undefined)) {
      acc.push(curr)
    }
    return acc
  }, [])

const isGoodMatches = (matches: string[], maxLength = 100000): boolean => {
  const meaningful = matches.filter(part => part && part.trim().length > 0)
  if (meaningful.length <= 1) return false
  return !meaningful.some(part => part.length > maxLength)
}

function createChapterRegexps(language: string): RegExp[] {
  const chapterRegexps: RegExp[] = []
  if (language === 'zh') {
    const cjkNumber = '第[ 　零〇一二三四五六七八九十0-9][ 　零〇一二三四五六七八九十百千万0-9]*'
    const chapterUnit = String.raw`[章节回讲篇话](?:[：:、 　\(\)0-9]*[^\n-]{0,36})`
    const volumeUnit = String.raw`[卷本册部封](?:[：:、 　\(\)][：:、 　\(\)0-9]*[^\n-]{0,36})?`
    const numberedHeading = String.raw`${cjkNumber}(?:${chapterUnit}|${volumeUnit})(?!\S)`
    const prefaceHeading = String.raw`(?:楔子|前言|简介|引言|序言|序章|总论|概论|后记|番外篇|番外|外传)(?:[：: 　][^\n-]{0,36})?(?!\S)`
    const englishHeading = String.raw`chapter[\s.]*[0-9]+(?:[：:. 　]+[^\n-]{0,50})?(?!\S)`
    chapterRegexps.push(
      new RegExp(
        String.raw`(?:^|\n)\s*(` +
          [numberedHeading, prefaceHeading, englishHeading].join('|') +
          ')',
        'gui',
      ),
    )
    chapterRegexps.push(
      new RegExp(
        String.raw`(?:^|\n)\s*` +
          '(' +
          [
            String.raw`[一二三四五六七八九十][零〇一二三四五六七八九十百千万]?[：:、 　][^\n-]{0,36}(?=\n|$)`,
            String.raw`[0-9]+[^\n]{0,16}(?=\n|$)`,
          ].join('|') +
          ')',
        'gu',
      ),
    )
    return chapterRegexps
  }

  const chapterKeywords = ['Chapter', 'Part', 'Section', 'Book', 'Volume', 'Act']
  const prefaceKeywords = ['Prologue', 'Epilogue', 'Introduction', 'Foreword', 'Preface', 'Afterword']
  const numberPattern = String.raw`(?:\d+|(?:[IVXLCDM]{2,}|V|X|L|C|D|M)\b)`
  const dotNumberPattern = String.raw`\.\d{1,4}`
  const titlePattern = String.raw`[^\n]{0,50}`
  const normalChapterPattern = chapterKeywords
    .map(k => String.raw`${k}\s*(?:${numberPattern}|${dotNumberPattern})(?:[:.\-–—]?\s*${titlePattern})?`)
    .join('|')
  const prefacePattern = prefaceKeywords
    .map(k => String.raw`${k}(?:[:.\-–—]?\s*${titlePattern})?`)
    .join('|')
  const combinedPattern = String.raw`(?:^|\n)(${normalChapterPattern}|${prefacePattern})(?=\s|$)`
  chapterRegexps.push(new RegExp(combinedPattern, 'gi'))
  const numberedHeadingPattern = String.raw`(?:^|\n)(\d+\.\d+(?:\.\d+)* ?[A-Z][^\n]{0,80}|\d+[A-Z][^\n]{0,80})`
  chapterRegexps.push(new RegExp(numberedHeadingPattern, 'g'))
  return chapterRegexps
}

function extractChaptersFromSegment(
  segment: string,
  language: string,
  option: ChapterOptions,
  chapterOffset: number,
): TxtChapter[] {
  const { fallbackParagraphsPerChapter } = option
  let sanitized = segment
  let previous: string
  do {
    previous = sanitized
    sanitized = sanitized.replace(/<!--.*?-->/gs, '')
  } while (sanitized !== previous)
  const trimmed = sanitized.trim()
  if (!trimmed) return []

  let matches: string[] = []
  for (const chapterRegex of createChapterRegexps(language)) {
    const tryMatches = trimmed.split(chapterRegex)
    if (isGoodMatches(tryMatches)) {
      matches = joinAroundUndefined(tryMatches)
      break
    }
  }

  if (matches.length === 0 && fallbackParagraphsPerChapter > 0) {
    const chapters: TxtChapter[] = []
    const paragraphs = trimmed.split(/\n+/)
    for (let i = 0; i < paragraphs.length; i += fallbackParagraphsPerChapter) {
      const chunks = paragraphs.slice(i, i + fallbackParagraphsPerChapter)
      const formatted = formatSegment(chunks.join('\n'))
      const title = `${chapterOffset + chapters.length + 1}`
      chapters.push({ title, content: `<h2>${title}</h2><p>${formatted}</p>`, isVolume: false, detected: false })
    }
    return chapters
  }

  const segmentChapters: TxtChapter[] = []
  for (let j = 1; j < matches.length; j += 2) {
    const title = matches[j]?.trim() || ''
    const content = matches[j + 1]?.trim() || ''
    const isVolume = language === 'zh'
      ? /第[零〇一二三四五六七八九十百千万0-9]+(卷|本|册|部)/.test(title)
      : /\b(Part|Volume|Book)\b/i.test(title)
    const headTitle = isVolume ? `<h1>${escapeXml(title)}</h1>` : `<h2>${escapeXml(title)}</h2>`
    const formatted = formatSegment(content)
    segmentChapters.push({ title: escapeXml(title), content: `${headTitle}<p>${formatted}</p>`, isVolume, detected: true })
  }

  if (matches[0] && matches[0].trim()) {
    const initialContent = matches[0].trim()
    const firstLine = initialContent.split('\n')[0]!.trim()
    const segmentTitle =
      (firstLine.length > 16 ? initialContent.split(/[\n\s\p{P}]/u)[0]!.trim() : firstLine) ||
      initialContent.slice(0, 16)
    segmentChapters.unshift({
      title: escapeXml(segmentTitle),
      content: `<h3></h3><p>${formatSegment(initialContent)}</p>`,
      isVolume: false,
      detected: false,
    })
  }
  return segmentChapters
}

function appendSegmentChapters(chapters: TxtChapter[], segmentChapters: TxtChapter[]): void {
  for (const chapter of segmentChapters) {
    const previous = chapters[chapters.length - 1]
    if (!chapter.detected && previous?.detected) {
      previous.content += chapter.content.replace(/^<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/, '')
    } else {
      chapters.push(chapter)
    }
  }
}

function extractChapters(text: string, language: string, option: ChapterOptions): TxtChapter[] {
  const chapters: TxtChapter[] = []
  for (const segment of text.split(createSegmentRegex(option.linesBetweenSegments))) {
    appendSegmentChapters(chapters, extractChaptersFromSegment(segment, language, option, chapters.length))
  }
  return chapters
}

/* ---------- EPUB assembly (fflate; structure matches Readest's zip.js output) ---------- */

function buildEpub(chapters: TxtChapter[], meta: { bookTitle: string; author: string; language: string; identifier: string }): Uint8Array {
  const { bookTitle, author, language, identifier } = meta

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`.trim()

  const css = 'body { line-height: 1.6; font-size: 1em; text-align: justify; } p { text-indent: 2em; margin: 0; }'

  // nav.xhtml with volume nesting
  let navItems = ''
  let depth = 0
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i]!
    const href = `OEBPS/chapter${i + 1}.xhtml`
    if (c.isVolume && depth === 0) {
      navItems += '<ol>'
      depth = 1
    } else if (!c.isVolume && depth === 1) {
      navItems += '</ol>'
      depth = 0
    }
    navItems += `<li><a href="${href}">${c.title}</a></li>`
  }
  if (depth === 1) navItems += '</ol>'

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}">
<head><title>${escapeXml(bookTitle)}</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>${escapeXml(bookTitle)}</h1>
<ol>${navItems}</ol>
</nav>
</body>
</html>`.trim()

  // NCX (fallback TOC for older parsers)
  let navPoints = ''
  let volOpen = false
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i]!
    const id = `chapter${i + 1}`
    const label = `<navLabel><text>${c.title}</text></navLabel>`
    if (c.isVolume) {
      if (volOpen) navPoints += '</navPoint>'
      navPoints += `<navPoint id="navPoint-${id}" playOrder="${i + 1}">${label}<content src="./OEBPS/${id}.xhtml"/>`
      volOpen = true
    } else {
      if (volOpen) {
        navPoints += '</navPoint>'
        volOpen = false
      }
      navPoints += `<navPoint id="navPoint-${id}" playOrder="${i + 1}">${label}<content src="./OEBPS/${id}.xhtml"/></navPoint>`
    }
  }
  if (volOpen) navPoints += '</navPoint>'

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${identifier}"/><meta name="dtb:depth" content="1"/></head>
<docTitle><text>${escapeXml(bookTitle)}</text></docTitle>
<docAuthor><text>${escapeXml(author)}</text></docAuthor>
<navMap>${navPoints}</navMap>
</ncx>`.trim()

  const manifest = chapters
    .map((_, index) => `<item id="chap${index + 1}" href="OEBPS/chapter${index + 1}.xhtml" media-type="application/xhtml+xml"/>`)
    .join('\n')
  const spine = chapters.map((_, index) => `<itemref idref="chap${index + 1}"/>`).join('\n')

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>${escapeXml(bookTitle)}</dc:title>
  <dc:language>${language}</dc:language>
  <dc:creator>${escapeXml(author)}</dc:creator>
  <dc:identifier id="book-id">${identifier}</dc:identifier>
  <meta property="dcterms:modified">${new Date().toISOString()}</meta>
</metadata>
<manifest>
  <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  <item id="css" href="style.css" media-type="text/css"/>
  ${manifest}
</manifest>
<spine>
  ${spine}
</spine>
</package>`.trim()

  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(containerXml),
    'content.opf': strToU8(contentOpf),
    'nav.xhtml': strToU8(navXhtml),
    'toc.ncx': strToU8(tocNcx),
    'style.css': strToU8(css),
  }
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i]!
    files[`OEBPS/chapter${i + 1}.xhtml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="${language}" xml:lang="${language}">
<head><title>${c.title}</title><link rel="stylesheet" type="text/css" href="../style.css"/></head>
<body>${c.content}</body>
</html>`.trim(),
    )
  }

  // mimetype stored uncompressed and first per the EPUB spec; the rest
  // compressed (fflate per-file options come as [bytes, opts] tuples)
  return zipSync(files, { level: 6 })
}

/* ---------- entry point ---------- */

export function convertTxtToEpub(buffer: Uint8Array, filename: string): TxtConversion {
  const encoding = resolveSupportedEncoding(detectEncoding(buffer))
  // TextDecoder does not strip the BOM for explicit utf-16le/be — drop it
  // so the first chapter doesn't start with an invisible \uFEFF
  const txt = new TextDecoder(encoding).decode(buffer).replace(/^\uFEFF/, '').trim()

  const filenameMeta = extractTxtFilenameMetadata(filename)
  const header = txt.slice(0, 1024)
  const authorMatch =
    header.match(/[【\[]?作者[】\]]?[:：\s]\s*(.+)\r?\n/) ||
    header.match(/[【\[]?\s*(.+)\s+著\s*[】\]]?\r?\n/)
  let matchedAuthor = authorMatch ? authorMatch[1]!.trim() : ''
  try {
    matchedAuthor = matchedAuthor.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')
  } catch { /* unicode property escapes unsupported */ }
  const headerAuthor = isPlausibleAuthorName(matchedAuthor) ? matchedAuthor : ''
  const author = headerAuthor || filenameMeta.author || ''
  const language = detectLanguage(header)
  const identifier = createHash('sha1').update(filename).update(String(buffer.length)).digest('hex').slice(0, 32)

  const fallbackParagraphsPerChapter = 100
  let chapters = extractChapters(txt, language, {
    linesBetweenSegments: 8,
    fallbackParagraphsPerChapter,
  })

  if (chapters.length <= 1) {
    // probe with a looser segment split, then retry with the matched threshold
    const probe = extractChapters(txt, language, {
      linesBetweenSegments: 7,
      fallbackParagraphsPerChapter,
    })
    chapters = extractChapters(txt, language, {
      linesBetweenSegments: probe.length > 1 ? 7 : 6,
      fallbackParagraphsPerChapter,
    })
  }

  const epub = buildEpub(chapters, {
    bookTitle: filenameMeta.title,
    author,
    language,
    identifier,
  })
  return {
    epub,
    meta: parseEpubMeta(epub),
    chapterCount: chapters.length,
    language,
  }
}
