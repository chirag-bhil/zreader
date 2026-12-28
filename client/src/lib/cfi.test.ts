import { describe, expect, it } from 'vitest'
import { createCfiLocationMatcher, isCfiInLocation } from './cfi'

// CFIs used by foliate for this book (real values captured from a reading
// session): a chapter location, a range location, and annotations inside it
const LOC = 'epubcfi(/6/10!/4/2/2[chapter_6]/2/10/1:0)'
const INSIDE = 'epubcfi(/6/10!/4/2/2[chapter_6]/2/10/1:0/1:8)'
const RANGE_LOC = 'epubcfi(/6/10!/4/2/2[chapter_6]/2/10/1:0,/1:20)'


const OTHER_CHAPTER = 'epubcfi(/6/16!/4/2/2[chapter_12]/2/2/1:4)'

describe('isCfiInLocation', () => {
  it('matches exact and prefix CFIs', () => {
    expect(isCfiInLocation(LOC, LOC)).toBe(true)
    expect(isCfiInLocation(INSIDE, LOC)).toBe(true)
  })

  it('treats falsy inputs as no-match', () => {
    expect(isCfiInLocation('', LOC)).toBe(false)
    expect(isCfiInLocation(INSIDE, null)).toBe(false)
    expect(isCfiInLocation(INSIDE, undefined)).toBe(false)
  })

  it('treats a range location as no-match instead of throwing (guarded collapse)', () => {
    // foliate's CFI.collapse throws on range CFIs in this version — the
    // guard must convert that into a graceful false
    expect(() => isCfiInLocation(INSIDE, RANGE_LOC)).not.toThrow()
    expect(isCfiInLocation(INSIDE, RANGE_LOC)).toBe(false)
  })

  it('rejects CFIs from other chapters', () => {
    expect(isCfiInLocation(OTHER_CHAPTER, LOC)).toBe(false)
  })
})

describe('createCfiLocationMatcher', () => {
  it('behaves like isCfiInLocation for a fixed location', () => {
    const matcher = createCfiLocationMatcher(LOC)
    expect(matcher(LOC)).toBe(true)
    expect(matcher(INSIDE)).toBe(true)
    expect(matcher(OTHER_CHAPTER)).toBe(false)
  })

  it('returns a rejecting matcher for a null location', () => {
    const matcher = createCfiLocationMatcher(null)
    expect(matcher('epubcfi(/6/10!/4/2/1:0)')).toBe(false)
    expect(matcher('')).toBe(false)
  })

  it('rejects everything for a range location (collapse is guarded)', () => {
    const matcher = createCfiLocationMatcher(RANGE_LOC)
    expect(() => matcher(INSIDE)).not.toThrow()
    expect(matcher(INSIDE)).toBe(false)
    expect(matcher(INSIDE)).toBe(false)
  })
})
