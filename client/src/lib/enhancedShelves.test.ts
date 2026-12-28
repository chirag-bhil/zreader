import { describe, expect, it } from 'vitest'
import { buildEnhancedSections } from './enhancedShelves'
import type { Book } from '../types'

const book = (over: Partial<Book>): Book => ({
  id: 'b',
  title: 'A book',
  author: 'An author',
  size: 1,
  mime: 'application/epub+zip',
  publisher: null,
  language: 'en',
  published_date: null,
  description: null,
  series: null,
  series_index: null,
  page_count: null,
  favorite: false,
  status: null,
  collections: [],
  tags: [],
  created_at: 1,
  updated_at: 0,
  progress_cfi: null,
  progress_fraction: null,
  completed_at: null,
  cover_url: null,
  file_url: '/files/b',
  ...over,
})

describe('buildEnhancedSections', () => {
  it('an unread book lands in Recently added with no hero', () => {
    const r = buildEnhancedSections([book({ id: '1' })])
    expect(r.hero).toBeNull()
    expect(r.shelves.map(s => s.title)).toEqual(['Recently added'])
    expect(r.shelves[0]!.books.map(b => b.id)).toEqual(['1'])
  })

  it('the most recently read book becomes the hero; the next one fills the shelf', () => {
    const r = buildEnhancedSections([
      book({ id: '1', progress_fraction: 0.4, updated_at: 10 }),
      book({ id: '2', progress_fraction: 0.9, updated_at: 30 }),
      book({ id: '3', progress_fraction: 0.6, updated_at: 20 }),
    ])
    expect(r.hero?.id).toBe('2')
    const cont = r.shelves.find(s => s.title === 'Continue reading')
    expect(cont?.books.map(b => b.id)).toEqual(['3', '1'])
  })

  it('series with 2+ books get a numbered shelf that wins over Recently added', () => {
    const r = buildEnhancedSections([
      book({ id: 's1', title: 'Night Tide', series: 'Harbour', series_index: 2, created_at: 5 }),
      book({ id: 's2', title: 'Night Rise', series: 'Harbour', series_index: 1, created_at: 6 }),
      book({ id: 'l1', title: 'Standalone', completed_at: 9, status: 'completed', created_at: 7 }),
      book({ id: 'x1', title: 'Lonely series', series: 'Solo', series_index: 1, created_at: 8 }),
    ])
    const harbour = r.shelves.find(s => s.title === 'Harbour')
    expect(harbour?.books.map(b => b.id)).toEqual(['s2', 's1']) // series order
    expect(harbour?.numbered).toBe(true)
    const added = r.shelves.find(s => s.title === 'Recently added')
    // the one-book series is NOT a shelf — its book joins the standalone books
    expect(added?.books.map(b => b.id).sort()).toEqual(['l1', 'x1'])
    expect(r.shelves.map(s => s.title)).not.toContain('The library')
  })

  it('a finished book never becomes the hero, and Recently added skips in-progress books', () => {
    const r = buildEnhancedSections([
      book({ id: 'done', progress_fraction: 1, completed_at: 5, updated_at: 99, created_at: 1 }),
      book({ id: 'mid', progress_fraction: 0.5, updated_at: 50, created_at: 2 }),
      book({ id: 'fresh', created_at: 10 }),
    ])
    expect(r.hero?.id).toBe('mid')
    expect(r.shelves.find(s => s.title === 'Recently added')?.books.map(b => b.id)).toEqual(['fresh', 'done'])
    expect(r.shelves.map(s => s.title)).not.toContain('The library')
  })
})
