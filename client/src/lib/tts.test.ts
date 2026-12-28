import { describe, expect, it } from 'vitest'
import { buildBlocks, buildWordRanges, emphaticGapFactor, findSentenceAtPage, findSentenceAtPoint, findSentenceByText, OrderedChunkQueue, retrySynthesis, sentencesInRange, ttsGapSec, ttsPlaybackGap } from './tts'

const doc = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')

const rangeOf = (d: Document, selector = 'p'): Range => {
  const el = d.querySelector(selector)!
  const r = d.createRange()
  r.selectNodeContents(el)
  return r
}

describe('sentencesInRange', () => {
  it('splits a paragraph into sentences', () => {
    const d = doc('<p>First sentence. Second one! Third?</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual(['First sentence.', 'Second one!', 'Third?'])
  })

  it('merges a quoted phrase whose closing quote lands in the next segment (no double-read)', () => {
    // Intl.Segmenter splits after "! " even INSIDE quotes — '"Bust em! ' + '"'
    // — the quote stays open across segments, so they must merge into one
    const d = doc('<p>He said "Bust em! " and ran.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual(['He said "Bust em! " and ran.'])
  })

  it('splits normally once the closing quote is in the same segment', () => {
    const d = doc('<p>"Bust \u2019em!" he cried. "Stop!"</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual(['"Bust \u2019em!"', 'he cried.', '"Stop!"'])
  })

  it('trims whitespace-only fragments and drops empty segments', () => {
    const d = doc('<p>One.    Two.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual(['One.', 'Two.'])
  })

  it('keeps an unpunctuated paragraph as a single sentence', () => {
    const d = doc('<p>No punctuation here at all</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out).toHaveLength(1)
    expect(out[0]!.text).toBe('No punctuation here at all')
  })

  it('does not split at a hard line wrap left by the ebook source', () => {
    // Intl.Segmenter treats a newline as a sentence boundary, so line-wrapped
    // EPUB text ("...United States,\n") used to become several "sentences" —
    // each one got its own synth request AND its own 0.15s pause, which is
    // what reads as TTS stopping after every comma
    const d = doc('<p>You may copy it, give it away or re-use it under the terms\nof the Project Gutenberg License included with this eBook or online\nat www.gutenberg.org.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out).toHaveLength(1)
    expect(out[0]!.text).toContain('under the terms')
    expect(out[0]!.text).toContain('at www.gutenberg.org.')
  })

  it('splits on a real sentence end even when the source wraps the line', () => {
    const d = doc('<p>If you are not located in the United States,\nyou can not use this service. This is a normal sentence, with a comma.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual([
      'If you are not located in the United States,\nyou can not use this service.',
      'This is a normal sentence, with a comma.',
    ])
  })

  it('still splits at sentence punctuation followed by a closing quote', () => {
    const d = doc('<p>He called it "a victory." Then he left.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.map(s => s.text)).toEqual(['He called it "a victory."', 'Then he left.'])
  })

  it('caps a punctuation-less run under the synth endpoint limit', () => {
    // a long unpunctuated table of contents / verse block would otherwise be
    // merged into one request the server rejects as 'text too long'
    const words = Array.from({ length: 900 }, (_, i) => `item${i}`).join(' ')
    const d = doc(`<p>${words}</p>`)
    const out = sentencesInRange(rangeOf(d), 'en')
    expect(out.length).toBeGreaterThan(1)
    for (const s of out) expect(s.text.length).toBeLessThanOrEqual(3500)
    expect(out.map(s => s.text).join(' ')).toBe(words)
    for (const s of out) expect(s.range.toString().trim()).toBe(s.text)
  })

  it('produces ranges that match the sentence text', () => {
    const d = doc('<p>Hello world. Goodbye.</p>')
    const out = sentencesInRange(rangeOf(d), 'en')
    for (const s of out) {
      expect(s.range.toString().trim()).toBe(s.text)
    }
  })
})

describe('buildWordRanges', () => {
  it('builds one word range per word with correct text', () => {
    const d = doc('<p>The quick brown fox</p>')
    const words = buildWordRanges(sentencesInRange(rangeOf(d), 'en')[0]!)
    expect(words.map(w => w.text)).toEqual(['The', 'quick', 'brown', 'fox'])
  })

  it('strips punctuation from word matches', () => {
    const d = doc('<p>Hello, world!</p>')
    const words = buildWordRanges(sentencesInRange(rangeOf(d), 'en')[0]!)
    expect(words.map(w => w.text)).toEqual(['Hello', 'world'])
  })

  it('keeps word ranges inside the sentence range', () => {
    const d = doc('<p>One two three</p>')
    const sentence = sentencesInRange(rangeOf(d), 'en')[0]!
    for (const w of buildWordRanges(sentence)) {
      const r = sentence.range
      const rel = r.compareBoundaryPoints(Range.START_TO_START, w.range)
      expect(rel).toBeLessThanOrEqual(0)
    }
  })
})

describe('OrderedChunkQueue (two synthesis workers, one playback order)', () => {
  // reported: sentences from one paragraph, then another paragraph, then back
  // — parallel synthesis finished out of order and the scheduler played the
  // completion order instead of the reading order
  it('holds a later chunk until the earlier one is ready', () => {
    const q = new OrderedChunkQueue<string>(0)
    q.push(1, 'second')
    expect(q.take()).toEqual([])
    q.push(0, 'first')
    expect(q.take().map(c => c.chunk)).toEqual(['first', 'second'])
  })

  it('releases everything in reading order however completions arrive', () => {
    const q = new OrderedChunkQueue<string>(5)
    q.push(7, 'g')
    q.push(5, 'e')
    q.push(9, 'i')
    q.push(6, 'f')
    q.push(8, 'h')
    expect(q.take().map(c => c.index)).toEqual([5, 6, 7, 8, 9])
    expect(q.take()).toEqual([])
  })

  it('skips a failed sentence instead of blocking every sentence after it', () => {
    const q = new OrderedChunkQueue<string>(0)
    q.push(2, 'c')
    q.fail(0)
    q.push(1, 'b')
    expect(q.take().map(c => c.index)).toEqual([1, 2])
  })

  it('ignores completions older than the current session position', () => {
    const q = new OrderedChunkQueue<string>(10)
    q.push(4, 'stale')
    expect(q.take()).toEqual([])
  })

  it('reset drops buffered work and restarts at a jump target', () => {
    const q = new OrderedChunkQueue<string>(0)
    q.push(0, 'a')
    q.push(1, 'b')
    q.reset(7)
    expect(q.take()).toEqual([])
    q.push(7, 'h')
    expect(q.take()).toEqual([{ index: 7, chunk: 'h' }])
  })
})

describe('findSentenceAtPoint / findSentenceAtPage (start position)', () => {
  // reported: "read aloud" started at the chapter start even with the reader
  // in the middle of the chapter; it must start at the top of the current page
  const blocks = () => buildBlocks(doc(
    '<p>Alpha one. Alpha two.</p>'
    + '<p>Beta one. Beta two.</p>'
    + '<p>Gamma one. Gamma two.</p>',
  ), 'en')
  const flat = () => blocks().flatMap(b => b.sentences)

  const pointIn = (d: Document, word: string, delta = 0): { node: Node; offset: number } => {
    const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text
      const at = t.data.indexOf(word)
      if (at >= 0) return { node: t, offset: at + delta }
    }
    throw new Error(`word not found: ${word}`)
  }

  it('maps a point mid-sentence to the sentence containing it', () => {
    const s = flat()
    const d = s[0]!.range.startContainer.ownerDocument!
    const { node, offset } = pointIn(d, 'Beta two', 3)
    expect(findSentenceAtPoint(s, node, offset)).toBe(3)
  })

  it('a page starting at a later paragraph begins at its first sentence', () => {
    const s = flat()
    const d = s[0]!.range.startContainer.ownerDocument!
    const { node, offset } = pointIn(d, 'Gamma one')
    const page = d.createRange()
    page.setStart(node, offset)
    page.setEnd(node, offset)
    expect(findSentenceAtPage(s, page)).toBe(4)
  })

  it('a point exactly on a sentence boundary starts the sentence that begins there', () => {
    // the previous sentence's range includes the trailing space ("Beta one. ")
    const s = flat()
    const d = s[0]!.range.startContainer.ownerDocument!
    const { node, offset } = pointIn(d, 'Beta two')
    expect(findSentenceAtPoint(s, node, offset)).toBe(3)
  })

  it('a point on an element boundary starts the first sentence after it', () => {
    const s = flat()
    const d = s[0]!.range.startContainer.ownerDocument!
    const thirdP = d.body.querySelectorAll('p')[2]!
    expect(findSentenceAtPoint(s, thirdP, 0)).toBe(4)
  })

  it('returns -1 for a point from a replaced document', () => {
    const s = flat()
    const other = doc('<p>Different document entirely.</p>')
    const { node, offset } = pointIn(other, 'Different')
    expect(findSentenceAtPoint(s, node, offset)).toBe(-1)
  })

  it('returns -1 without a page range', () => {
    expect(findSentenceAtPage(flat(), null)).toBe(-1)
  })
})

describe('findSentenceByText', () => {
  const sentences = () => sentencesInRange(
    rangeOf(doc('<p>First sentence here. Second one. Third with a long tail that keeps going.</p>')), 'en')

  it('finds the sentence containing an exact selection', () => {
    expect(findSentenceByText(sentences(), 'Second one')).toBe(1)
  })

  it('finds the sentence containing a half-length selection (element-boundary splits)', () => {
    expect(findSentenceByText(sentences(), 'Third with a long')).toBe(2)
  })

  it('finds via the first word when whitespace differs', () => {
    expect(findSentenceByText(sentences(), 'First sentence  here.\n')).toBe(0)
  })

  it('returns the first sentence when the selection spans several', () => {
    expect(findSentenceByText(sentences(), 'First sentence here. Second')).toBe(0)
  })

  it('returns -1 when nothing matches', () => {
    expect(findSentenceByText(sentences(), 'completely unrelated text')).toBe(-1)
  })

  it('returns -1 for empty selections', () => {
    expect(findSentenceByText(sentences(), '   ')).toBe(-1)
  })
})

describe('ttsGapSec (Readest rate-change rescale of stored gaps)', () => {
  it('returns the base gap at normal speed', () => {
    expect(ttsGapSec(0.15, 100)).toBe(0.15)
    expect(ttsGapSec(0.3, 100)).toBe(0.3)
  })

  it('shrinks sub-linearly with rate (power law), never to zero', () => {
    expect(ttsGapSec(0.15, 200)).toBeCloseTo(0.15 / Math.pow(2, 0.6), 2)
    expect(ttsGapSec(0.15, 300)).toBeGreaterThan(0.05)
    expect(ttsGapSec(0.15, 200)).toBeGreaterThan(0.15 / 2)
  })

  it('keeps two decimals so pauses never round to 0 (#5414 lesson)', () => {
    expect(ttsGapSec(0.15, 300) * 100).toBe(Math.round(ttsGapSec(0.15, 300) * 100))
    expect(ttsGapSec(0.05, 400)).toBeGreaterThan(0)
  })

  it('clamps absurdly low rates', () => {
    expect(ttsGapSec(0.15, 5)).toBeGreaterThan(0.5)
    expect(ttsGapSec(0.15, 0)).toBeGreaterThan(0.5)
  })
})

describe('ttsPlaybackGap (Readest stored/rate division at playout)', () => {
  it('is the stored gap at normal speed', () => {
    expect(ttsPlaybackGap(0.15, 100)).toBe(0.15)
    expect(ttsPlaybackGap(0.45, 100)).toBe(0.45)
  })

  it('divides linearly with rate', () => {
    expect(ttsPlaybackGap(0.15, 150)).toBeCloseTo(0.1, 5)
    expect(ttsPlaybackGap(0.15, 200)).toBeCloseTo(0.075, 5)
  })

  it('combined with the rate-change rescale gives the exact Readest effective pause', () => {
    // Readest: stored = round2(scaleGap(DEFAULT, rate)) on rate change, then
    // playback = stored / rate (the stored value itself is rounded — that
    // rounding is part of Readest's exact behavior, #5414)
    for (const r of [125, 150, 175, 200]) {
      const expected = Math.round((0.15 / Math.pow(r / 100, 0.6)) * 100) / 100 / (r / 100)
      expect(ttsPlaybackGap(ttsGapSec(0.15, r), r)).toBeCloseTo(expected, 10)
    }
    expect(ttsPlaybackGap(ttsGapSec(0.15, 150), 150)).toBeCloseTo(0.08, 3)
  })
})

describe('emphaticGapFactor (Readest gap.ts #6412 port)', () => {
  it('doubles the pause after a question, exclamation or ellipsis', () => {
    expect(emphaticGapFactor('Did she really say that?')).toBe(2)
    expect(emphaticGapFactor('"Stop!"')).toBe(2)
    expect(emphaticGapFactor('and then he was gone…')).toBe(2)
    expect(emphaticGapFactor('I thought, and thought, and...')).toBe(2)
  })

  it('sees through closing quotes and brackets', () => {
    expect(emphaticGapFactor('"Really?"')).toBe(2)
    expect(emphaticGapFactor('(What!)')).toBe(2)
    expect(emphaticGapFactor('「まだか？」』')).toBe(2)
  })

  it('keeps the plain pause after a statement or comma', () => {
    expect(emphaticGapFactor('He said she would come.')).toBe(1)
    expect(emphaticGapFactor('well, whatever,')).toBe(1)
    expect(emphaticGapFactor('')).toBe(1)
  })
})

describe('retrySynthesis (Readest #synthesizeWithRetry port)', () => {
  it('returns on the first success without retrying', async () => {
    let calls = 0
    const out = await retrySynthesis(() => { calls++; return Promise.resolve('ok') })
    expect(out).toBe('ok')
    expect(calls).toBe(1)
  })

  it('retries transient failures and succeeds', async () => {
    let calls = 0
    const out = await retrySynthesis(
      () => { calls++; return calls < 3 ? Promise.reject(new Error('blip')) : Promise.resolve('ok') },
      3,
      () => 1,
    )
    expect(out).toBe('ok')
    expect(calls).toBe(3)
  })

  it('gives up after the last try with the last error', async () => {
    let calls = 0
    await expect(retrySynthesis(
      () => { calls++; return Promise.reject(new Error('down')) },
      3,
      () => 1,
    )).rejects.toThrow('down')
    expect(calls).toBe(3)
  })

  it('stops retrying once the signal is aborted', async () => {
    const ac = new AbortController()
    let calls = 0
    await expect(retrySynthesis(
      () => {
        calls++
        if (calls === 1) ac.abort()
        return Promise.reject(new Error('blip'))
      },
      3,
      () => 1,
      ac.signal,
    )).rejects.toThrow('blip')
    expect(calls).toBe(1)
  })
})
