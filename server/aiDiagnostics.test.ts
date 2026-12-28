import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, initDb } from './db.ts'
import { clearAiCalls, listAiCalls, recordAiCall } from './aiDiagnostics.ts'
import { clearProviderRateLimits, noteProviderBackoff, providerCooldowns } from './aiRuntime.ts'

afterEach(() => {
  closeDb()
  clearAiCalls()
  clearProviderRateLimits()
})

describe('ai call diagnostics', () => {
  it('keeps a bounded log of the newest calls', () => {
    for (let i = 0; i < 60; i++) {
      recordAiCall({ at: i, kind: 'lookup', provider: 'custom', model: 'm', latencyMs: 1, ok: true })
    }
    const calls = listAiCalls()
    expect(calls).toHaveLength(50)
    expect(calls[0].at).toBe(10)
    expect(calls[calls.length - 1].at).toBe(59)
  })

  it('reports only the cooldowns that are still running', () => {
    const cfg = { provider: 'custom', baseUrl: 'https://example.test/v1', model: 'm' }
    noteProviderBackoff(cfg, 30_000)
    const active = providerCooldowns()
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ provider: 'custom', model: 'm' })
    expect(active[0].waitMs).toBeGreaterThan(29_000)
    // a cooldown in the past is not a cooldown
    expect(providerCooldowns(Date.now() + 60_000)).toHaveLength(0)
  })
})

describe('GET /ai/health', () => {
  it('reports an unconfigured provider, then a real failure from the call log', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-health-'))
    initDb(dataDir)

    // a provider that always rate-limits, so the health report has something
    // true to say rather than a guess. A 1s window keeps the retry loop quick
    // (the app honours the cooldown, which is exactly what makes it slow).
    const provider = http.createServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
      res.end(JSON.stringify({ error: { message: 'rate limited, retry in 1s' } }))
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    const port = (provider.address() as AddressInfo).port

    const app = express()
    app.use(express.json())
    app.use('/api', aiRouter())
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
    const get = async (p: string) => (await fetch(`${base}${p}`)).json() as Promise<Record<string, any>>

    expect((await get('/ai/health')).configured).toMatchObject({ key: false, provider: 'custom' })

    await fetch(`${base}/ai/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'custom', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-model', apiKey: 'secret' }),
    })
    await fetch(`${base}/ai/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello', paragraph: 'hello there', lang: 'en' }),
    })

    const health = await get('/ai/health')
    expect(health.configured).toMatchObject({ key: true, keyHint: 'cret', model: 'mock-model' })
    expect(health.summary.total).toBeGreaterThan(0)
    expect(health.lastError).toMatchObject({ kind: 'rate-limit', provider: 'custom', model: 'mock-model' })
    expect(health.calls[0].kind).toBe('lookup')
    // the cooldown list is wired through (its behaviour is unit-tested above —
    // asserting a *live* window here would race the retry loop's own waiting)
    expect(Array.isArray(health.cooldowns)).toBe(true)

    expect(await get('/ai/health')).not.toHaveProperty('configured.apiKey')

    await fetch(`${base}/ai/diagnostics/clear`, { method: 'POST' })
    const cleared = await get('/ai/health')
    expect(cleared.calls).toHaveLength(0)
    expect(cleared.lastError).toBeNull()

    server.close()
    provider.close()
    await rm(dataDir, { recursive: true, force: true })
  })
})
