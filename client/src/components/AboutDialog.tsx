import { useEffect, useState } from 'react'
import { X, ExternalLink, RefreshCw, CheckCircle2, AlertCircle, Sparkles } from 'lucide-react'

interface Props {
  open: boolean
  onClose: () => void
}

type CheckState = { status: 'idle' } | { status: 'checking' } | { status: 'up-to-date'; detail: string } | { status: 'available'; detail: string; url?: string } | { status: 'error'; detail: string }

const REPO_SLUG = String((import.meta.env.VITE_REPO_SLUG as string | undefined) ?? '').trim()

const WHATS_NEW = [
  {
    date: '2026-12-10',
    heading: 'One search box, and picks that know your shelf (v0.10.8)',
    items: [
      'Discover now has a single search bar at the top: type a title, or tap the sparkles button to ask AI in the same box.',
      'Ask AI turns your description into several catalogue searches, merges and ranks the results, and removes books you already own or saved.',
      '“For you” is built from your authors, subjects, series, favorites, reading and feedback, with a reason under every pick and a cap on one author filling the row.',
      'Subject shelves mix popular and highly rated books, stay in your library’s language, and stop showing three books by the same author.',
      'Short searches now return actual matches, and duplicate editions/omnibuses are folded into one work.',
    ],
  },
  {
    date: '2026-12-10',
    heading: 'Discover, fixed where it hurt (v0.10.7)',
    items: [
      'Discover is one header button again — the extra navigation row on the library is gone, and the Discover page reuses the normal header.',
      'For you always shows up now, with one-click personalization, loading skeletons and a reason for every pick.',
      'A saved book can no longer return as a recommendation under a different edition, and picks rotate between authors instead of filling the row with one.',
      'Bigger covers, proper empty/error states and a mobile-friendly catalog.',
      'No dark flash when the app opens: the pre-paint theme script finally runs in production.',
    ],
  },
  {
    date: '2026-12-10',
    heading: 'Browse the Discover shelves (v0.10.6)',
    items: ['Explore books by subject, save them from their covers, and open details in a reading sheet. Discover lives below the desktop library header and in the mobile Library menu.'],
  },
  {
    date: '2026-12-10',
    heading: 'Discover books (v0.10.5)',
    items: [
      'Explore Open Library and keep a wishlist separate from your owned books.',
      'Opt into recommendations based on authors from your reading, wishlist and feedback.',
      'Use your existing AI configuration for optional catalog searches and suggestions.',
    ],
  },
  {
    date: '2026-10-31',
    heading: 'The annotation editor, redesigned (v0.10.4)',
    items: [
      'The highlight editor is one control family now: a segmented style switcher tinted with the annotation\'s own color, aligned chips and dots, grouped with separators — legible on light and dark themes.',
      'Delete asks twice: a stray tap on the trash can no longer destroy a highlight and its note.',
      'The range-edit grips shrink down and take the highlight\'s own color instead of looking like error badges.',
    ],
  },
  {
    date: '2026-10-31',
    heading: 'Healing the time-left figures (v0.10.3)',
    items: [
      'Existing books no longer show absurd time-left numbers: on first boot, every pace measurement taken before the stall-budget fix is re-baselined at the book\'s current position, and measurement restarts from fresh reading.',
      'The old "total time ÷ current progress" estimate is retired — those logged seconds include menus and notes, so they are not a reading pace. Unmeasured books show the flat default until a few minutes of real reading measure them (stats totals are untouched).',
    ],
  },
  {
    date: '2026-10-31',
    heading: 'The reader-friction batch (v0.10.2)',
    items: [
      'Double-click now selects a word — everywhere on the page — instead of turning it: tap-zone actions wait out the double-click window.',
      'Duplicate uploads ask first: re-adding a file you already have is flagged ("Already in library") and skipped unless you choose Add anyway.',
      'The time-left pill in the reader is a button now — it explains the figure and offers "Re-measure from now" when the measured pace sounds wrong.',
      'Free translation fails honestly: same-language pairs and exhausted quota surface as readable errors instead of the provider\'s all-caps banner passing as a translation.',
      'The Enhanced shelf home hides the Group-by controls it can\'t use.',
    ],
  },
  {
    date: '2026-10-31',
    heading: 'The reading-session repair batch (v0.10.1)',
    items: [
      'Your font now beats any book stylesheet — Calibre-style .chapter p !important rules and styled chapter headings no longer silently keep the book\'s font when you change yours.',
      'The bookmark ribbon is back where it belongs: hanging from the top of the page, visible while the reader chrome is shown.',
      '"Update available" no longer appears the very first time you open the app — a first install is not an update.',
      'Time-left stays human: minutes spent highlighting, note-editing or in menus stop counting toward the measured pace after two minutes, so an annotating session can\'t claim a two-hour chapter.',
      'Never-opened books stay on the Unread shelf even when a stray progress write leaves float dust (2.2e-16) instead of zero.',
      'Midnight Ink is actually dark now — the preset pins dark mode instead of handing you a near-white page in Auto.',
    ],
  },
  {
    date: '2026-10-29',
    heading: 'A faster, more honest reader — and an enhanced library (v0.10.0)',
    items: [
      'Enhanced library view (Settings → Library): a continue-reading hero and warm shelf rows with progress, badges and numbered series shelves — the classic grid stays the default.',
      'AI translate, character extraction and theatre dialogue now read every provider\'s answer shape (fences, near-miss JSON, truncated output) instead of failing — and every recovery is announced.',
      'Cover finder rebuilt: preview candidates, apply your pick, restore the original — no more instant overwrites by a wrong match.',
      'Fonts and auto-scroll fixed where they were broken: your font now wins over book stylesheets (and CJK text renders properly), uploaded fonts work in the book, and auto-scroll no longer stalls mid-chapter. Every dropdown follows your theme.',
    ],
  },
  {
    date: '2026-10-29',
    heading: 'A finish line: the app notices when you complete a book (v0.9.6)',
    items: [
      'Reach the last page and a one-time card appears with your measured reading time, days and highlight count — plus "Mark as finished" (one tap, the only side effect).',
      'Reading a series? The card offers the next volume by series order with a "Start it" button that opens it directly.',
      'Finished never means gone: the moment never fires twice, re-reading a finished book never triggers anything, and your highlights and notes stay exactly where they were.',
    ],
  },
  {
    date: '2026-10-29',
    heading: 'Deeper reading stats, and a time-left figure measured from your own reading (v0.9.5)',
    items: [
      'The stats chart now covers 30 days with a 7/30 toggle — tap any bar to see that day\'s reading broken down per book, plus your average and best day.',
      'The per-book stats list shows each book\'s progress % with a bar next to the time you spent on it.',
      '"≈ N min left" is now measured from the progress your reading time actually bought — correct even for a book you opened halfway through, and it refines while you read. TOC taps and jumps no longer skew it.',
    ],
  },
  {
    date: '2026-10-29',
    heading: 'Read-aloud keeps its place: sentences in order, play starts on your page (v0.9.4)',
    items: [
      'The voice no longer jumps to another paragraph and back — read-ahead still synthesizes two sentences at once, but they now always play in reading order.',
      'The header Read aloud button starts at the top of the page you are on instead of the beginning of the chapter. The TTS bar\'s chapter list still starts a chapter from its first sentence.',
      '"Read from here" and the header button now run the exact same playback path — same voice, speed and pauses.',
    ],
  },
  {
    date: '2026-10-28',
    heading: 'The AI audit batch: spoiler-proof recaps, honest costs, working controls (v0.9.3)',
    items: [
      'A "Story so far" recap can no longer mention the unread end of your current chapter — and the answer cache can never serve a bigger cut of a chapter than your position allows.',
      'The "What the AI has used" meter now includes chat, and Anthropic/Gemini providers report their usage too. Lookup and translation answers are cached for 14 days (not 20 minutes) and re-translating a passage is free.',
      'Character extraction: Pause stays paused, Stop no longer reads as an error, and a dropped connection no longer pretends the job failed.',
      'The lookup popup now shows the provider\'s own error words and a Retry button; prompt-template hints teach the correct placeholders; "Fetch models" no longer silently saves a half-typed config.',
    ],
  },
  {
    date: '2026-10-28',
    heading: 'Read-aloud that doesn\'t break in the middle (v0.9.2)',
    items: [
      'Fixed the breaks between sentences: the speech service slows down a connection that is used nonstop, and read-aloud now rotates connections before that can happen.',
      'A network hiccup now retries instead of dropping a sentence, and the read-ahead buffer refills with two parallel workers.',
      'Questions, exclamations and trailing ellipses get a longer narrator pause, like Readest.',
    ],
  },
  {
    date: '2026-10-22',
    heading: 'What the AI costs, and not paying twice (v0.9.1)',
    items: [
      'Looking up the same word again, or asking for the same summary again, is now free — the answer is remembered.',
      'Settings → AI shows what the AI has used: requests, tokens, and the cost when your provider knows it.',
      'A provider that does not report usage says so — the app never shows a made-up zero.',
    ],
  },
  {
    date: '2026-10-22',
    heading: 'Story so far, and characters you can ask about (v0.9.0)',
    items: [
      'A new "Story so far" recap: what has happened, who is involved, and what is still open — from the part you have read.',
      'Ask the chat "who is X?" and it identifies them from the passages you have reached, in one request, and adds them to the cast.',
      'The recap and the character lookup never reach past your position unless you allowed spoilers.',
    ],
  },
  {
    date: '2026-10-22',
    heading: 'The AI stops lying and stops breaking (v0.8.1)',
    items: [
      '"Summarize book" no longer leaks the ending: the server picks the sections you may see and says which ones it covered.',
      'The summary fits your model now, instead of sending 60 000 characters to an 8k model and failing.',
      'A long chat no longer outgrows the model: old passages are shortened, never dropped silently, and you are told.',
      'The dictionary popup now reads the book too — it finds the word\'s own passages and says where they are.',
      'The cast panel tells you what an extraction will cost before it starts.',
    ],
  },
  {
    date: '2026-10-22',
    heading: 'AI that works with every provider (v0.8.0)',
    items: [
      'The app no longer sends a thinking budget to models that cannot take it — that request was what made some providers answer every extraction with a 400.',
      'If a provider refuses a request parameter, the app believes it, drops that parameter, tries again, and remembers it for the session.',
      'Settings → AI gained a "Thinking budget" override and a list of what your provider refused.',
      'Book search now finds passages the full-text index cannot see, such as Chinese text or a name spelled another way.',
    ],
  },
  {
    date: '2026-10-22',
    heading: 'The assistant reaches the whole book (v0.8.0)',
    items: [
      'The chat and cast panels now show a "Spoiler-free / Full book" control, so you can see how much of the book the assistant may read.',
      'The assistant is told the truth about its reach: the whole book is indexed, and the spoiler setting — not a limit — is what stops it.',
      'A provider that refuses tool definitions no longer costs you the book tools: the assistant keeps searching, reading and citing, as JSON.',
      'New "list chapters" tool, and the panel now shows what the assistant searched and read after each answer.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Reading surfaces rebuilt (v0.7.9)',
    items: [
      'Replaced opaque texture tiles with transparent paper grain and fibers, so materials no longer create dark page blocks.',
      'Added Cotton, Linen, and Newsprint; the preview now shows a two-page spread with subtle paper edges and shadow.',
      'Old saved material choices migrate to the closest new paper surface.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Theme studio redesign (v0.7.8)',
    items: [
      'Themes gained a reading-surface preview, ready-made styles, color palettes, and page-material cards.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Visible themes and page materials (v0.7.7)',
    items: [
      'Added Ocean, Lavender, Moss, Ink, and Rosewood palettes plus new ready-made reading styles.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Texture blending repair (v0.7.6)',
    items: [
      'Fixed paper textures being hidden behind the EPUB page background; texture strength now works reliably in light and dark themes.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'One-click reading styles (v0.7.5)',
    items: [
      'Choose a finished look instantly from eight presets, including Classic Paper, Old Library, Clean Focus, Midnight Ink, and Forest Notebook.',
      'Presets change only colors and page materials; your font, layout, and accessibility settings stay as you chose them.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Character tracker keeps your cast (v0.7.4)',
    items: [
      'Going back through a book no longer starts another automatic character-extraction request.',
      'Previously extracted characters and appearances are retained when an older book index is rebuilt.',
      'Spoiler-free mode shows characters through your current section; the spoiler toggle reveals the complete retained cast.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'Reader sidebar controls (v0.7.3)',
    items: [
      'Settings → AI now lets you show or hide the Characters and AI assistant sections independently; both are on by default.',
      'Automatic character extraction remains off by default, while manual extraction is still available when the Characters section is visible.',
    ],
  },
  {
    date: '2026-10-18',
    heading: 'AI keeps working across providers (v0.7.2)',
    items: [
      'Character extraction now waits and retries transient rate limits, network failures, timeouts and malformed responses in the background; hard quota and configuration failures remain clearly reported.',
      'Fresh installs keep automatic character extraction off until you enable it in Settings → AI. Existing choices are preserved.',
      'AI chat now receives the text visible at your reading position and retrieves around the live section position, including for older imported books after index rebuild.',
      'Progress figures use Foliate’s live page total and reject malformed fractions; reading stats use your local day at midnight.',
    ],
  },
  {
    date: '2026-10-16',
    heading: 'Book tools actually run in chat (v0.7.1)',
    items: [
      'A model could ask for six tools and get none: only the first call in a reply was read, and one malformed call hid the rest — the JSON then showed up in the chat as the answer.',
      'Every call in a reply now runs, near-miss JSON is repaired, and tool syntax is never printed at you — if it cannot be read, the app asks the model to answer in plain text.',
      'Models on hosted providers now use real function calling instead of being told to hand-write JSON (they fall back automatically if the provider refuses tools).',
    ],
  },
  {
    date: '2026-10-16',
    heading: 'AI you can see working — and live reading progress',
    items: [
      'The chat answer now types itself out as the model writes it, and a long wait says "Still waiting on the provider… 12s" instead of three dots.',
      'Every AI failure says what happened, whose fault it is and whether retrying helps: quota vs rate limit vs rejected key vs timeout vs a model that thinks past its budget — with the provider\u2019s own words.',
      'Settings → AI opens with a status header (configured? cooling down? last failure?) and an "AI calls" log of what the server actually did, with latency.',
      'Character extraction is live: a percentage, the chapter being read, characters appearing one by one, a Pause/Stop control, and pacing so free or rate-limited models are not hammered.',
      'Slow models get more time (learned after a timeout), thinking is bounded where it buys nothing, and a timeout is retried once.',
      'Progress tracker: the last chapter keeps its page/ETA figures, the "time left" estimate comes from your real reading speed, and "Done" no longer appears with pages still left.',
      'The annotation popup no longer gets clipped at the right page edge.',
      'Settings is now reachable from the library (gear button + Ctrl+K) — on desktop it used to be unreachable outside a book.',
    ],
  },
  {
    date: '2026-10-15',
    heading: 'Highlight, selection & AI fixes',
    items: [
      'Selection toolbar no longer covers the highlighted text — it sits just below (or above) it.',
      'Adjust (range edit) is now a labelled button; colour swatches reflect the annotation.',
      'Mobile long-press selection no longer drags or flips the page while selecting.',
      'AI provider is auto-detected from the base URL (DeepSeek, Anthropic, Gemini, OpenRouter, Groq, …) — correct endpoint + wire format without hand-picking.',
      'Character extraction reads only the chapter you are on (one request instead of ~26) and samples the whole chapter instead of cutting off at page 12.',
      'An "About / What\u2019s new" dialog with this build\u2019s commit and version.',
    ],
  },
  {
    date: '2026-10-14',
    heading: 'TTS restored',
    items: [
      'Edge TTS reconnected (Sec-MS-GEC v2 auth) — verified live, word-by-word highlight and auto page-turn.',
    ],
  },
]

export function AboutDialog({ open, onClose }: Props) {
  const [check, setCheck] = useState<CheckState>({ status: 'idle' })

  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [open, onClose])

  const checkForUpdates = async () => {
    setCheck({ status: 'checking' })
    if (!REPO_SLUG) {
      setCheck({ status: 'error', detail: 'No repository is configured for update checks (set VITE_REPO_SLUG at build time).' })
      return
    }
    try {
      // Try GitHub's latest release first.
      const releaseRes = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (releaseRes.ok) {
        const data = await releaseRes.json()
        const tag = (data.tag_name || '').replace(/^v/, '')
        if (tag && tag !== __APP_VERSION__) {
          setCheck({ status: 'available', detail: `v${tag} is available (you have v${__APP_VERSION__}).`, url: data.html_url })
          return
        }
        if (tag === __APP_VERSION__) {
          // fall through to the commit check — a release tag matching our
          // version does not necessarily mean this exact build
        }
      }
      // Fall back to "latest commit on master".
      const commitRes = await fetch(`https://api.github.com/repos/${REPO_SLUG}/commits?per_page=1`, {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (commitRes.ok) {
        const arr = await commitRes.json()
        const remoteSha = (arr?.[0]?.sha || '').slice(0, 7)
        if (remoteSha && remoteSha !== __BUILD_COMMIT__) {
          setCheck({ status: 'available', detail: 'A newer commit is available on master.', url: `https://github.com/${REPO_SLUG}/commits/master` })
          return
        }
        setCheck({ status: 'up-to-date', detail: 'You\u2019re on the latest code.' })
        return
      }
      setCheck({ status: 'error', detail: 'GitHub could not be reached right now.' })
    } catch {
      setCheck({ status: 'error', detail: 'Update check failed (offline or rate-limited).' })
    }
  }

  if (!open) return null
  return (
    <div className="about-backdrop" role="dialog" aria-modal="true" aria-label="About zreader">
      <div className="about-dialog">
        <button className="about-close" onClick={onClose} aria-label="Close">
          <X size={18} strokeWidth={2} />
        </button>
        <div className="about-hero">
          <span className="about-mark">zr</span>
          <h2 className="about-product">zreader</h2>
          <span className="about-version">
            v{__APP_VERSION__}<span className="about-build"> · build {__BUILD_COMMIT__}</span>
          </span>
        </div>
        <div className="about-buildmeta">
          <span>Build: {__BUILD_COMMIT__}</span>
          <span className="about-dot">·</span>
          <span>{new Date(__BUILD_TIME__).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</span>
        </div>

        <div className="about-check-row">
          <button
            className="btn ghost small"
            onClick={checkForUpdates}
            disabled={check.status === 'checking'}
          >
            <RefreshCw size={13} className={check.status === 'checking' ? 'spin' : ''} /> Check for updates
          </button>
          {check.status === 'up-to-date' && (
            <span className="about-check-result ok"><CheckCircle2 size={13} /> {check.detail}</span>
          )}
          {check.status === 'available' && (
            <span className="about-check-result avail"><AlertCircle size={13} /> {check.detail}</span>
          )}
          {check.status === 'error' && (
            <span className="about-check-result err"><AlertCircle size={13} /> {check.detail}</span>
          )}
          {check.status === 'available' && check.url && (
            <a className="about-link" href={check.url} target="_blank" rel="noopener noreferrer">
              Open release <ExternalLink size={11} />
            </a>
          )}
        </div>

        <div className="about-section">
          <h3 className="about-h3"><Sparkles size={13} /> What’s new</h3>
          {WHATS_NEW.map(group => (
            <div key={group.date} className="about-group">
              <div className="about-group-head">{group.heading} <span className="about-group-date">· {group.date}</span></div>
              <ul className="about-items">
                {group.items.map((it, i) => <li key={i}>{it}</li>)}
              </ul>
            </div>
          ))}
        </div>

        <div className="about-foot">
          <span>Self-hosted, open source. The version above is baked into this build.</span>
          {REPO_SLUG && (
            <a className="about-link" href={`https://github.com/${REPO_SLUG}`} target="_blank" rel="noopener noreferrer">
              github.com/{REPO_SLUG} <ExternalLink size={11} />
            </a>
          )}
        </div>
      </div>
    </div>
  )
}
