import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { BookCharacter } from '../../api'
import { CharactersPanel } from './CharactersPanel'

const api = vi.hoisted(() => ({
  autoAssignDialogueVoices: vi.fn(),
  deleteBookCharacter: vi.fn(),
  ensureBookCharacters: vi.fn(),
  estimateCharacterExtraction: vi.fn(),
  extractBookCharacters: vi.fn(),
  getDialogueVoices: vi.fn(),
  listBookCharacters: vi.fn(),
  listTTSVoices: vi.fn(),
  saveDialogueVoices: vi.fn(),
  synthesizeTTS: vi.fn(),
  updateBookCharacter: vi.fn(),
}))

vi.mock('../../api', () => api)

const kalle: BookCharacter = {
  id: 'char-1',
  name: 'Kalle Blomkvist',
  aliases: [],
  description: 'A boy detective.',
  userEdited: false,
  firstSection: 0,
  lastSection: 4,
  mentionCount: 3,
  appearances: [{ section_index: 0, mentions: 3 }],
}

let container: HTMLDivElement
let root: Root

const flush = async () => {
  for (let i = 0; i < 3; i++) await act(async () => {})
}

const renderPanel = async (currentSection: number) => {
  await act(async () => {
    root.render(
      <CharactersPanel
        bookId="book-1"
        currentSection={currentSection}
        language="en"
        chapterLabel={index => `Chapter ${index + 1}`}
        ensureIndex={async () => {}}
        onAskAbout={() => {}}
        onJumpToSection={() => {}}
        onCastChanged={() => {}}
        onVoicesChanged={() => {}}
      />,
    )
  })
  await flush()
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  api.listBookCharacters.mockResolvedValue({ characters: [], extractedThrough: -1 })
  api.ensureBookCharacters.mockResolvedValue({ extracted: true, characters: [kalle] })
  api.estimateCharacterExtraction.mockResolvedValue({ note: '≈ 1 request', requests: 1, minutes: null })
  api.getDialogueVoices.mockResolvedValue({ narratorVoice: null, theatreEnabled: false, voices: {} })
  api.listTTSVoices.mockResolvedValue([])
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.clearAllMocks()
})

describe('CharactersPanel automatic cast backfill', () => {
  it('fills the cast from the finished chapter without a button', async () => {
    await renderPanel(5)

    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(1)
    expect(api.ensureBookCharacters).toHaveBeenCalledWith('book-1', 5, false)
    expect(container.textContent).toContain('Kalle Blomkvist')
  })

  it('asks for the finished chapter at most once per (book, section)', async () => {
    await renderPanel(5)
    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(1)

    await flush()
    await renderPanel(5)
    await flush()

    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(1)
  })

  it('survives the StrictMode mount/unmount/mount and still fills the cast', async () => {
    await act(async () => {
      root.render(
        <StrictMode>
          <CharactersPanel
            bookId="book-1"
            currentSection={5}
            language="en"
            chapterLabel={index => `Chapter ${index + 1}`}
            ensureIndex={async () => {}}
            onAskAbout={() => {}}
            onJumpToSection={() => {}}
            onCastChanged={() => {}}
            onVoicesChanged={() => {}}
          />
        </StrictMode>,
      )
    })
    await flush()

    expect(api.ensureBookCharacters).toHaveBeenCalled()
    const results = api.ensureBookCharacters.mock.results
    const settled = await results[results.length - 1]!.value
    expect(settled.characters).toHaveLength(1)
    expect(container.textContent).toContain('Kalle Blomkvist')
  })

  it('retries a section whose request was torn down before it settled', async () => {
    const deferred = () => {
      let resolve!: (value: { extracted: boolean; characters: BookCharacter[] }) => void
      const promise = new Promise<{ extracted: boolean; characters: BookCharacter[] }>(r => { resolve = r })
      return { promise, resolve }
    }
    const first = deferred()
    const second = deferred()
    api.ensureBookCharacters
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue({ extracted: true, characters: [kalle] })

    await renderPanel(5)
    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(1)

    // leaving the section tears the pending request down
    await renderPanel(6)
    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(2)

    // coming back must retry — the key was released, not left behind
    await renderPanel(5)
    expect(api.ensureBookCharacters).toHaveBeenCalledTimes(3)
    await flush()

    expect(container.textContent).toContain('Kalle Blomkvist')
  })
})
