import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('AI provider credential changes', () => {
  it('requires a new key before an existing key can follow a changed host', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-config-'))
    const db = initDb(dataDir)
    db.setSetting('ai', JSON.stringify({
      provider: 'openai',
      baseUrl: 'https://trusted.example/v1',
      model: 'model-1',
      apiKey: 'original-secret',
      promptId: 'context',
      promptCustom: '',
      translatePromptId: 'natural',
      translatePromptCustom: '',
      chatPromptCustom: '',
      summaryPromptCustom: '',
      webSearch: 'off',
      taskModels: { chat: 'chat-model', summary: 'summary-model' },
    }))

    const app = express()
    app.use(express.json())
    app.use(aiRouter())
    const server = await new Promise<http.Server>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })
    const port = (server.address() as AddressInfo).port
    const put = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/ai/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

    try {
      const invalidUrl = await put({ baseUrl: 'file:///etc/passwd' })
      expect(invalidUrl.status).toBe(400)
      await expect(invalidUrl.json()).resolves.toMatchObject({ error: 'invalid-config' })

      const longModel = await put({ model: 'x'.repeat(161) })
      expect(longModel.status).toBe(400)

      const rejected = await put({ baseUrl: 'https://attacker.example/v1' })
      expect(rejected.status).toBe(409)
      await expect(rejected.json()).resolves.toMatchObject({ error: 'key-confirmation-required' })
      expect(JSON.parse(getDb().getSetting('ai') ?? '{}')).toMatchObject({
        baseUrl: 'https://trusted.example/v1',
        apiKey: 'original-secret',
      })

      const replaced = await put({
        baseUrl: 'https://attacker.example/v1',
        apiKey: 'replacement-key',
      })
      expect(replaced.status).toBe(200)
      await expect(replaced.json()).resolves.toMatchObject({
        baseUrl: 'https://attacker.example/v1',
        hasKey: true,
        keyHint: '-key',
      })

      const patched = await put({ taskModels: { lookup: 'lookup-model' } })
      expect(patched.status).toBe(200)
      await expect(patched.json()).resolves.toMatchObject({
        taskModels: {
          chat: 'chat-model',
          summary: 'summary-model',
          lookup: 'lookup-model',
        },
      })

      const removed = await put({ taskModels: { chat: null } })
      expect(removed.status).toBe(200)
      await expect(removed.json()).resolves.toMatchObject({
        taskModels: {
          summary: 'summary-model',
          lookup: 'lookup-model',
        },
      })

      const sameHost = await put({ baseUrl: 'https://attacker.example/openai/v1' })
      expect(sameHost.status).toBe(200)
      await expect(sameHost.json()).resolves.toMatchObject({
        baseUrl: 'https://attacker.example/openai/v1',
        hasKey: true,
      })

      const cleared = await put({
        baseUrl: 'https://another.example/v1',
        clearKey: true,
      })
      expect(cleared.status).toBe(200)
      await expect(cleared.json()).resolves.toMatchObject({
        baseUrl: 'https://another.example/v1',
        hasKey: false,
        keyHint: null,
      })
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
