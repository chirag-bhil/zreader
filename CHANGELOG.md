# Changelog

Newest first. Version numbers are git tags, and the in-app **About zreader**
dialog shows the version, build commit and build time of whatever you are
running — so "am I on the latest?" is answerable without leaving the app.

## v0.10.8 — 2026-12-10

### One search box, and picks that know your shelf

- **Search sits at the top.** Discover has one search field again. A
  sparkles button toggles **Ask AI** without adding a second box; the field,
  button and hint change with the mode, and the AI toggle explains itself
  (and opens settings) when Discover AI is off.
- **Ask AI is a real catalogue search.** The model now returns one to three
  searches instead of a single string. They all run, the results are merged,
  deduplicated by work, checked against the books you own/saved/hid, and
  ranked against your words. The notice lists exactly what was searched.
- **"For you" is ranked, not cat-open.** A server-side taste profile reads
  authors, subjects, series, language, favorites, reading status,
  annotations, wishlist and feedback; candidates get an affinity score,
  language-scoped catalogue queries, work-level duplicate exclusion,
  author caps (2–3) and a reason on every card ("More from …", "Because you
  like …").
- **Subject shelves are shelves, not relevance soup.** They blend the
  most-read and best-rated works, keep only books actually tagged with the
  subject, prefer your library's language, and cap an author at two covers.
- **Searches stop wandering.** Short title/author searches only return books
  whose title or author actually matches, and omnibus/alternate editions
  (`Dune, Dune Messiah…`, `The Hobbit or There and Back Again`) collapse
  into the work you already know.
- Personalization now renders a compact provenance line ("5 books in your
  library · 2 saved · 1 liked") instead of a vague claim.

## v0.10.7 — 2026-12-10

### Discover, fixed where it hurt

- **One header, one button.** The desktop library had grown a second
  navigation row just for Discover. That row is gone — Discover is a normal
  header action again (text + compass on desktop, compass icon on mobile,
  and the mobile Library menu entry stays). The Discover page reuses the
  same single header with back and settings.
- **For you is impossible to miss.** It now always appears at the top,
  with a one-click opt-in when personalization is off, loading skeletons,
  honest guidance when there is nothing to go on, and a reason under the
  picks. Previously the whole section was hidden until you found Settings.
- **A saved book stays saved.** Open Library lists the same work under
  several records; a wishlisted trilogy could come back as “For you” under
  its first volume. Titles are now compared as works (edition, subtitle and
  boxed-set noise removed), so owned, wishlisted and hidden books are
  excluded properly. Picks rotate between your authors instead of letting
  one author fill the row.
- **Polished catalog UI.** Larger responsive covers, shimmer skeletons,
  retryable error banners, empty states with actions, counts, “Back to
  browsing”, subject chips that scroll on phones, and an at-a-glance hero.
- **No dark flash on open.** The pre-paint theme script was inline and
  silently blocked by the app’s own content security policy in production;
  it is now an external `theme-init.js` and runs before the first paint.

The full recommendation-engine redesign (server-side taste profile,
scoring, diversity, cold-start interests, AI as a filter only) is the next batch.

## v0.10.6 — 2026-12-10

Discover opens on a subject shelf. Desktop library navigation and the mobile Library menu lead to the catalog, and book details and preferences use the reader’s familiar sheets.

## v0.10.5 — 2026-12-10

- Browse Open Library and save a separate wishlist without changing your owned books.
- Opt into author-based recommendations using reading activity, wishlist and feedback.
- Optionally use your configured AI provider to form catalog searches; AI use is disabled by default and controlled in Discover settings.

## v0.10.4 — 2026-10-31

### The annotation editor, redesigned and de-booboo-trapped

The menu that opens on an already-highlighted passage looked like a pile of
mismatched controls and its resize grips read as error badges. Rebuilt:

- **One control family.** The style switcher is now a connected segmented
  control whose active segment is tinted with the annotation's own color;
  the color dots, the scope and note chips, and the delete/close pair share
  one height and shape, with separators between groups. Everything legible
  on light and dark themes.
- **Delete asks twice.** The trash icon used to destroy the annotation (and
  its note) on a stray tap. First tap shows an alarming "Delete?" chip;
  the second tap deletes, and it resets itself after a few seconds.
- **The grips belong to the highlight.** The range-edit handles shrank and
  took the highlight's own color instead of a harsh accent circle, so they
  read as part of the highlight rather than stray badges. Drag still works
  (and past the page edge), verified.

## v0.10.3 — 2026-10-31

### Healing the poisoned time-left figures on existing books

The v0.10.1 stall budget stopped the bleeding but could not heal books whose
pace had been measured under the old accounting — and the fallback tier made
it worse: for any book without a fresh measurement, the estimate divided
total logged time (months of "every visible minute counts") by current
progress, producing the "this book takes 34 hours" figures.

- **One-time repair on boot** — every book_pace row last measured before the
  stall-budget fix ships is re-baselined at the book's current position
  (exactly what the reader's "Re-measure from now" does, applied once
  automatically). Measurement restarts from fresh, budget-bounded reading.
  Idempotent by construction, and it only touches derived pace state —
  books, progress, reading_log and annotations are untouched.
- **The legacy seconds-over-progress estimate is retired.** Those seconds
  are real *time spent with the book* (stats keep reporting them honestly),
  but they are not a reading *pace*. An unmeasured book now shows the flat
  default until a few minutes of real reading measure it — and the measured
  figure only appears once it has enough history to be believable.

**Verification:** 569 tests, typecheck + build green. Proven on a poisoned
database: a backdated 20-hour/5% pace row and a 20-hour-logged/50%-read
book with no pace row both boot to `null` (flat default) with the repair
logged, and the reader shows "≈ 15 min book" instead of hours.

## v0.10.2 — 2026-10-31

### The reader-friction batch: the small moments that felt wrong

Found in the same user-perspective pass as v0.10.1, one level deeper.

- **Double-click selects a word.** With tap zones on, the first click of a
  double-click flipped the page (or toggled the chrome) before the selection
  could happen — double-clicking a word did everything except select one.
  Tap-zone actions now wait out the double-click window: a double-click
  selects the word and opens the selection toolbar, everywhere on the page,
  and a lone tap still turns it (a beat later, imperceptibly).
- **Duplicate uploads ask first.** Re-adding a file you already have used to
  silently create a second copy. The upload modal now checks the new book's
  content hash against the library (legacy books are hashed lazily on the
  first check) and flags the match: "Already in library as 'The Fog Atlas'"
  with the Add button disabled until you explicitly choose "Add anyway".
  Different files are unaffected.
- **Re-measure the reading pace from now.** The "≈ N min book" pill in the
  reader's bottom band is now a button: it explains where the figure comes
  from and offers "Re-measure from now", which discards the current
  measurement (including anything poisoned before v0.10.1's fix) and starts
  fresh from your position.
- **Free translation fails honestly.** MyMemory reports errors inside its
  response envelope, so a same-language pair displayed the provider's
  all-caps banner ("PLEASE SELECT TWO DISTINCT LANGUAGES") as if it were the
  translation. The proxy now reads the envelope and surfaces a human
  sentence — same-language pairs, exhausted quota, and anything else the
  provider reports.
- **The Enhanced home hides what it can't use.** Group-by shaped the classic
  grid and list only; its select (and the Group-by section in the mobile
  Filters sheet) no longer sits there doing nothing when the shelf home is
  active.

**Verification:** 569 tests (10 new: duplicate detection incl. the lazy
legacy backfill, pace reset, MyMemory envelope mapping), typecheck + build
green, and the whole batch exercised in headless Chrome on a throwaway
library: double-click on the left third with the toolbar up, the duplicate
warning + opt-in add + clean add, the poisoned-pace reset end to end, and
the Enhanced toolbar gating.

## v0.10.1 — 2026-10-31

### The reading-session repair batch: what a reader actually hits, fixed

Found by using the app the way a reader does — open a book, turn pages,
highlight, look things up, poke the settings — on a throwaway library.

- **Your font wins, finally and for real.** The stylesheet flatten from
  v0.10.0 still lost to book CSS that is both `!important` and more specific
  than one element — `.chapter p { font-family: … !important }` is the norm
  for Calibre-converted EPUBs, and styled chapter headings kept their font
  no matter what. The flatten is now re-asserted inline on each section's
  elements at load (a style-attribute `!important` outranks every author
  stylesheet), headings are in the flatten set with their proportional
  sizes, and font size still tracks the setting everywhere.
- **The bookmark ribbon is visible again.** It rendered at the viewport's
  top-right corner, entirely inside the fixed header strip (z 15 under the
  header's z 30) — invisible whenever the chrome was shown. It now hangs
  from the top of the page, below the header, on desktop and mobile, and
  returns to the page corner when the chrome is hidden.
- **No more phantom "Update available".** The service worker's first install
  claims the page and fired the same event a real update does — every fresh
  browser saw the toast on day one. The toast now only fires when a worker
  actually took over from a previous one.
- **Time-left survives an annotating session.** The measured pace counted
  every visible-active second as reading, so half an hour of highlighting
  and note-editing turned a two-minute chapter into "≈ 2h 15m left". Seconds
  without forward progress now stop buying pace credit after two minutes
  (real reading refills the budget); total reading-time stats are unchanged.
- **Float dust can't empty the Unread shelf.** Two never-opened books were
  observed carrying `progress_fraction = 2.2e-16` instead of zero, and the
  strict `=== 0` unread rule silently moved them off the shelf and out of
  the header count. The rule now treats anything below a thousandth of the
  book as unstarted, and the server clamps the dust to zero on write.
- **Midnight Ink is dark.** The "Calm dark page" preset pinned the ink theme
  but left brightness mode on Auto — handing you the theme's near-white
  light palette. Applying it now pins dark mode; the light presets are
  untouched.
- Plus the small one: About → What's new rendered a literal `\u2019` escape
  instead of an apostrophe.

**Verification:** 559 tests (6 new: the stall budget, the float-dust clamp,
the inline flatten, the preset mode), typecheck + build green, and the whole
batch re-verified in headless Chrome on a throwaway library — hostile-CSS
font switching, the ribbon's position, the first-visit toast, the dark
preset, and the About dialog included.

## v0.10.0 — 2026-10-29

### The night batch: thirteen fixes and two new views, all provider-proof

Everything below was built overnight against mock providers and throwaway
data directories — your library, your key and your quota were never touched.
Each batch landed as its own tested, pushed commit.

- **Dropdowns that follow your theme** — every native `<select>` (19 of them)
  now gets the themed surface, border, text and a custom chevron instead of
  the browser's default box; the option list is tinted per theme too.
- **AI translate reads what providers actually send** — fenced JSON, wrong
  keys, trailing commas, bare JSON strings and plain-text answers all failed
  with a 502 before; a tolerant reader ladder (same machinery the chat tools
  use) now recovers them and says what it did. Refusals are never shown as
  translations.
- **Character extraction + theatre dialogue work on every provider** — the
  old parser was all-or-nothing strict JSON with a 900-token output cap that
  truncated 12-character chapters (and the repair pass got the same cap).
  Now: tolerant per-entry parsing that salvages truncated arrays, a 2048
  cap, and one bad entry no longer fails a whole chapter.
- **Cover finder you can trust** — "Refresh cover" used to take OpenLibrary's
  first hit and overwrite instantly. Now "Change cover…" shows up to 8
  candidates with same-origin previews, the current cover beside them, and
  nothing changes until you apply your pick. The FIRST overwrite snapshots
  the original cover and "Restore original" always brings it back.
- **The AI panel keeps its space** — the "Story so far" summary card is now a
  one-line collapsible row (fresh summary opens once, folds when the next
  answer starts), prompt chips are a single scroll row, and long notice
  lists collapse into "+N more".
- **Fonts that actually change the book** — the reader only forced
  font-family on html/body, so book CSS on p/div/span silently won; the same
  element set that gets the size flatten now inherits your family. Uploaded
  fonts use absolute URLs (they never rendered inside the blob-based page
  documents) and footnote popups get the fonts too.
- **Auto-scroll no longer stalls** — foliate's scrollBy clamped against a
  stale anchor, freezing after roughly one viewport of a long chapter; a
  patched clamp against the live content range fixes scrolling and touch
  panning alike (verified continuously scrolling through a 53k-pixel
  chapter).
- **Theme engine** — the scrim behind dialogs/drawers is now themed (light
  themes had a heavy black overlay), and a pre-paint script resolves your
  theme before first paint so a light theme no longer flashes dark.
- **Enhanced library view (new, opt-in)** — Settings → Library flips the home
  page to a real library: a continue-reading hero and warm shelf rows with
  spine-lit covers, progress under each book, finished/favorite/offline
  badges and numbered series shelves. The classic grid/list is the default
  and untouched; search, selection and drill-downs always use it.
- **Grouping that reads like a shelf** — group tiles show "3 books · 1
  finished · 1 reading" with a progress bar, lone books fill their tile
  instead of one empty collage cell, collages crop to cover tops, "+N"
  badges for big groups, series-index chips in the strip, and the group
  header carries the same counts.
- **A real database migration engine** — schema changes now land in one
  declarative, additive-only list (`server/schema.ts`) with a versioned,
  always-idempotent runner: an old database opens, gains everything it is
  missing, and keeps every row — proven by tests on a hand-built
  old-shaped database.
- **Typography for every kind of text** — the Serif/Sans/Mono stacks gained
  Noto CJK fallbacks (no more ugly per-glyph fallback for Chinese/Japanese/
  Korean), paragraphs keep widows/orphans intact at page breaks, and long
  code lines wrap instead of clipping in a column.
- **Mobile pass** — the above all verified at phone size (390px): enhanced
  shelves, filters sheet with the Shelves option, dropdown touch targets and
  the cover picker grid included; no horizontal overflow anywhere.
- Plus the finish line from earlier today (one-time completion card +
  next-in-series offer), which ships in this release as well.

## v0.9.6 — 2026-10-29

### The finish line: a one-time completion moment, and the next volume offered

Finishing a book used to be a silent non-event — the reader had to remember to
open the edit dialog and flip the status by hand. Now the app notices.

- **Detection** — a new additive `completed_at` column records the first time
  the reader reaches the end. The signal is foliate's own `renderer.atEnd`
  ("no next section, and this is the last page of it"): the relocate fraction
  sits ~10% short on the last page of a 2-up layout, so a fraction-based test
  never sees the finish. A 1.5s settle delay keeps a book that *opens* at the
  end from flashing the sheet instantly; books already at 100% get their
  moment on the next open.
- **The moment** — a card with the numbers the app actually measured: total
  reading time, distinct days, highlight count (never invented — a book with
  no history honestly shows zeros). Actions: **Mark as finished** (sets the
  status; the sheet's only side effect), **Keep reading**, and **Start from
  the beginning** for a re-read. On phones it arrives as a bottom sheet.
- **Up next** — if the book is part of a series, the card offers the next
  volume by `series_index` (case-insensitive series match) with one tap to
  open it; a standalone or the last volume simply shows nothing there.
- **Finished never means gone** — the record is sticky and idempotent: a
  re-read never re-fires the moment, re-opening a completed book is exempt
  entirely, and nothing anywhere gates the book, its highlights or its notes.
  Recording the completion does not even touch the status — that choice is
  the reader's, one tap on the card.
- **Series metadata round-trip**: `completed_at` is exposed on every book
  payload; old databases gain the empty column and keep every row (covered
  by a migration test).

**Verification:** 4 new server tests (old-DB migration, once-only completion
with re-read safety, measured stats incl. highlights-vs-underlines,
series-next ordering incl. NOCASE + last-volume), 527 tests overall,
typecheck + build green. Browser-verified against a seeded throwaway library
with real uploaded EPUBs: end-of-book detection on a 2-up layout, the sheet
with live stats, Start-next swap, status flip, no-refire on re-open,
notebook access on a finished book, and the mobile bottom sheet.

## v0.9.5 — 2026-10-29

### Reading stats you can dig into, and a time-left figure measured from your own reading

Two asks: give the stats dialog day-wise detail without filling it up, and
make the "≈ N min left" figure in the reader actually correct.

**Stats expansion** (Stats dialog) — same shape, more depth:

- The chart now covers the **last 30 days** with a 7/30 toggle; tap any bar
  to see that day's reading broken down per book (top 6 + a "+N more").
- A note under the chart shows the **N-day average** and the **best day**.
- The per-book list now shows each book's **progress % with a bar** next to
  its total time, so "how far did all that time get me" is visible at a
  glance.
- The header cards gained quiet sub-lines: active days, today's weekday and
  the best streak.

**Time left, measured — not divided:**

- The old estimate divided total reading time by the current progress, so a
  book opened at 60% looked 2.5× faster to finish than it is. A new additive
  `book_pace` table records the **forward progress each heartbeat's seconds
  actually bought**: measurement starts from a baseline (the position when
  tracking first saw the book), flipping back credits the time but not the
  distance, and an implausibly fast advance — a TOC tap, search jump or
  slider drag, sized against the book's own page count — moves the anchor
  without becoming "reading speed".
- The reader's estimate now extrapolates from that measured pace over the
  unrounded fraction, so it stays smooth across layouts and font changes
  instead of moving in whole-page jumps. A book with too little history
  inherits the **library-wide measured pace**; the old seconds-over-progress
  estimate only survives for reading that predates tracking.
- Every heartbeat returns the refreshed pace, so "≈ N min left" refines
  while you read instead of only when you reopen the book. The pills and
  progress cards carry a tooltip saying where their figure comes from
  (your measured pace vs the default estimate).

**Shipped-day repairs (reader-reported UI):** the dialog body is both the
scroll container and a column flex box, so flex-shrink quietly crushed the
chart to a sliver (bars rendered as 3px lines) once the new content outgrew
the dialog — children now keep their height and the body scrolls. 30-day
labels sit every 7th bar counting back from today (5 evenly spaced labels)
instead of colliding "Oct 27" with "Oct 29", and no longer wrap inside their
thin columns. The dialog got phone sizing: compact cards, tighter 30-bar
gaps, smaller type under 430px, and wider bar tap areas on touch screens.
Verified in a browser against a seeded throwaway library at 1280px, 390px
and 360px.

**Verification:** 21 pace/stats tests including the new forward-progress
store (baseline → advance → flip-back → re-cross → jump guard), 523 tests
overall, typecheck + build green. Live pace accuracy is the reader's to
observe — an agent session never reads with your eyes (or your quota).

## v0.9.4 — 2026-10-29

### Read-aloud stays in sequence, and "play" starts on your page

Reported after v0.9.2: the voice jumped from a sentence in one paragraph to a
sentence in another and then back — "like it's drunk and not aware of the
sequence"; the header **Read aloud** button always started at the chapter's
first sentence even with the reader mid-chapter; and **read from here**
sometimes felt like a different engine.

**Root cause of the jumping.** v0.9.2 made synthesis parallel (two workers) but
handed each finished sentence straight to the audio clock. The Web Audio clock
is strictly sequential — the chunk scheduled first plays first — so when the
second worker answered first (a cached sentence, a short line, a rotation
handshake on the sibling socket), sentence N+1 was scheduled before sentence N.
Playback then read N+1, N, N+3, N+2… The old single-request pipeline could not
reorder because it had nothing to race.

- Fixed with `OrderedChunkQueue` (`client/src/lib/tts.ts`): workers still
  synthesize in parallel and out of order, but only chunks that are next in
  reading order are released to the scheduler. A sentence that permanently
  fails is marked skipped so it can never block the rest of the chapter.
- `preparing`/`ready` chunks now count toward the pipeline's backpressure
  limit, and the end-of-chapter fallback only advances when the ordered buffer
  is empty too.

**One start path for both buttons.** `useTTS` now has a single `beginAt`
used by every entry point, so the header button, the reader menu, "read from
here", paragraph mode and the TTS bar's chapter list all share the same
engine, voice, rate and breathing pauses.

- Header **Read aloud** starts at the first sentence at the top of the
  visible page (foliate's relocate range), not the chapter start. If that
  range is missing or belongs to a previous section, it falls back to the
  saved reading position — never silently to sentence 0.
- Selection **read from here** starts at the sentence containing the
  selection, re-anchored by text when the captured range points into a
  section document that was replaced between capture and play.
- Only the TTS bar's chapter list and RSVP's "from beginning" still start a
  chapter at its first sentence (an explicit chapter-start request).
- Chapter transitions carry a session guard, so a quick stop/start can no
  longer let the previous chapter's async load speak into the new session.

**Verification:** 6 new unit tests (ordered release under out-of-order
completion, failure skip, stale completions, reset; page/selection point
mapping incl. the exclusive range-end boundary and the replaced-document
guard). 510 tests / 73 files, typecheck + build green. Live read-aloud
verification is the reader's (no real-provider calls from an agent session).

## v0.9.3 — 2026-10-28

### The AI audit batch: spoilers, cost honesty, and the pauses you could not escape

A full audit of the AI section (server core read end to end, every client AI
surface reviewed). The fixes,
grouped by what they protect:

**Spoiler safety**

- A "Story so far" recap no longer includes the unread end of the chapter you
  are standing in — the recap text picker never applied your within-chapter
  position (chapter/book summaries did; the recap did not).
- The summary/recap answer cache now carries the within-chapter cut in its
  key, so a recap taken 90 % into a chapter can never be served to a reader
  at 10 % of the same chapter.

**Cost honesty**

- Chat turns — usually the biggest share — now reach the "What the AI has
  used" meter, and the Anthropic and Gemini wires report usage too (only the
  OpenAI-compatible path did).
- The answer cache actually lasts 14 days (a units bug expired it after ~20
  minutes), one expired answer no longer wipes the book's whole cache, and
  AI translation — the one feature with no cache — now caches its answers.

**Answers and the extraction job**

- A tool loop that runs out of turns now ends with a real answer instead of
  the model's last "Let me check…" interlude.
- Character extraction: **Pause stays paused** (the progress stream used to
  flip the button back within 15 seconds, making Resume unreachable),
  pressing **Stop** no longer reads as a network failure, a dropped stream
  falls back to polling instead of false-failing a job that is still running,
  and a model that keeps returning unparseable JSON stops burning a request
  on every page turn.
- The lookup popup speaks the same honest-error language as chat and
  translate: the provider's own words, and a Retry that replays the exact
  same request.

**Settings → AI**

- The template editor's hints now name the real placeholders (`{text}`,
  `{paragraph}`, `{langname}`) — the old hints taught a guaranteed 400.
- Creating a template no longer fails its own selection; the "My custom
  prompt…" preset finally has an input; "Fetch models" lists models for your
  draft **without saving it**; switching presets no longer wipes a model you
  typed.

Smaller repairs: Gemini accepts parallel tool results (grouped into one turn),
a mid-stream break recovers via the ordinary request instead of burning a
retry, the recap's cast note includes aliases, the notebook files a "Story so
far" summary under its own name, chat notices no longer bleed into other
chats, a finished chat turn can't be appended twice, and the chat stream has
a client-side ceiling so a dead connection is an error, not a spinner.

12 new tests (499 total). No schema changes; every change is additive.

## v0.9.2 — 2026-10-28

### Read-aloud that doesn't break in the middle

- **Fixed the "TTS keeps breaking" bug.** Measured against the real
  provider: Edge TTS slows a WebSocket connection that is driven
  back-to-back (~0.3s per sentence when fresh, 2–8s late in a long
  session), and the old pool kept one connection forever — so the read-ahead
  queue drained and you heard silence between sentences. Connections now
  rotate after a bounded number of sentences, their replacement is warmed
  ahead of time, and requests spread across both pool slots.
- The read-ahead pipeline runs two parallel synthesis workers, so one slow
  request can no longer drain the buffer by itself.
- A failed synthesis is retried before giving up — a network blip now costs
  a pause, not a dropped sentence.
- Re-spoken sentences (a jump back, a restart) reuse their audio instead of
  refetching it.
- Readest parity: questions, exclamations and trailing ellipses get a
  longer narrator pause.

## v0.9.1 — 2026-10-22

### What the AI costs, and not paying twice

- **The same question is not paid for twice.** A lookup of the same word in
  the same paragraph, or a summary of the same part of the book, is served
  from a cache. The cache key carries the model, the prompt, the language,
  the question, **the spoiler gate** and the book's content hash — so a cached
  full-book answer can never be served to a spoiler-free reader, and a
  re-indexed book never serves a stale answer. Failures are never cached.
- **Settings → AI now says what the AI has used**: the request count, the
  tokens, and the cost when the provider knows it. A provider that reports
  neither reads as "not reported" — never as zero.

## v0.9.0 — 2026-10-22

### Story so far, and characters you can ask about

- **"Story so far"** — a recap of the part you have read, in one click. The
  assistant takes the two ends that matter (the setup the story needs, and the
  place you are standing) plus the cast it knows so far, and the answer says
  what it covered. It never reaches past your position unless you allowed
  spoilers.
- **"Who is X?" now works without a 40-request cast walk.** The chat can
  identify one character from the passages you have reached (one request) and
  add them to the cast, so the panel and the character card fill in for free.
  A description you wrote yourself is never overwritten.

## v0.8.1 — 2026-10-22

### The AI stops lying and stops breaking

- **"Summarize book" no longer leaks the ending.** The summary walked every
  section of the book and the route never saw the spoiler switch. The server
  now owns the text: it picks the sections the reader may see from its own
  index, cuts the current chapter where the reader stopped, and refuses a
  blob it did not read in spoiler-free mode. The answer says which sections
  it covered.
- **The summary fits the model.** It sent up to 60 000 characters with a
  fixed 4096-token cap — a guaranteed HTTP 400 on an 8k local model. The
  input is now budgeted against the model's own window (counting Chinese as
  ~1 token a character, not 4).
- **The chat no longer outgrows the model.** Every chapter read is up to
  24 000 characters and the whole conversation was re-sent on every turn, so a
  three-chapter conversation 400'd on a 32k model — after the reader had
  already paid for the reads. The conversation is now trimmed before every
  call: old exchanges go first, then old passages are shortened (never a
  tool message, whose parent would break the wire format), and the reader is
  told when something was left out.
- **`read_chapter` can read ahead.** The spoiler flag was passed where the
  "spoiler-free" flag was expected, so a reader who *allowed* spoilers was
  told the chapter had no indexed text.
- **The lookup no longer dies over one missing field.** A model that returned
  five of the seven fields produced a 502 and an error over a 90 %-correct
  answer; a model that answered in prose never got a second chance. Both are
  fixed: what is missing comes back empty with a notice, and prose gets one
  repair pass.

### New things to know

- **The lookup reads the book.** It gets the book's own passages about the
  word (gated to the reader's position) and answers with where the word
  appears.
- **The cast panel says what an extraction will cost** — one chapter is one
  provider request, so a 40-chapter book is 40 requests. The estimate is
  shown before the walk starts, with the time derived from the latency the
  server has actually measured, and the reader can cancel.
- **The app learns how fast a provider wants to be called.** The rate limit
  is counted per host, and a 429 doubles the gap between calls until three
  brisk answers prove the provider recovered.

## v0.8.0 — 2026-10-22

### AI that works with every provider

- **The thinking budget is no longer sent to models that cannot take it.** The
  app used to attach a `reasoning` block to *every* structured request
  (character extraction, mood, dialogue). Gateways and aggregators that do
  not accept that shape answer HTTP 400 `invalid_request_error` — before the
  request is even routed — and the feature was dead. Now the budget is sent
  only to models known to think out loud, never to a provider with its own
  dialect (OpenAI, Anthropic, Gemini), and never to an unknown model unless
  the reader asks for it in Settings → AI → Thinking budget.
- **A provider that refuses a parameter is believed.** If a request comes back
  400, the app reads which parameter the provider objected to, drops it, tries
  again, and remembers the refusal for the session — so the next call does not
  pay for the same mistake. What was refused is listed under Settings → AI →
  AI calls.
- Reasoning models no longer get a temperature, and OpenAI's newest models
  get `max_completion_tokens` — the parameter names each family requires.
- Book search now falls back to a plain substring scan when the full-text
  index cannot see the query (Chinese text, a name spelled another way), so
  "nothing found" is no longer the answer for a passage that is there.

### The assistant reaches the whole book — and says so

- The chat panel now shows **what the assistant can read**: a "Spoiler-free" /
  "Full book" control in the chat header, in the chat list, and in the cast
  panel. The old eye icon was unlabelled and only appeared once a chat was
  open; the two panels also disagreed with each other about the setting.
- The assistant is told the truth about its own reach: the whole book is
  indexed and it *can* read every chapter — the reader's spoiler setting is
  what currently stops it. It no longer answers "I cannot see the rest of the
  book", and it points at the control instead.
- A new starter question, "Can you read the whole book?", asks exactly that.
- **A provider that refuses tool definitions no longer costs the reader the
  book tools.** The chat used to fall back to answering without tools at all;
  it now asks for the same tools as JSON and keeps searching, reading and
  citing. The reader is told when that happens.
- New `list_chapters` tool: the assistant can see the book's structure, so
  "what is in chapter 12" is answerable.
- After an answer, the panel shows what the assistant actually did — the
  passages it searched and the chapters it read.

## v0.7.9 — 2026-10-18

### Reading surfaces rebuilt

- Replaced opaque, colored texture tiles with transparent neutral grain and
  paper fibers. The old tiles were being multiplied into dark theme colors,
  producing solid rectangular page blocks instead of visible texture.
- Added Cotton, Linen, and Newsprint materials and renamed the picker around
  actual paper types. Old saved material choices migrate to the nearest new
  surface.
- Reworked the preview as an open two-page sample, and changed page depth to a
  soft page edge and shadow. Removed the dark vignette treatment.

## v0.7.8 — 2026-10-18

### Theme studio redesign

- Rebuilt Themes & Textures around a live reading-surface preview, ready-made
  styles, color palettes, and visible material cards.
- Texture controls now restyle the reader when scale or edge shading changes,
  and the page material wins over EPUB background declarations that previously
  hid it.
- Kept old theme settings compatible through additive defaults.

## v0.7.7 — 2026-10-18

### Visible themes and page materials

- Fixed the Foliate page layer keeping the book's original background after a
  reader theme changed, which made theme colors and textures appear broken.
- Added Ocean, Lavender, Moss, Ink, and Rosewood palettes plus new ready-made
  reading styles built from them.
- Added texture scale and edge-shading controls; texture is refreshed into the
  actual page background after every reader restyle.

## v0.7.6 — 2026-10-18

### Texture rendering repair

- Fixed EPUB page textures being hidden behind Foliate's page background.
  Textures now render as a blended body background with predictable strength
  in light and dark themes.

## v0.7.5 — 2026-10-18

### One-click reading styles

- Added eight predefined appearance combinations for readers who want a
  finished look immediately: Classic Paper, Old Library, Clean Focus,
  Midnight Ink, Forest Notebook, Sunset Pages, Solarized Desk, and Rose Novel.
- Presets change only theme/material appearance; font, layout, accessibility,
  and per-book reading choices remain untouched and can still be customized.

## v0.7.4 — 2026-10-18

### Character tracker spoiler safety

- Automatic extraction now follows forward reading only; going back through a
  book does not start another extraction request.
- Previously extracted characters and appearances are retained when an older
  book's AI index is rebuilt; extraction rewinds its cursor and merges new
  findings instead of deleting the saved cast.
- Spoiler-free mode shows only characters known through the current section,
  while the spoiler toggle reveals the complete retained cast.

## v0.7.3 — 2026-10-18

### Reader sidebar preferences

- Added independent Settings → AI toggles for the Characters and AI assistant
  sidebar sections; both remain visible by default and can be hidden without
  deleting any cast or chat data.
- Automatic character extraction remains off by default, while manual cast
  extraction stays available from the Characters section.

## v0.7.2 — 2026-10-18

### AI reliability and background character extraction

- Character extraction now survives transient rate limits, provider/network
  failures, timeouts and malformed responses with durable, restart-safe
  backoff instead of ending the job on the first temporary failure. Hard quota,
  authentication and model-configuration failures still stop honestly.
- Auto character extraction is opt-in for fresh installs; the existing setting
  is preserved for readers who already enabled it. Extraction continues on the
  server while the reader is open, with visible retry/pacing status.
- AI context now includes the live visible text and the fraction within the
  current Foliate section. Retrieval uses that position instead of always
  starting at character zero or falling back to the end of a chapter.
- Structured extraction and Gemini output budgets adapt to detected or
  user-overridden model context/output limits, including small local models.
- Stale AI indexes are rejected by every AI feature and rebuild through the
  existing additive migration path, so older imported books do not silently
  use incompatible chunks.

### Reading progress and statistics

- Foliate's live location total is preferred over stale imported page metadata;
  non-finite section/page fractions are clamped or safely ignored.
- Reader state is reset on book switches, including legacy invalid progress;
  old progress, AI jobs and settings remain loadable through additive defaults.
- Reading statistics accept the reader's local calendar day and timezone for
  correct midnight boundaries and streaks, while old server-day rows remain
  readable.

## v0.7.1 — 2026-10-16

Reported from a Paper Towns chat: the model's tool calls appeared **in the chat
as raw JSON** and nothing was looked up — `{"tool":"search_book","args":"query":…
{"tool":"get_character","args":{"name":"Jase"}} …`

### Emulated tool calling, rewritten (`server/aiEmulatedTools.ts`)

Every model without native function calling shares one JSON contract, and the
parser behind it had three faults that combined into the report:

- **It read at most ONE call per turn** — a six-call reply executed one at most.
- **One malformed object hid every valid call around it.** The reported message's
  first object (`"args":"query":"…"`, a broken envelope) failed to parse, the
  scan gave up on the rest of the message, and the whole block was treated as
  the answer.
- **Protocol JSON could reach the reader.** Nothing removed tool syntax from the
  final text, so the fallback for a failed parse was to print the JSON.

Now: every call in a message is read (one JSON object per line, fenced blocks,
OpenAI `function.arguments` envelopes, Anthropic `input`, flat keys, bare tool
names), near-miss JSON is repaired rather than discarded (that exact
`"args":"query":"…"` shape is recovered, including unbalanced braces), repeats
are de-duplicated, a runaway turn is capped at 8 calls, and **tool syntax never
survives into the answer** — if it cannot be read, the loop asks the model for a
plain answer once and says so in the status line instead of dumping braces.

The contract itself now tells models they may call several tools in one turn
(one JSON object per line) and never to repeat the JSON in the answer.

### Models that support tools are no longer forced to hand-write JSON

`getModelCaps` defaulted every unknown model to *emulated* tools, so a hosted
model with real function calling was told to write JSON by hand — which is how
the reported model ended up doing exactly that. Unknown hosted models now try
native function calling first and fall back to the emulated contract on a
400/404/422 (the downgrade path already existed). Local endpoints
(Ollama/LM Studio/localhost) stay emulated, and a per-model override still wins.

Verified end-to-end against a mock provider returning the reported message
verbatim: six calls parsed, six executed ("Searching the book for …", "Looking
up Jase/Becca/Lacey/Margo/Quentin"), all six results fed back as text, and a
readable answer with no JSON in it. 17 new tests (384 total).

## v0.7.0 — 2026-10-16

The AI overhaul (transparency, live streams, honest failures) plus the
progress-tracker repairs. Everything here was verified against a running
instance, and every fix that came out of a report is noted with its cause.

### AI you can see working

- **The answer types itself out.** The chat streams the model's text as it is
  written (tool calls are reassembled from the same stream, so streaming costs
  the model nothing). Anthropic and Gemini still answer in one piece.
- **A long wait says so.** After ten quiet seconds the status line becomes
  "Still waiting on the provider… 12s" instead of three dots.
- **Failures explain themselves.** Every AI error now carries a machine-readable
  kind (quota / rate limit / auth / config / provider / timeout /
  invalid-response), the provider's own words, and whether retrying helps —
  with a live "Retry in 12s" when the provider named a window.
- **Settings → AI has a status header** (configured, cooling down, last
  failure) and an **AI calls** log: what the server actually did, which model,
  how long, and how it failed. In memory only, so it clears on restart.
- **Character extraction is live**: a percentage bar, the chapter being read,
  characters appearing as they are found, Pause/Resume/Stop, and pacing for
  free or rate-limited providers. Progress survives a dropped connection
  (stream first, polling as the fallback).
- **Slow and reasoning models are tolerated, not blamed**: thinking is bounded
  where it buys nothing (extraction, dialogue, mood), a provider that times out
  gets more room for the rest of the session, and a timeout is retried once —
  a rotating free router often serves a faster model the second time.
- **Honest degraded answers**: when the app takes a different path (retried,
  answered without the book tools, fell back to another endpoint, produced no
  answer) you are told under the reply instead of being left to guess.

### Reading progress

- The **last chapter** keeps its page and "time left" figures (they used to
  disappear exactly where readers look for them).
- "**≈ N min left**" is measured from your own reading history, not a flat
  page-a-minute guess.
- "**Done**" only appears when a book is genuinely finished — a coarse page grid
  used to report "Done book" with 3% still to read.

### Fixes found while working

- The annotation popup no longer gets clipped at the right page edge (it was
  sized against the space beside the anchor instead of its own content).
- Favouriting a book no longer silently erased its reading status and series
  position.
- The library header count and the Unread shelf now agree.
- Settings is reachable from the library on desktop (gear button and Ctrl+K) —
  it previously had no entry point outside a book.
- A deadline abort is reported as a timeout instead of "the provider returned
  an error" (this also fixed a test that had been flaky for weeks).

### Also in this build (landed between v0.6.0 and here)

Offline reading + PWA (cached books, queued offline changes), mobile-first
redesign (bottom tab bar, sheets, share-target import, Media Session controls),
theatre mode (multi-voice TTS), media viewers (image zoom/pan, tables), TXT and
MOBI import, reading stats and streaks, OPDS/WebDAV import, backup + restore,
collections/tags, proofread rules, character tracker, mood-matched music and
ambience, and the custom theme editor.

## Earlier versions

`v0.6.0`, `v0.5.0` and `v0.4.0` were tagged on 2026-08-09 during the reader
core, AI assistant and theme work; `stable-2026-08-11` and `stable-2026-08-12`
are user-confirmed good reference points (the gapless TTS pipeline and the
multi-device progress sync respectively).

