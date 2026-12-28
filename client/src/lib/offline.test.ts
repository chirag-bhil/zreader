import { describe, expect, it } from 'vitest'
import { isTerminalReplayStatus, sortMutations, type OfflineMutation, type OfflineMutationKind } from './offline'

const m = (kind: OfflineMutationKind, ts: number, id = `${kind}-${ts}`): OfflineMutation => ({
  id,
  kind,
  bookId: 'b1',
  payload: {},
  ts,
})

describe('sortMutations', () => {
  it('orders by time first', () => {
    const out = sortMutations([m('progress', 300), m('annotation-add', 100), m('annotation-patch', 200)])
    expect(out.map(x => x.kind)).toEqual(['annotation-add', 'annotation-patch', 'progress'])
  })

  it('puts an annotation-add before a patch from the same millisecond', () => {
    // Date.now() ties constantly and getAll order is unspecified, so a patch
    // could replay before the add that creates its target
    const out = sortMutations([m('annotation-patch', 500), m('annotation-add', 500)])
    expect(out.map(x => x.kind)).toEqual(['annotation-add', 'annotation-patch'])
  })

  it('puts an annotation-add before a delete from the same millisecond', () => {
    const out = sortMutations([m('annotation-delete', 500), m('annotation-add', 500)])
    expect(out.map(x => x.kind)).toEqual(['annotation-add', 'annotation-delete'])
  })

  it('does not mutate the input', () => {
    const input = [m('progress', 200), m('annotation-add', 100)]
    sortMutations(input)
    expect(input.map(x => x.kind)).toEqual(['progress', 'annotation-add'])
  })
})

describe('isTerminalReplayStatus', () => {
  it('treats a missing target as terminal so the queue cannot wedge', () => {
    expect(isTerminalReplayStatus(404)).toBe(true)
    expect(isTerminalReplayStatus(410)).toBe(true)
  })

  it('keeps every other failure retryable', () => {
    for (const status of [400, 401, 403, 409, 429, 500, 502, 503]) {
      expect(isTerminalReplayStatus(status)).toBe(false)
    }
  })
})
