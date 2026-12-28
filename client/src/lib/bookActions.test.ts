import { describe, expect, it, vi } from 'vitest'
import { addAndToggleTag } from './bookActions'

describe('addAndToggleTag', () => {
  it('trims, creates and toggles, returning true so the input clears', async () => {
    const createTag = vi.fn(async (name: string) => ({ id: `t-${name}` }))
    const toggleTag = vi.fn()
    const ok = await addAndToggleTag('  fantasy  ', createTag, toggleTag)
    expect(ok).toBe(true)
    expect(createTag).toHaveBeenCalledWith('fantasy')
    expect(toggleTag).toHaveBeenCalledWith('t-fantasy')
  })

  it('ignores blank input without creating a tag', async () => {
    const createTag = vi.fn(async () => ({ id: 'x' }))
    const toggleTag = vi.fn()
    expect(await addAndToggleTag('   ', createTag, toggleTag)).toBe(false)
    expect(createTag).not.toHaveBeenCalled()
    expect(toggleTag).not.toHaveBeenCalled()
  })

  it('does not toggle when the tag could not be created', async () => {
    const createTag = vi.fn(async () => null)
    const toggleTag = vi.fn()
    expect(await addAndToggleTag('sci-fi', createTag, toggleTag)).toBe(false)
    expect(toggleTag).not.toHaveBeenCalled()
  })
})
