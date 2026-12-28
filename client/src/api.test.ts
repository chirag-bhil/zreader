import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveProgress, sendAiChat } from './api'

const { queueOfflineMutation } = vi.hoisted(() => ({ queueOfflineMutation: vi.fn() }))
vi.mock('./lib/offline', () => ({ queueOfflineMutation }))

const doneEvent = {
  type: 'done',
  user: { id: 'user-1', book_id: 'book-1', role: 'user', content: 'Question', context: null, created_at: 1 },
  assistant: { id: 'assistant-1', book_id: 'book-1', role: 'assistant', content: 'Answer', context: null, created_at: 2 },
  toolEvents: [],
  indexed: true,
}

const ndjsonResponse = () => new Response(`${JSON.stringify(doneEvent)}\n`, {
  status: 200,
  headers: { 'content-type': 'application/x-ndjson' },
})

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

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('sendAiChat authentication', () => {
  it('sends the stored bearer token with the streaming request', async () => {
    localStorage.setItem('zreader.token', 'stored-token')
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ndjsonResponse())
    vi.stubGlobal('fetch', fetchMock)

    const result = await sendAiChat('chat-1', 'Question', undefined)

    expect(result.assistant.content).toBe('Answer')
    expect(fetchMock).toHaveBeenCalledOnce()
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer stored-token')
  })

  it('prompts for a corrected token and retries the stream', async () => {
    localStorage.setItem('zreader.token', 'wrong-token')
    vi.spyOn(window, 'prompt').mockReturnValue('corrected-token')
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const authorization = new Headers(init.headers).get('Authorization')
      if (authorization === 'Bearer corrected-token') return ndjsonResponse()
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await sendAiChat('chat-1', 'Question', undefined)

    expect(result.assistant.content).toBe('Answer')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem('zreader.token')).toBe('corrected-token')
    expect(window.prompt).toHaveBeenCalledWith('This zreader server is protected. Enter the access token:', 'wrong-token')
  })
})

describe('saveProgress offline handling', () => {
  beforeEach(() => {
    queueOfflineMutation.mockClear()
  })

  it('queues the progress when the transport fails (real offline)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

    await saveProgress('book-1', 'epubcfi(/6/4!/4/2)', 0.42)

    expect(queueOfflineMutation).toHaveBeenCalledWith('progress', 'book-1', {
      cfi: 'epubcfi(/6/4!/4/2)',
      fraction: 0.42,
    })
  })

  it('does not queue progress the server refused — a rejected request can never be replayed', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)

    await saveProgress('book-1', 'epubcfi(/6/4!/4/2)', 0.42)

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(queueOfflineMutation).not.toHaveBeenCalled()
  })

  it('drops a vanished book instead of queueing it forever', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('gone', { status: 404 })))

    await saveProgress('book-1', 'epubcfi(/6/4!/4/2)', 0.42)

    expect(queueOfflineMutation).not.toHaveBeenCalled()
  })
})
