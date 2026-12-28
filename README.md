# zreader

A personal, self-hosted web ebook reader — a browser-based equivalent of
[Readest](https://github.com/readest/readest). Open a browser tab anywhere
(desktop, phone, tablet), add your EPUBs and TXT novels, and read with
annotations, themes, TTS read-aloud, AI lookup, ambient music and more.
Books, highlights, notes, AI keys and settings all live in your own data
directory — no accounts, no cloud, no per-device lock-in.

Built on [foliate-js](https://github.com/johnfactotum/foliate-js) (the same
reading engine as Readest). AGPL-3.0 licensed.

## Features

- **Reading**: paginated & scrolled modes, 11 themes × light/dark, custom
  fonts + per-book appearance (size, layout, spacing, margins, columns),
  TOC, in-book search, progress slider, page-number jump, tap zones,
  keyboard shortcuts, focus mode, sleep timer, screen wake lock, animated
  page turns (slide / page curl / flip / fade — read-aloud turns included)
- **Notebook**: highlights (6 colors), underlines, notes, bookmarks with
  the Readest ribbon, footnotes popup, chapter-grouped sidebar, exports
  (Readwise JSON / CSV / Markdown), quote cards (PNG)
- **Library**: EPUB metadata + edit, search/sort/filter (recently-read
  first by default), shelves
  (Reading/Paused/Completed/Unread/Favorites/Recent), grouping by
  series/author, collections + tags, grid/list, custom covers, storage
  stats, drag-and-drop upload, continue-last-book on launch
- **Reading aids**: Edge TTS read-aloud (word-level highlight, voices,
  auto page-turn), dictionary (Wiktionary), AI contextual lookup +
  translation (OpenAI/Claude/Gemini/OpenRouter/… keys stay server-side),
  RSVP speed-reading, paragraph presentation mode, proofread find-and-replace
- **Atmosphere**: chapter + scene mood detection → mood-matched background
  music (vocal-filtered CC tracks) and in-page particle ambience + optional
  mood theme tint (all opt-in)
- **Import**: EPUB, TXT novels (encoding sniffing, chapter detection),
  OPDS catalogs, WebDAV folders, multi-book imports
- **Other**: backup/restore (one-click zip), reading stats & streaks
  (idle-aware tracking), PWA (installable, offline reading), command
  palette (Ctrl+K), deep links

## Quickstart (Docker — recommended)

```bash
git clone https://github.com/<you>/zreader.git
cd zreader
docker compose up -d --build
```

Open http://localhost:4000 — that's it. The first start creates an empty
data directory automatically; upload books from the UI.

Data is kept in a Docker volume (`zreader-data`) — survive container
upgrades, and back it up with the in-app **Backup** button or by copying
the volume.

## Manual run

Requires **Node.js ≥ 24** (built-in `node:sqlite` + TS type-stripping, no
server build step) and pnpm.

```bash
pnpm install
pnpm build        # client bundle
pnpm start        # serves the app on :4000
```

Dev mode (Vite on :5173, API on :4000):

```bash
pnpm dev
```

## Configuration

| Env var        | Default            | Purpose                               |
| -------------- | ------------------ | ------------------------------------- |
| `PORT`         | `4000`             | HTTP port                             |
| `ZREADER_DATA` | `./data` (repo)    | Data directory (created if missing)   |
| `ZREADER_BIND` | `127.0.0.1`        | Address the Docker compose port is published on (the app is unauthenticated by design) |
| `VITE_REPO_SLUG` | (empty)          | `owner/repo` for About → Check for updates (build-time; Docker builds pass it with `--build-arg VITE_REPO_SLUG=owner/repo`, e.g. `docker compose build --build-arg VITE_REPO_SLUG=owner/repo`) |

The data directory holds `zreader.db` (metadata, annotations, settings)
plus `files/`, `covers/`, `fonts/` and `music-cache/`. Point
`ZREADER_DATA` at a persistent volume when hosting.

## Reading on your phone (PWA)

zreader is a progressive web app — on Android (Chrome) or iOS (Safari),
open the site and choose **Add to Home Screen / Add to App**. It runs
full-screen like a native app (mobile-first reader chrome, bottom sheets,
safe-area aware), and books you've opened are cached for offline reading.

A PWA needs HTTPS (service workers require a secure context). How you
expose the app is your call — any reverse proxy, tunnel or VPN you already
run can sit in front of it.

## Hosting notes

- The app is **unauthenticated by design** — anyone who can reach the URL
  can read the library. Keep it on a private network, behind a VPN, or
  put basic auth in front of it (Caddy/nginx). A password gate is on the
  roadmap.
- A restrictive CSP is served and book-provided scripts are blocked, but
  only open EPUBs you trust.
- AI provider settings, API keys, chats, and messages are stored in the
  server's SQLite data directory, so desktop and Android/PWA sessions use the
  same configuration and conversation history. Keep the server private and
  back up its data directory securely.
- Update by pulling the repo and `docker compose up -d --build` again.

## Tech

- **Frontend**: Vite + React 19 + TypeScript, custom CSS, foliate-js
- **Backend**: Express on modern Node (`node:sqlite`, zero native deps)
- **Storage**: SQLite + files under one data directory

## License

zreader — Copyright (C) 2026 Chirag. Licensed under GNU AGPL-3.0.

AGPL-3.0 — portions are derived from
[Readest](https://github.com/readest/readest) (AGPL-3.0) and
[foliate-js](https://github.com/johnfactotum/foliate-js).
