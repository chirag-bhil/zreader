import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, initDb, type BookRow } from './db.ts'

const dirs: string[] = []

afterEach(async () => {
  closeDb()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const bookRow = (id: string): BookRow => ({
  id,
  title: 'Pace Store',
  author: 'A',
  file: 'files/pace.epub',
  file_mime: 'application/epub+zip',
  cover: null,
  cover_mime: null,
  size: 1,
  publisher: null,
  language: 'en',
  published_date: null,
  description: null,
  series: null,
  series_index: null,
  page_count: null,
  favorite: 0,
  status: 'reading',
  progress_cfi: null,
  progress_fraction: 0,
  updated_at: 1,
  created_at: 1,
})

describe('forward-progress pace store', () => {
  it('records a baseline, then only the fraction actually advanced', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-pace-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    // first heartbeat: mid-book baseline, no measured distance yet. The
    // balance starts stalled-time-capped: those seconds predate tracking
    db.recordReadingPace('b', 600, 0.2)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 120, fraction: 0 }])

    // 10% further: that is the distance those seconds bought. The cap mirrors
    // what the server passes (maxPaceAdvance for a 10-minute heartbeat over a
    // ~600-page book) — with the default 0.05 this WOULD be a jump
    db.recordReadingPace('b', 600, 0.3, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 240, fraction: 0.1 }])

    // flipping back must not subtract progress; the re-read time counts only
    // within the stall budget (120s here — the rest of the beat is uncounted)
    db.recordReadingPace('b', 600, 0.25, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 360, fraction: 0.1 }])

    // returning to the previous furthest point is not new progress, and the
    // stall budget is already spent by the beat above — nothing is credited
    db.recordReadingPace('b', 600, 0.3, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 360, fraction: 0.1 }])

    // passing it again counts only the new ground (still no budget left)
    db.recordReadingPace('b', 600, 0.35, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 360, fraction: 0.15 }])
  })

  it('treats an implausibly fast advance as a jump: time counts, distance does not', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-pace-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    db.recordReadingPace('b', 600, 0.2)
    db.recordReadingPace('b', 600, 0.3, 0.15)

    // a TOC tap lands 45% ahead within one 30-second heartbeat — no reader
    // reads that fast, so the anchor moves but the distance is not credited
    db.recordReadingPace('b', 30, 0.75, 0.05)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 270, fraction: 0.1 }])

    // reading resumes from the new anchor: ground already passed is not
    // re-credited, new ground past it is
    db.recordReadingPace('b', 600, 0.78, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 390, fraction: 0.13 }])
  })

  it('caps stalled time so annotating cannot collapse the measured pace, and refills on progress', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-pace-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    // 10 minutes of baseline + one 10% advance, both budget-capped
    db.recordReadingPace('b', 600, 0.2)
    db.recordReadingPace('b', 600, 0.3, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 240, fraction: 0.1 }])

    // the annotation marathon: 30 minutes at the same position. Only the
    // first two minutes of it buy pace credit — the reported "time left"
    // must survive a session spent highlighting instead of reading
    db.recordReadingPace('b', 600, 0.3)
    db.recordReadingPace('b', 600, 0.3)
    db.recordReadingPace('b', 600, 0.3)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 360, fraction: 0.1 }])

    // reading again refills the budget once the advance lands; the beat that
    // advances gets nothing (budget spent), the NEXT advance is credited
    db.recordReadingPace('b', 600, 0.35, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 360, fraction: 0.15 }])
    db.recordReadingPace('b', 300, 0.4, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 480, fraction: 0.2 }])
  })

  it('stores float-dust progress as zero so a never-opened book stays unread', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-pace-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    // the phantom fraction observed in the wild: Number.EPSILON, written by
    // something other than reading — it must not count as "started"
    db.setProgress('b', 'epubcfi(/6/2!/4,/2,/12/1:41)', 2.220446049250313e-16)
    expect(db.getBook('b')!.progress_fraction).toBe(0)
    // a real fraction still lands untouched
    db.setProgress('b', 'epubcfi(/6/2!/4,/2,/12/1:41)', 0.58)
    expect(db.getBook('b')!.progress_fraction).toBe(0.58)
  })

  it('re-baselines rows measured before the stall-budget fix, once', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-pace-repair-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook({ ...bookRow('old'), progress_fraction: 0.42 })
    db.insertBook({ ...bookRow('fresh'), progress_fraction: 0.9 })

    // a poisoned pre-fix row (old updated_at) and a healthy post-fix row
    db.recordReadingPace('old', 60, 0.42)
    const poisoned = db.db.prepare('UPDATE book_pace SET seconds = 72000, fraction = 0.05, updated_at = ? WHERE book_id = ?')
      .run(Date.parse('2026-10-30T00:00:00Z'), 'old')
    expect(poisoned.changes).toBe(1)
    db.recordReadingPace('fresh', 600, 0.9)
    db.db.prepare('UPDATE book_pace SET updated_at = ? WHERE book_id = ?')
      .run(Date.parse('2026-11-02T00:00:00Z'), 'fresh')

    db.repairReadingPace()

    // the poisoned row is re-baselined at the book's current position
    expect(db.getReadingPaces().find(p => p.book_id === 'old')).toEqual({ book_id: 'old', seconds: 0, fraction: 0 })
    // the post-fix row keeps its (bounded) measurement
    expect(db.getReadingPaces().find(p => p.book_id === 'fresh')!.seconds).toBeGreaterThan(0)

    // idempotent: a second run changes nothing (updated_at moved past the cutoff)
    db.repairReadingPace()
    expect(db.getReadingPaces().find(p => p.book_id === 'old')).toEqual({ book_id: 'old', seconds: 0, fraction: 0 })
  })
})
