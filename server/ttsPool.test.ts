import { describe, expect, it } from 'vitest'
import { pickUsableConn, shouldRetireConn, type PooledConn } from './tts.ts'

const conn = (over: Partial<PooledConn>): PooledConn => ({
  ws: {} as PooledConn['ws'],
  key: 'en-US-AriaNeural|en-US|100',
  busy: false,
  lastUsed: Date.now(),
  alive: true,
  utterances: 0,
  ...over,
})

// Measured against the real provider (see tts.ts): Edge rate-shapes a
// connection driven back-to-back — ~0.3s per utterance when fresh, 1.0-1.3s
// after ~20 rapid utterances, 2-8s late in a long session. The pool must
// therefore rotate sockets instead of reusing one forever, or the client
// pipeline cannot out-synthesize playback and the reader hears breaks.

describe('pickUsableConn (rotation policy)', () => {
  it('prefers the least-used idle socket so siblings share the load', () => {
    const a = conn({ utterances: 8 })
    const b = conn({ utterances: 2 })
    expect(pickUsableConn([a, b])).toBe(b)
    expect(pickUsableConn([b, a])).toBe(b)
  })

  it('never serves a busy, dead or quota-exhausted socket', () => {
    const busy = conn({ busy: true })
    const dead = conn({ alive: false })
    const full = conn({ utterances: 12 })
    const fresh = conn({ utterances: 1 })
    expect(pickUsableConn([busy, dead, full])).toBeUndefined()
    expect(pickUsableConn([busy, dead, full, fresh])).toBe(fresh)
  })

  it('round-robins between two equally-used sockets via the utterance count', () => {
    // a and b alternate: whoever served fewer utterances serves next, so
    // neither accumulates the back-to-back load that Edge rate-shapes
    const a = conn({ utterances: 3 })
    const b = conn({ utterances: 3, lastUsed: 1 })
    const first = pickUsableConn([a, b])
    first!.busy = true
    first!.utterances++
    first!.busy = false
    expect(pickUsableConn([a, b])).toBe(first === a ? b : a)
  })
})

describe('shouldRetireConn (rotation policy)', () => {
  it('retires a socket that served its utterance quota', () => {
    expect(shouldRetireConn(conn({ utterances: 12 }))).toBe(true)
    expect(shouldRetireConn(conn({ utterances: 11 }))).toBe(false)
  })

  it('retires a socket that died mid-utterance', () => {
    expect(shouldRetireConn(conn({ alive: false }))).toBe(true)
  })
})
