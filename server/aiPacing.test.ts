import { describe, expect, it } from 'vitest'
import { DEFAULT_PACING, pacingFor, parsePacing, sleep } from './aiPacing.ts'

describe('pacingFor', () => {
  it('leaves an unknown provider alone — hints, never assumptions', () => {
    expect(pacingFor({ baseUrl: 'https://llm.example.test/v1', model: 'mystery-7b' })).toEqual({ waitMs: 0, reason: null })
    expect(pacingFor({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2:3b' })).toEqual({ waitMs: 0, reason: null })
  })

  it('spaces out hosts known to meter per minute, and says which', () => {
    const gemini = pacingFor({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' })
    expect(gemini.waitMs).toBeGreaterThan(0)
    expect(gemini.reason).toContain('Gemini')
    expect(pacingFor({ baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'x' }).waitMs).toBeGreaterThan(0)
    expect(pacingFor({ baseUrl: 'https://openrouter.ai/api/v1', model: 'x' }).waitMs).toBeGreaterThan(0)
  })

  it('treats a free model slug as limited wherever it is hosted', () => {
    const free = pacingFor({ baseUrl: 'https://openrouter.ai/api/v1', model: 'vendor/model:free' })
    expect(free.waitMs).toBeGreaterThan(0)
    expect(free.reason).toContain('free')
  })

  it('lets the reader override the hint table, up or down', () => {
    const slower = pacingFor(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini' },
      { mode: 'auto', delayMs: 5000 },
    )
    expect(slower).toEqual({ waitMs: 5000, reason: 'your pacing setting' })
    const faster = pacingFor(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini' },
      { mode: 'auto', delayMs: 100 },
    )
    // a hint still applies when the reader asks for less than it
    expect(faster.waitMs).toBeGreaterThanOrEqual(100)
  })

  it('can be switched off entirely', () => {
    expect(pacingFor({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini' }, { mode: 'off' }))
      .toEqual({ waitMs: 0, reason: null })
  })
})

describe('parsePacing', () => {
  it('defaults to auto and tolerates anything stored', () => {
    expect(parsePacing(undefined)).toEqual(DEFAULT_PACING)
    expect(parsePacing('nonsense')).toEqual(DEFAULT_PACING)
    expect(parsePacing({ mode: 'off' })).toEqual({ mode: 'off' })
  })

  it('bounds a delay so a stored value cannot stall the app', () => {
    expect(parsePacing({ mode: 'auto', delayMs: 999_999 })).toEqual({ mode: 'auto', delayMs: 30_000 })
    expect(parsePacing({ mode: 'auto', delayMs: -5 })).toEqual({ mode: 'auto' })
    expect(parsePacing({ mode: 'auto', delayMs: 'soon' })).toEqual({ mode: 'auto' })
  })
})

describe('sleep', () => {
  it('resolves after the delay', async () => {
    const started = Date.now()
    await sleep(30)
    expect(Date.now() - started).toBeGreaterThanOrEqual(20)
  })

  it('rejects immediately when the job was stopped', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(sleep(5000, controller.signal)).rejects.toThrow('aborted')
  })

  it('is woken by an abort mid-sleep', async () => {
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 20)
    await expect(sleep(5000, controller.signal)).rejects.toThrow('aborted')
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
