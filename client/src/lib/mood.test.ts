import { describe, expect, it } from 'vitest'
import { extractMoodText, extractSceneText, moodContextHash, sampleTextForMood } from './mood'

describe('reading atmosphere context', () => {
  it('extracts readable prose without EPUB chrome or hidden content', () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.innerHTML = `
      <nav>Table of contents</nav>
      <h1>Chapter One</h1>
      <p>The quiet room held its breath.</p>
      <p hidden>Hidden metadata must not be sent.</p>
      <script>ignore this</script>
      <p>The door opened.</p>
    `

    const text = extractMoodText(doc)
    expect(text).toContain('Chapter One')
    expect(text).toContain('The quiet room held its breath.')
    expect(text).toContain('The door opened.')
    expect(text).not.toContain('Table of contents')
    expect(text).not.toContain('Hidden metadata')
    expect(text).not.toContain('ignore this')
  })

  it('builds a small scene around the visible paragraph', () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.innerHTML = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p><p>Five.</p>'
    const target = doc.querySelectorAll('p')[2]!
    const range = doc.createRange()
    range.selectNodeContents(target)

    expect(extractSceneText(doc, range)).toBe('Two.\nThree.\nFour.')
  })

  it('creates stable keys for equivalent context and changes them for new context', () => {
    expect(moodContextHash('  calm  scene ')).toBe(moodContextHash('calm scene'))
    expect(moodContextHash('calm scene')).not.toBe(moodContextHash('tense scene'))
  })

  it('samples the whole chapter instead of only its opening', () => {
    const text = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} with enough text.`).join(' ')
    const sample = sampleTextForMood(text)
    expect(sample).toContain('Paragraph 0')
    expect(sample).toContain('Paragraph 19')
  })
})
