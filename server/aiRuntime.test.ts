import { afterEach, describe, expect, it } from 'vitest'
import {
  clearProviderRateLimits,
  hostRateKey,
  noteProviderFast,
  noteProviderRateLimit,
  providerCooldowns,
  withProviderSlot,
  type ProviderRateConfig,
} from './aiRuntime.ts'

/* A provider that says "too fast" must not be asked again at the old speed,
 * and two models on ONE host must share the limiter — a provider meters per
 * host and account, not per model.
 */

afterEach(() => clearProviderRateLimits())

const cfg = (model: string, provider = 'custom'): ProviderRateConfig => ({
  provider,
  baseUrl: 'https://gateway.test/v1',
  model,
})

describe('the rate limiter', () => {
  it('counts the rate per host, not per model', () => {
    expect(hostRateKey(cfg('model-a'))).toBe(hostRateKey(cfg('model-b')))
    // a different provider on the same host keeps its own limiter
    expect(hostRateKey(cfg('model-a'))).not.toBe(hostRateKey(cfg('model-a', 'other')))
  })

  it('keeps two models on one host apart in time', async () => {
    const started = Date.now()
    await withProviderSlot(cfg('model-a'), async () => 'a')
    await withProviderSlot(cfg('model-b'), async () => 'b')
    // the second call waited for the host's floor, not its own
    expect(Date.now() - started).toBeGreaterThanOrEqual(450)
  })

  it('learns a slower pace from a rate limit and forgets it after successes', async () => {
    const c = cfg('model-a')
    noteProviderRateLimit(c, null)
    const learned = providerCooldowns().find(entry => entry.provider === 'custom')
    // the bucket is keyed by host now, so the entry has no model
    expect(learned?.intervalMs).toBeGreaterThan(500)

    // three brisk answers halve it again
    for (let i = 0; i < 3; i++) noteProviderFast(c)
    const after = providerCooldowns().find(entry => entry.provider === 'custom')
    expect(after?.intervalMs ?? 500).toBeLessThan(learned?.intervalMs ?? 500)
  })

  it('does not slow a provider down that never complained', () => {
    noteProviderFast(cfg('model-a'))
    noteProviderFast(cfg('model-a'))
    const entry = providerCooldowns().find(e => e.provider === 'custom')
    expect(entry?.intervalMs ?? 500).toBe(500)
  })
})
