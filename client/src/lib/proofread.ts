// Proofread find-and-replace rules applied to section text at load time.
// Ported from Readest's services/transformers/proofread.ts (word-boundary
// handling incl. punctuation + CJK/Thai/Lao/etc. scripts without spaces).

export interface ProofreadRule {
  id: string
  book_id: string | null
  pattern: string
  replacement: string
  case_sensitive: boolean
  whole_word: boolean
  is_regex: boolean
  enabled: boolean
  rule_order: number
}

const isUnicodeWordChar = (char: string): boolean => /[\p{L}\p{N}_]/u.test(char || '')
const isUnicodePunctuationOnly = (text: string): boolean =>
  /^\p{P}+$/u.test(text) && !isUnicodeWordChar(text)
const hasUnicodeChars = (text: string): boolean => /[^\x00-\x7F]/.test(text)

// scripts without spaces between words: CJK, Thai, Lao, Khmer, Myanmar, Tibetan
const NO_WORD_BOUNDARY_RANGES = [
  '\u4E00-\u9FFF', // CJK Unified Ideographs
  '\u3400-\u4DBF', // CJK Extension A
  '\u3000-\u303F', // CJK Symbols and Punctuation
  '\uFF00-\uFFEF', // Halfwidth and Fullwidth Forms
  '\u3040-\u309F', // Hiragana
  '\u30A0-\u30FF', // Katakana
  '\uAC00-\uD7AF', // Hangul
  '\u0E00-\u0E7F', // Thai
  '\u0E80-\u0EFF', // Lao
  '\u1780-\u17FF', // Khmer
  '\u1000-\u109F', // Myanmar
  '\u0F00-\u0FFF', // Tibetan
].join('')

const isNoWordBoundaryChar = (char: string): boolean =>
  new RegExp(`[${NO_WORD_BOUNDARY_RANGES}]`).test(char || '')
const isPureNoWordBoundaryScript = (text: string): boolean =>
  new RegExp(`^[${NO_WORD_BOUNDARY_RANGES}]+$`).test(text)

function normalizePattern(pattern: string, isRegex: boolean, caseSensitive = true, wholeWord = true) {
  const hasUnicode = hasUnicodeChars(pattern)
  let flags = hasUnicode ? 'ug' : 'g'
  if (!caseSensitive) flags += 'i'

  if (isRegex) {
    return {
      source: !wholeWord || pattern.includes('\\b') || hasUnicode ? pattern : `\\b${pattern}\\b`,
      flags,
    }
  }

  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  if (hasUnicode || !wholeWord) return { source: escaped, flags }

  const startsWithPunctuation = /^[^\w\s]/.test(pattern)
  const endsWithPunctuation = /[^\w\s]$/.test(pattern)

  if (startsWithPunctuation || endsWithPunctuation) {
    const wordMatch = pattern.match(/[\w]+/)
    if (!wordMatch) return { source: escaped, flags }
    const wordPart = wordMatch[0]
    const wordStart = pattern.indexOf(wordPart)
    const wordEnd = wordStart + wordPart.length
    const wordEscaped = wordPart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return {
      source: `${escaped.slice(0, wordStart)}\\b${wordEscaped}\\b${escaped.slice(wordEnd)}`,
      flags,
    }
  }

  return { source: `\\b${escaped}\\b`, flags }
}

const MAX_MATCHES_PER_NODE = 10_000

function isValidMatch(text: string, match: RegExpExecArray, rule: ProofreadRule): boolean {
  if (!rule.is_regex) {
    const isCaseSensitive = rule.case_sensitive
    const isExactMatch = isCaseSensitive
      ? match[0] === rule.pattern
      : match[0].toLowerCase() === rule.pattern.toLowerCase()
    if (!isExactMatch) return false
  }

  if (
    hasUnicodeChars(rule.pattern) &&
    !isUnicodePunctuationOnly(match[0]) &&
    !isPureNoWordBoundaryScript(rule.pattern)
  ) {
    const charBefore = text[match.index - 1] ?? ''
    const charAfter = text[match.index + match[0].length] ?? ''
    if (!isNoWordBoundaryChar(charBefore) && !isNoWordBoundaryChar(charAfter)) {
      if (isUnicodeWordChar(charBefore) || isUnicodeWordChar(charAfter)) return false
    }
  }

  return true
}

export function applyProofreadRules(doc: Document, rules: ProofreadRule[]) {
  const active = rules
    .filter(r => r.enabled && r.pattern.trim())
    .map(r => ({ ...r, normalizedPattern: normalizePattern(r.pattern, r.is_regex, r.case_sensitive, r.whole_word) }))
  if (!active.length) return

  const walker = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT, {
    acceptNode: node => {
      const parent = node.parentElement
      if (parent?.tagName === 'SCRIPT' || parent?.tagName === 'STYLE') {
        return NodeFilter.FILTER_REJECT
      }
      return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    },
  })

  const textNodes: Text[] = []
  let node: Node | null
  while ((node = walker.nextNode())) textNodes.push(node as Text)

  for (const rule of active) {
    let regex: RegExp
    try {
      regex = new RegExp(rule.normalizedPattern.source, rule.normalizedPattern.flags)
    } catch {
      continue
    }
    for (const textNode of textNodes) {
      if (!textNode.textContent) continue
      let text = textNode.textContent
      const matches: { index: number; length: number }[] = []
      let match: RegExpExecArray | null
      let examined = 0
      while ((match = regex.exec(text)) !== null) {
        /* A zero-length match never advances lastIndex, so exec hands back the
           same match forever — and `matches.push` eventually dies with
           `RangeError: Invalid array length`, which aborts the whole pass so
           silently NO rule applies. There is nothing to replace for an empty
           match anyway (it would splice the replacement between every
           character), so drop it and step lastIndex forward by hand. */
        if (match[0].length === 0) {
          regex.lastIndex++
          if (regex.lastIndex > text.length) break
          continue
        }
        // bound the work + memory a single pathological rule can cost
        if (++examined > MAX_MATCHES_PER_NODE) break
        if (!isValidMatch(text, match, rule)) continue
        matches.push({ index: match.index, length: match[0].length })
      }
      if (!matches.length) continue
      for (let i = matches.length - 1; i >= 0; i--) {
        const m = matches[i]!
        text = text.slice(0, m.index) + rule.replacement + text.slice(m.index + m.length)
      }
      textNode.textContent = text
    }
  }
}
