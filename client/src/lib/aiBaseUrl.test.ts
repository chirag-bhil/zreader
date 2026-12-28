import { describe, expect, it } from 'vitest'
import { matchBaseUrlOption, type BaseUrlOption } from './aiBaseUrl'

const options: BaseUrlOption[] = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', preset: 'openai' },
  { label: 'Anthropic', url: 'https://api.anthropic.com/v1', preset: 'anthropic' },
  { label: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta', preset: 'gemini' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', preset: 'groq' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', preset: 'deepseek' },
  { label: 'Perplexity', url: 'https://api.perplexity.ai', preset: 'perplexity' },
  { label: 'Ollama', url: 'http://localhost:11434/v1', preset: 'ollama' },
]

describe('matchBaseUrlOption', () => {
  it('matches a bare host without the version segment', () => {
    expect(matchBaseUrlOption('https://api.deepseek.com', options)?.preset).toBe('deepseek')
    expect(matchBaseUrlOption('api.anthropic.com', options)?.preset).toBe('anthropic')
  })

  it('matches the exact base URL', () => {
    expect(matchBaseUrlOption('https://api.groq.com/openai/v1', options)?.preset).toBe('groq')
    expect(matchBaseUrlOption('https://generativelanguage.googleapis.com/v1beta', options)?.preset).toBe('gemini')
  })

  it('matches a pasted full endpoint', () => {
    expect(matchBaseUrlOption('https://api.deepseek.com/v1/chat/completions', options)?.preset).toBe('deepseek')
  })

  it('prefers the deepest path match on a shared host', () => {
    const shared: BaseUrlOption[] = [
      { label: 'Root', url: 'https://gateway.example.com', preset: 'root' },
      { label: 'Anthropic proxy', url: 'https://gateway.example.com/anthropic/v1', preset: 'proxy' },
    ]
    expect(matchBaseUrlOption('https://gateway.example.com/anthropic/v1', shared)?.preset).toBe('proxy')
    expect(matchBaseUrlOption('https://gateway.example.com/v1', shared)?.preset).toBe('root')
  })

  it('matches local servers by host:port', () => {
    expect(matchBaseUrlOption('http://localhost:11434', options)?.preset).toBe('ollama')
    expect(matchBaseUrlOption('http://localhost:9999', options)).toBeNull()
  })

  it('returns null for unknown hosts, empty values and non-http schemes', () => {
    expect(matchBaseUrlOption('https://llm.example.com/v1', options)).toBeNull()
    expect(matchBaseUrlOption('', options)).toBeNull()
    expect(matchBaseUrlOption('   ', options)).toBeNull()
    expect(matchBaseUrlOption('not a url', options)).toBeNull()
  })
})
