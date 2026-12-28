import { describe, expect, it } from 'vitest'
import { applyProofreadRules, type ProofreadRule } from './proofread'

const rule = (overrides: Partial<ProofreadRule>): ProofreadRule => ({
  id: 'r1',
  book_id: null,
  pattern: '',
  replacement: '',
  case_sensitive: true,
  whole_word: true,
  is_regex: false,
  enabled: true,
  rule_order: 0,
  ...overrides,
})

const apply = (html: string, rules: ProofreadRule[]): string => {
  const d = new DOMParser().parseFromString(html, 'text/html')
  applyProofreadRules(d, rules)
  return d.body.innerHTML
}

describe('applyProofreadRules', () => {
  it('replaces plain text occurrences', () => {
    const out = apply('<p>teh quick teh fox</p>', [rule({ pattern: 'teh', replacement: 'the' })])
    expect(out).toBe('<p>the quick the fox</p>')
  })

  it('respects word boundaries — no partial-word replacements', () => {
    const out = apply('<p>cat catalog scatter</p>', [rule({ pattern: 'cat', replacement: 'dog' })])
    expect(out).toBe('<p>dog catalog scatter</p>')
  })

  it('supports case-insensitive matching', () => {
    const out = apply('<p>Hello HELLO hello</p>',
      [rule({ pattern: 'hello', replacement: 'hi', case_sensitive: false })])
    expect(out).toBe('<p>hi hi hi</p>')
  })

  it('matches whole words next to punctuation', () => {
    const out = apply('<p>foo, (foo) "foo" foofoo</p>', [rule({ pattern: 'foo', replacement: 'bar' })])
    expect(out).toBe('<p>bar, (bar) "bar" foofoo</p>')
  })

  it('handles regex rules', () => {
    const out = apply('<p>abc123 def456</p>',
      [rule({ pattern: '[a-z]+\\d+', replacement: 'X', is_regex: true })])
    expect(out).toBe('<p>X X</p>')
  })

  it('replaces inside CJK text without word boundaries', () => {
    const out = apply('<p>\u4ED6\u8BF4\u4ED6\u6765\u4E86</p>',
      [rule({ pattern: '\u4ED6', replacement: '\u5979' })])
    expect(out).toBe('<p>\u5979\u8BF4\u5979\u6765\u4E86</p>')
  })

  it('skips script and style content', () => {
    const out = apply('<p>teh</p><script>var teh = 1</script><style>.teh{}</style>',
      [rule({ pattern: 'teh', replacement: 'the' })])
    expect(out).toBe('<p>the</p><script>var teh = 1</script><style>.teh{}</style>')
  })

  it('ignores disabled and empty rules', () => {
    const out = apply('<p>teh</p>', [
      rule({ pattern: 'teh', replacement: 'the', enabled: false }),
      rule({ pattern: '  ', replacement: 'x' }),
    ])
    expect(out).toBe('<p>teh</p>')
  })

  it('applies rules in order', () => {
    const out = apply('<p>a</p>', [
      rule({ pattern: 'a', replacement: 'b', rule_order: 0 }),
      rule({ pattern: 'b', replacement: 'c', rule_order: 1 }),
    ])
    expect(out).toBe('<p>c</p>')
  })

  /* A regex that can match the empty string used to spin forever: exec never
     advances lastIndex, so the same match repeated until matches.push threw
     `RangeError: Invalid array length`, which aborted the pass and silently
     disabled every rule on the page. */
  describe('zero-width regex rules terminate', () => {
    it('does not hang or alter text for an anchored empty match', () => {
      const out = apply('<p>The quick brown fox</p>',
        [rule({ pattern: '^', replacement: 'X', is_regex: true })])
      expect(out).toBe('<p>The quick brown fox</p>')
    })

    it('handles a pattern that matches empty anywhere', () => {
      const out = apply('<p>abc def</p>',
        [rule({ pattern: 'x*', replacement: '-', is_regex: true, whole_word: false })])
      expect(out).toBe('<p>abc def</p>')
    })

    it('handles alternation where one branch is empty', () => {
      // the empty branch wins at every position (leftmost alternative), so every
      // match is dropped: the text must survive untouched rather than have the
      // replacement spliced between every character
      const out = apply('<p>hello world</p>',
        [rule({ pattern: '|l', replacement: 'L', is_regex: true, whole_word: false })])
      expect(out).toBe('<p>hello world</p>')
    })

    it('keeps applying the remaining rules after a zero-width one', () => {
      const out = apply('<p>teh cat</p>', [
        rule({ pattern: '^', replacement: 'X', is_regex: true, rule_order: 0 }),
        rule({ pattern: 'teh', replacement: 'the', rule_order: 1 }),
      ])
      expect(out).toBe('<p>the cat</p>')
    })

    it('still applies every occurrence of a normal regex rule', () => {
      const out = apply('<p>a1 b2 c3</p>',
        [rule({ pattern: '[a-z]\\d', replacement: 'N', is_regex: true, whole_word: false })])
      expect(out).toBe('<p>N N N</p>')
    })
  })
})
