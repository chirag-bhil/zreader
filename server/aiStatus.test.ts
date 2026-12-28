import { describe, expect, it } from 'vitest'
import { AiDeadlineError, AiProviderResponseError } from './aiRuntime.ts'
import { HttpError, QuotaError, aiErrorPayload, describeAiError } from './aiStatus.ts'

const cfg = { provider: 'custom', model: 'some-model' }

describe('describeAiError', () => {
  it('reports a rate limit with the provider window and says retry helps', () => {
    const err = new HttpError(429, '{"error":{"message":"rate limited"}}', new Headers({ 'retry-after': '18' }))
    const report = describeAiError(err, cfg)
    expect(report.kind).toBe('rate-limit')
    expect(report.retryable).toBe(true)
    expect(report.retryAfterSeconds).toBe(19)
    expect(report.httpStatus).toBe(429)
    expect(report.detail).toBe('rate limited')
    expect(report.provider).toBe('custom')
    expect(report.model).toBe('some-model')
  })

  it('names a 402 as quota that retrying will not fix', () => {
    const report = describeAiError(new HttpError(402, '{"error":{"message":"Insufficient credits"}}'), cfg)
    expect(report.kind).toBe('quota')
    expect(report.retryable).toBe(false)
    expect(report.message).toContain('credits')
  })

  it('treats a quota error with a named window as waitable', () => {
    const err = new HttpError(429, '{"error":{"message":"quota exceeded, retry in 12s"}}', new Headers())
    const report = describeAiError(err, cfg)
    expect(report.retryable).toBe(true)
    expect(report.retryAfterSeconds).toBe(13)
  })

  it('keeps a 429 with no retry window as hard quota', () => {
    const report = describeAiError(new HttpError(429, '{"error":{"message":"quota exceeded for today"}}'), cfg)
    expect(report).toMatchObject({ kind: 'quota', retryable: false, httpStatus: 429 })
  })

  it('never offers a retry for a rejected key or a missing config', () => {
    expect(describeAiError(new HttpError(401, 'invalid api key'), cfg)).toMatchObject({ kind: 'auth', retryable: false })
    expect(describeAiError(new Error('no-api-key'), cfg)).toMatchObject({ kind: 'config', retryable: false })
    expect(describeAiError(new Error('no-config'), cfg)).toMatchObject({ kind: 'config', retryable: false })
  })

  it('names a retired model as a config problem, with the replacement', () => {
    const body = '{"error":{"message":"This model is unavailable for free. use this slug instead: vendor/model-2"}}'
    const report = describeAiError(new HttpError(404, body), cfg)
    expect(report.kind).toBe('config')
    expect(report.message).toContain('vendor/model-2')
  })

  it('reports a deadline as a timeout, not a provider error', () => {
    // AbortSignal.timeout() rejects with a TimeoutError whose message says
    // nothing useful — the reader must still be told it was a timeout
    const report = describeAiError(new DOMException('The operation was aborted.', 'TimeoutError'), cfg)
    expect(report.kind).toBe('timeout')
    expect(report.retryable).toBe(true)
    expect(report.message).toContain('did not answer in time')
    expect(describeAiError(new AiDeadlineError(), cfg).kind).toBe('timeout')
  })

  it('keeps a user stop out of the timeout bucket', () => {
    const report = describeAiError(new DOMException('The operation was aborted.', 'AbortError'), cfg)
    expect(report.kind).not.toBe('timeout')
  })

  it('treats an empty model answer as a retryable provider failure', () => {
    const report = describeAiError(new AiProviderResponseError('The provider returned no assistant text or tool call'), cfg)
    expect(report.kind).toBe('provider')
    expect(report.retryable).toBe(true)
  })

  it('carries a 5xx through as a provider failure that can be retried', () => {
    const report = describeAiError(new HttpError(503, 'upstream busy'), cfg)
    expect(report.kind).toBe('provider')
    expect(report.retryable).toBe(true)
    expect(report.httpStatus).toBe(503)
  })

  it('reports an exhausted quota as quota even when it arrives as a thrown QuotaError', () => {
    expect(describeAiError(new QuotaError('provider quota exhausted'), cfg)).toMatchObject({
      kind: 'quota',
      retryable: false,
    })
  })

  it('emits exactly the fields the client renders, and no key material', () => {
    const payload = aiErrorPayload(new HttpError(500, 'boom'), cfg)
    expect(Object.keys(payload).sort()).toEqual([
      'detail', 'httpStatus', 'kind', 'model', 'provider', 'retryAfterSeconds', 'retryable',
    ])
    expect(JSON.stringify(payload)).not.toContain('apiKey')
  })
})
