import { describe, expect, it } from 'vitest'
import { inferProviderType, normalizeBaseUrl, repairBaseUrlInput, resolveEndpoint } from './aiEndpoint.ts'

describe('normalizeBaseUrl', () => {
  it('adds the version segment a bare known host needs', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com/v1')
    expect(normalizeBaseUrl('https://api.openai.com')).toBe('https://api.openai.com/v1')
    expect(normalizeBaseUrl('https://api.anthropic.com')).toBe('https://api.anthropic.com/v1')
    expect(normalizeBaseUrl('https://generativelanguage.googleapis.com'))
      .toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(normalizeBaseUrl('https://api.groq.com')).toBe('https://api.groq.com/openai/v1')
    expect(normalizeBaseUrl('https://openrouter.ai')).toBe('https://openrouter.ai/api/v1')
  })

  it('leaves an already-correct base URL untouched', () => {
    for (const url of [
      'https://api.openai.com/v1',
      'https://api.anthropic.com/v1',
      'https://generativelanguage.googleapis.com/v1beta',
      'https://openrouter.ai/api/v1',
      'https://api.groq.com/openai/v1',
      'https://opencode.ai/zen/go/v1',
      'https://api.deepseek.com/v1',
    ]) {
      expect(normalizeBaseUrl(url)).toBe(url)
    }
  })

  it('strips a pasted endpoint back to its root', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions'))
      .toBe('https://api.deepseek.com/v1')
    expect(normalizeBaseUrl('https://api.openai.com/v1/chat/completions/'))
      .toBe('https://api.openai.com/v1')
    expect(normalizeBaseUrl('https://api.anthropic.com/v1/messages')).toBe('https://api.anthropic.com/v1')
    expect(normalizeBaseUrl('https://api.openai.com/v1/models')).toBe('https://api.openai.com/v1')
    expect(normalizeBaseUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent'))
      .toBe('https://generativelanguage.googleapis.com/v1beta')
  })

  it('does not double the path when a root is pasted with a trailing slash', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com/v1/')).toBe('https://api.deepseek.com/v1')
    expect(normalizeBaseUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com/v1')
  })

  it('guesses the version only for well-known local ports', () => {
    expect(normalizeBaseUrl('http://localhost:11434')).toBe('http://localhost:11434/v1')
    expect(normalizeBaseUrl('http://localhost:1234')).toBe('http://localhost:1234/v1')
    expect(normalizeBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1')
    // an unknown local gateway keeps the root the reader typed
    expect(normalizeBaseUrl('http://localhost:5555')).toBe('http://localhost:5555')
    expect(normalizeBaseUrl('http://myserver.lan')).toBe('http://myserver.lan')
    expect(normalizeBaseUrl('http://myserver.lan/v1')).toBe('http://myserver.lan/v1')
  })

  it('never invents a path for an unknown host or a non-http scheme', () => {
    expect(normalizeBaseUrl('https://llm.example.com')).toBe('https://llm.example.com')
    expect(normalizeBaseUrl('https://llm.example.com/v1/chat/completions')).toBe('https://llm.example.com/v1')
    expect(normalizeBaseUrl('')).toBe('')
    expect(normalizeBaseUrl('   ')).toBe('')
    expect(normalizeBaseUrl('not a url')).toBe('not a url')
    expect(normalizeBaseUrl('file:///etc/passwd')).toBe('file:///etc/passwd')
  })

  it('keeps a query string the reader wrote', () => {
    expect(normalizeBaseUrl('https://azure.example.com/openai/v1?api-version=2024-02-01'))
      .toBe('https://azure.example.com/openai/v1?api-version=2024-02-01')
  })
})

describe('inferProviderType', () => {
  it('recognises the well-known hosts', () => {
    expect(inferProviderType('https://api.anthropic.com/v1')).toBe('anthropic')
    expect(inferProviderType('https://api.anthropic.com')).toBe('anthropic')
    expect(inferProviderType('https://generativelanguage.googleapis.com/v1beta')).toBe('gemini')
    expect(inferProviderType('https://api.deepseek.com')).toBe('openai')
    expect(inferProviderType('https://openrouter.ai/api/v1')).toBe('openai')
  })

  it('falls back to the preset for an unknown host', () => {
    expect(inferProviderType('https://llm.example.com/v1', 'anthropic')).toBe('anthropic')
    expect(inferProviderType('https://llm.example.com/v1', 'gemini')).toBe('gemini')
    expect(inferProviderType('https://llm.example.com/v1')).toBe('openai')
  })

  it('reads path hints on an unknown host (proxies)', () => {
    expect(inferProviderType('https://proxy.example.com/anthropic/v1')).toBe('anthropic')
    expect(inferProviderType('https://proxy.example.com/v1beta')).toBe('gemini')
    expect(inferProviderType('https://proxy.example.com/openai/v1')).toBe('openai')
  })
})

describe('resolveEndpoint', () => {
  it('normalises and classifies in one step', () => {
    expect(resolveEndpoint('https://api.deepseek.com/chat/completions', 'openai'))
      .toEqual({ baseUrl: 'https://api.deepseek.com/v1', type: 'openai' })
    // a custom preset pointing at Anthropic now speaks the Anthropic wire
    expect(resolveEndpoint('https://api.anthropic.com/v1', 'openai'))
      .toEqual({ baseUrl: 'https://api.anthropic.com/v1', type: 'anthropic' })
  })

  it('keeps an explicit Anthropic/Gemini preset (the OpenCode fallback relies on it)', () => {
    expect(resolveEndpoint('https://opencode.ai/zen/go/v1', 'anthropic'))
      .toEqual({ baseUrl: 'https://opencode.ai/zen/go/v1', type: 'anthropic' })
    expect(resolveEndpoint('https://api.openai.com/v1', 'gemini'))
      .toEqual({ baseUrl: 'https://api.openai.com/v1', type: 'gemini' })
  })
})

describe('repairBaseUrlInput', () => {
  it('adds https to a bare host', () => {
    expect(repairBaseUrlInput('api.deepseek.com')).toBe('https://api.deepseek.com')
    expect(repairBaseUrlInput('  api.deepseek.com/v1  ')).toBe('https://api.deepseek.com/v1')
  })

  it('uses http for local and LAN hosts', () => {
    expect(repairBaseUrlInput('localhost:11434')).toBe('http://localhost:11434')
    expect(repairBaseUrlInput('192.168.1.10:8080/v1')).toBe('http://192.168.1.10:8080/v1')
    expect(repairBaseUrlInput('box.local:8000')).toBe('http://box.local:8000')
  })

  it('leaves a complete URL, an empty value and a foreign scheme alone', () => {
    expect(repairBaseUrlInput('https://api.openai.com/v1')).toBe('https://api.openai.com/v1')
    expect(repairBaseUrlInput('http://localhost:11434/v1')).toBe('http://localhost:11434/v1')
    expect(repairBaseUrlInput('')).toBe('')
    expect(repairBaseUrlInput('file:///etc/passwd')).toBe('file:///etc/passwd')
  })
})
