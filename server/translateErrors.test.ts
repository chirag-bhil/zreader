import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { aidsRouter } from './aids.ts'

// Reported as a tone bug: picking the same source and target language showed
// MyMemory's all-caps envelope banner ("PLEASE SELECT TWO DISTINCT LANGUAGES")
// as if it were the translation. The proxy must read the envelope and surface
// failures as errors with a human sentence.

afterEach(() => {
  vi.unstubAllGlobals()
})

async function withServer(run: (get: (path: string) => Promise<Response>) => Promise<void>) {
  // capture the real fetch BEFORE the test stubs it — the helper itself must
  // reach the local server while the route's outbound MyMemory call is stubbed
  const realFetch = globalThis.fetch
  const app = express()
  app.use('/api', aidsRouter())
  const server = app.listen(0, '127.0.0.1', () => {})
  await new Promise<void>(resolve => server.on('listening', resolve))
  const port = (server.address() as AddressInfo).port
  try {
    await run((path: string) => realFetch(`http://127.0.0.1:${port}/api${path}`))
  } finally {
    server.close()
  }
}

const myMemory = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

describe('free translation honest errors', () => {
  it('reports a same-language pair as an error, never as the translation', async () => {
    await withServer(async get => {
      vi.stubGlobal('fetch', vi.fn(async () => myMemory({
        responseData: { translatedText: 'PLEASE SELECT TWO DISTINCT LANGUAGES' },
        responseStatus: 403,
        responseDetails: 'PLEASE SELECT TWO DISTINCT LANGUAGES',
      })))
      const res = await get('/translate?text=hea&from=en&to=en')
      expect(res.status).toBe(422)
      const body = await res.json() as { error: string }
      expect(body.error).toBe('Source and target language are the same — pick two different ones.')
      expect(body.error).not.toMatch(/PLEASE SELECT/)
    })
  })

  it('reports an exhausted free quota with a pointer to the AI engine', async () => {
    await withServer(async get => {
      vi.stubGlobal('fetch', vi.fn(async () => myMemory({
        responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' },
        responseStatus: 403,
        responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY',
      })))
      const res = await get('/translate?text=quota+case&from=en&to=de')
      expect(res.status).toBe(422)
      const body = await res.json() as { error: string }
      expect(body.error).toContain('out of quota')
    })
  })

  it('still returns a real translation on a healthy envelope', async () => {
    await withServer(async get => {
      vi.stubGlobal('fetch', vi.fn(async () => myMemory({
        responseData: { translatedText: 'Hola' },
        responseStatus: 200,
        responseDetails: '',
      })))
      const res = await get('/translate?text=hello&from=en&to=es')
      expect(res.status).toBe(200)
      const body = await res.json() as { translated: string }
      expect(body.translated).toBe('Hola')
    })
  })

  it('fails honestly when the envelope has neither a status error nor a translation', async () => {
    await withServer(async get => {
      vi.stubGlobal('fetch', vi.fn(async () => myMemory({ responseData: {} })))
      const res = await get('/translate?text=empty&from=en&to=fr')
      expect(res.status).toBe(502)
      const body = await res.json() as { error: string }
      expect(body.error).toBe('translation failed')
    })
  })
})
