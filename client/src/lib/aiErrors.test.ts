import { describe, expect, it } from 'vitest'
import { classifyAiError, parseAiError } from './aiErrors'

describe('parseAiError', () => {
  const thrown = (status: string, body: unknown) =>
    new Error(`${status}: ${JSON.stringify(body)}`)

  it('prefers the server structured report over text guessing', () => {
    const info = parseAiError(thrown('429 Too Many Requests', {
      error: 'quota-exhausted',
      message: 'The AI provider is out of quota or credits — try again later.',
      kind: 'rate-limit',
      detail: 'Please retry in 18.3s',
      retryable: true,
      retryAfterSeconds: 19,
    }))
    expect(info.kind).toBe('rate-limit')
    expect(info.retryable).toBe(true)
    expect(info.retryAfterSeconds).toBe(19)
    expect(info.detail).toBe('Please retry in 18.3s')
    expect(info.message).toContain('out of quota')
  })

  it('keeps the provider detail for a hard auth failure and says retry will not help', () => {
    const info = parseAiError(thrown('401 Unauthorized', {
      error: 'provider-error',
      message: 'The AI provider rejected the API key.',
      kind: 'auth',
      detail: 'invalid_api_key',
      retryable: false,
      retryAfterSeconds: null,
    }))
    expect(info.kind).toBe('auth')
    expect(info.retryable).toBe(false)
    expect(info.detail).toBe('invalid_api_key')
  })

  it('names an invalid answer as retryable, because a sample can come back malformed', () => {
    const info = parseAiError(thrown('502 Bad Gateway', {
      error: 'AI returned an unreadable response',
      kind: 'invalid-response',
      retryable: true,
    }))
    expect(info.kind).toBe('invalid-response')
    expect(info.retryable).toBe(true)
    expect(info.message).toBe('AI returned an unreadable response')
  })

  it('falls back to text classification for an older server with no report', () => {
    expect(parseAiError(thrown('428: ', { error: 'no-key', message: 'No AI provider configured' })).kind).toBe('config')
    expect(parseAiError(new Error('Failed to fetch')).kind).toBe('network')
    expect(parseAiError(new Error('Failed to fetch')).retryable).toBe(true)
  })

  it('never claims a quota failure is retryable without a named window', () => {
    const info = parseAiError(thrown('429: ', { error: 'quota-exhausted', message: 'out of credits' }))
    expect(info.kind).toBe('quota')
    expect(info.retryable).toBe(false)
    expect(info.retryAfterSeconds).toBeNull()
  })

  it('uses the fallback text only when the server said nothing usable', () => {
    expect(parseAiError(new Error('boom'), 'Could not reach the provider.').message).toBe('Could not reach the provider.')
  })
})

describe('classifyAiError', () => {
  it('recognizes missing provider configuration', () => {
    expect(classifyAiError(new Error('428: no-config'))).toBe('config')
    expect(classifyAiError(new Error('428: no-key'))).toBe('config')
  })

  it('recognizes access-token failures', () => {
    expect(classifyAiError(new Error('401 Unauthorized'))).toBe('auth')
    expect(classifyAiError(new Error('access token rejected'))).toBe('auth')
  })

  it('recognizes provider and network failures', () => {
    expect(classifyAiError(new Error('502: provider-error'))).toBe('provider')
    expect(classifyAiError(new Error('Failed to fetch'))).toBe('network')
    expect(classifyAiError(new Error('The request timed out'))).toBe('network')
  })

  it('recognizes quota exhaustion from stream and HTTP failures', () => {
    expect(classifyAiError(new Error('quota-exhausted: The AI provider is out of quota or credits'))).toBe('quota')
    expect(classifyAiError(new Error('429 Too Many Requests: {"error":"quota-exhausted"}'))).not.toBe('network')
  })

  it('recognizes a rate limit even when the message has no status code', () => {
    expect(classifyAiError(new Error('The AI provider rate-limited this request'))).toBe('rate-limit')
  })

  it('falls back to unknown for unclassified failures', () => {
    expect(classifyAiError(new Error('unexpected response'))).toBe('unknown')
  })
})
