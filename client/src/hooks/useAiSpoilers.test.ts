import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readAiSpoilers,
  spoilerModeLabel,
  spoilerModeTitle,
  subscribeAiSpoilers,
  writeAiSpoilers,
} from './useAiSpoilers'

let storage: Map<string, string>

beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => storage.clear(),
  })
})

describe('the assistant\'s reach', () => {
  it('names the two states in words the reader understands', () => {
    expect(spoilerModeLabel(false)).toBe('Spoiler-free')
    expect(spoilerModeLabel(true)).toBe('Full book')
    // the title must explain what changes, not just what the icon means
    expect(spoilerModeTitle(false)).toContain('only reads up to where you are')
    expect(spoilerModeTitle(true)).toContain('every chapter')
  })

  it('keeps every panel on the same setting', () => {
    let chatSaw = 0
    let castSaw = 0
    const offChat = subscribeAiSpoilers('book-1', () => { chatSaw++ })
    const offCast = subscribeAiSpoilers('book-1', () => { castSaw++ })

    writeAiSpoilers('book-1', true)

    expect(readAiSpoilers('book-1')).toBe(true)
    expect(chatSaw).toBe(1)
    expect(castSaw).toBe(1)
    offChat()
    offCast()
  })

  it('keeps a different book on its own setting', () => {
    writeAiSpoilers('book-1', true)
    expect(readAiSpoilers('book-1')).toBe(true)
    expect(readAiSpoilers('book-2')).toBe(false)
  })

  it('survives a missing stored value', () => {
    storage.delete('zr:ai-spoilers:book-3')
    expect(readAiSpoilers('book-3')).toBe(false)
  })
})
