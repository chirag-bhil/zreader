import { describe, expect, it } from 'vitest'
import { toMetadataCandidate } from './enrich.ts'

describe('metadata candidates', () => {
  it('normalizes OpenLibrary search fields for the client', () => {
    expect(toMetadataCandidate({
      key: '/works/OL123W',
      title: '  The Book  ',
      author_name: ['A. Author', 'B. Author'],
      first_publish_year: 1999,
      publisher: ['Publisher'],
      language: ['eng'],
      cover_i: 42,
    })).toMatchObject({
      key: '/works/OL123W',
      title: 'The Book',
      author: 'A. Author, B. Author',
      year: 1999,
      publisher: 'Publisher',
      language: 'en',
      coverId: 42,
      subjects: [],
      editionCount: 0,
      rating: null,
      ratingCount: null,
    })
  })

  it('uses safe defaults when optional search fields are absent', () => {
    expect(toMetadataCandidate({ key: '/works/OL123W' })).toMatchObject({
      key: '/works/OL123W',
      title: 'Untitled',
      author: '',
      year: null,
      publisher: '',
      language: '',
      coverId: null,
      subjects: [],
      editionCount: 0,
      rating: null,
      ratingCount: null,
    })
  })

  it('keeps the ranking signals Open Library returns', () => {
    expect(toMetadataCandidate({
      key: '/works/OL9W',
      title: 'Ranked',
      author_name: ['Writer'],
      subject: ['Fantasy', 'Epic fantasy', ''],
      edition_count: 40,
      ratings_average: 4.4,
      ratings_count: 120,
    })).toMatchObject({
      subjects: ['Fantasy', 'Epic fantasy'],
      editionCount: 40,
      rating: 4.4,
      ratingCount: 120,
    })
  })
})
