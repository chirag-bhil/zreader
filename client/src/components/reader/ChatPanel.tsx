import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronDown, Trash2, Paperclip, X, Send, Plus, BookmarkPlus, Sparkles, Eye, EyeOff, Square, BookText, RefreshCw, Info } from 'lucide-react'
import { parseAiError, type AiErrorInfo } from '../../lib/aiErrors'
import { useRetryCountdown } from '../../hooks/useRetryCountdown'
import { spoilerModeLabel, spoilerModeTitle, useAiSpoilers } from '../../hooks/useAiSpoilers'
import { Markdown } from '../../lib/markdown'
import {
  AI_INDEX_FORMAT_VERSION, createAiChat, deleteAiChat, getAiHealth, getBookIndexStatus, listAiChatMessages, listAiChats, renameAiChat,
  sendAiChat, summarizeBook, type AiChat, type AiChatContext, type AiChatMessage, type AiHealth, type AiSummary,
} from '../../api'

interface Props {
  bookId: string
  bookTitle: string
  initialContext?: AiChatContext | null
  getSelectionContext: () => AiChatContext | null
  /** always-available reading position context (sent even without a selection) */
  getReaderContext: () => AiChatContext
  /** walk the book's sections and push their text to the server index */
  indexBook: (onProgress?: (done: number, total: number) => void) => Promise<void>
  onSaveNote: (content: string) => Promise<unknown> | unknown
  onConsumeInitialContext: () => void
  onOpenSettings: () => void
  onCiteJump?: (sectionIndex: number) => void
}

const rel = (t: number): string => {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d`
  return new Date(t).toLocaleDateString()
}

const snippet = (text: string, n = 60) =>
  text.length > n ? `${text.slice(0, n)}…` : text

export function ChatPanel({
  bookId, bookTitle, initialContext, getSelectionContext, getReaderContext, indexBook,
  onSaveNote, onConsumeInitialContext, onOpenSettings, onCiteJump,
}: Props) {
  const [chats, setChats] = useState<AiChat[] | null>(null)
  const [chatLoadError, setChatLoadError] = useState(false)
  const [chatReload, setChatReload] = useState(0)
  const [activeId, setActiveId] = useState<string | null>(null)
  // live view of the active chat — an awaited reply must land in the chat
  // that is STILL active, not the one the user switched to meanwhile
  const activeIdRef = useRef(activeId)
  useEffect(() => { activeIdRef.current = activeId }, [activeId])
  const selectChat = (id: string | null) => {
    activeIdRef.current = id
    setActiveId(id)
  }
  const [messages, setMessages] = useState<AiChatMessage[] | null>(null)
  const [messagesLoadError, setMessagesLoadError] = useState<string | null>(null)
  const [sendingChatId, setSendingChatId] = useState<string | null>(null)
  const requestBusy = sendingChatId !== null
  const sending = sendingChatId === activeId
  const [error, setError] = useState<string | null>(null)
  const [errorInfo, setErrorInfo] = useState<AiErrorInfo | null>(null)
  const retryInSeconds = useRetryCountdown(errorInfo?.retryAfterSeconds ?? null)
  const [health, setHealth] = useState<AiHealth | null>(null)
  /** how the answer was produced, when the app had to take a different path */
  const [notices, setNotices] = useState<string[]>([])
  /** the answer as it is being written, so it types out live */
  const [streamText, setStreamText] = useState('')
  /** seconds since the turn started — "is it even working?" deserves an answer */
  const [elapsed, setElapsed] = useState(0)
  const [needsConfig, setNeedsConfig] = useState(false)
  const [input, setInput] = useState('')
  const [attached, setAttached] = useState<AiChatContext | null>(null)
  const [attachOn, setAttachOn] = useState(false)
  const [noSelectionHint, setNoSelectionHint] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [summary, setSummary] = useState<AiSummary | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryProgress, setSummaryProgress] = useState('')
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [summarySaved, setSummarySaved] = useState(false)
  // the summary card collapsed to one row by default — it used to occupy
  // half the panel until the next send; a fresh summary opens once
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [showAllTurnDetails, setShowAllTurnDetails] = useState(false)
  // agentic-chat state: live tool activity, stop control, spoiler policy,
  // and the lazy book index that powers search/read tools
  const [toolStatus, setToolStatus] = useState<string | null>(null)
  /** what the assistant did to answer — shown under the answer, so a reply
   *  that came from a real book search says so */
  const [toolTrace, setToolTrace] = useState<string[]>([])
  const [allowSpoilers, setAllowSpoilers] = useAiSpoilers(bookId)
  const [indexState, setIndexState] = useState<'unknown' | 'ready' | 'missing' | 'working'>('unknown')
  const [indexLabel, setIndexLabel] = useState('')
  const [indexError, setIndexError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const sendRequestRef = useRef(0)
  const failedRef = useRef<{ chatId: string; text: string; context: AiChatContext | null } | null>(null)
  const summaryRequestRef = useRef(0)
  const summaryAbortRef = useRef<AbortController | null>(null)
  const failedSummaryRef = useRef<{ chatId: string; scope: 'chapter' | 'book' | 'position' } | null>(null)

  useEffect(() => {
    setIndexState('unknown')
    setIndexLabel('')
    setIndexError(null)
  }, [bookId])

  // the tools need the book index — prepare it once, in the background,
  // the first time the panel is used; sending works without it too
  const ensureIndex = async (): Promise<void> => {
    if (indexState === 'ready' || indexState === 'working') return
    setIndexState('working')
    setIndexError(null)
    setIndexLabel('Preparing book index…')
    try {
      const status = await getBookIndexStatus(bookId)
      if (status.indexed && status.formatVersion === AI_INDEX_FORMAT_VERSION) {
        setIndexState('ready')
        setIndexError(null)
        setIndexLabel('')
        return
      }
      await indexBook((done, total) => setIndexLabel(`Indexing book for AI… ${done}/${total}`))
      setIndexState('ready')
      setIndexError(null)
      setIndexLabel('')
    } catch {
      // unindexed is fine — the server falls back to selection-only answers
      setIndexState('missing')
       setIndexError('Could not prepare the book index. Check the server connection and try again.')
      setIndexLabel('')
    }
  }

  const rebuildIndex = async (): Promise<void> => {
    if (indexState === 'working') return
    setIndexState('working')
    setIndexLabel('Rebuilding book index…')
    setIndexError(null)
    try {
      await indexBook((done, total) => setIndexLabel(`Indexing book for AI… ${done}/${total}`))
      setIndexState('ready')
      setIndexError(null)
      setIndexLabel('')
    } catch {
      setIndexState('missing')
       setIndexError('Could not prepare the book index. Check the server connection and try again.')
      setIndexLabel('')
    }
  }

  const stopSending = () => {
    abortRef.current?.abort()
    abortRef.current = null
  }

  const active = chats?.find(c => c.id === activeId) ?? null

  useEffect(() => {
    let cancelled = false
    void listAiChats(bookId).then(res => {
      if (cancelled) return
      setChatLoadError(false)
      setChats(res.chats)
      if (initialContext) {
        void createAiChat(bookId).then(r => {
          if (cancelled) return
          setChats(prev => [r.chat, ...(prev ?? [])])
          selectChat(r.chat.id)
          setMessages([])
          setAttached(initialContext)
          setAttachOn(true)
        }).catch(() => {
          if (!cancelled) setChatLoadError(true)
        })
        onConsumeInitialContext()
      } else if (res.chats.length) {
        selectChat(res.chats[0]!.id)
      }
    }).catch(() => {
      if (!cancelled) {
        setChats([])
        setChatLoadError(true)
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, chatReload])

  // a fresh handoff (select text → AI) while this panel is already open
  // arrives as a new initialContext prop — attach it to the active chat
  useEffect(() => {
    if (!initialContext) return
    setAttached(initialContext)
    setAttachOn(true)
    onConsumeInitialContext()
  }, [initialContext, onConsumeInitialContext])

  useEffect(() => {
    if (!activeId) {
      setMessages(null)
      setMessagesLoadError(null)
      return
    }
    let cancelled = false
    setMessages(null)
    setMessagesLoadError(null)
    void listAiChatMessages(activeId).then(res => {
      if (!cancelled) setMessages(res.messages)
    }).catch(() => {
      if (!cancelled) {
        setMessages([])
        setMessagesLoadError('Could not load this conversation. Check the server connection and try again.')
      }
    })
    return () => { cancelled = true }
  }, [activeId, chatReload])

  useEffect(() => {
    if (failedRef.current && failedRef.current.chatId !== activeId) failedRef.current = null
    summaryRequestRef.current += 1
    summaryAbortRef.current?.abort()
    summaryAbortRef.current = null
    failedSummaryRef.current = null
    setSummary(null)
    setSummaryError(null)
    setSummarySaved(false)
    setSummaryProgress('')
    setSummaryLoading(false)
    setError(null)
    setErrorInfo(null)
    setNeedsConfig(false)
    setToolStatus(null)
    // the per-turn display state belongs to the chat that produced it — a
    // notice or tool trace from chat A must not render under chat B
    setNotices([])
    setStreamText('')
    setToolTrace([])
  }, [activeId])

  useEffect(() => () => {
    summaryAbortRef.current?.abort()
    abortRef.current?.abort()
  }, [])

  useEffect(() => {
    const thread = threadRef.current
    if (!thread) return
    const frame = window.requestAnimationFrame(() => {
      thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [messages, sending, summary, summaryLoading, summaryError])

  useEffect(() => {
    if (!noSelectionHint) return
    const t = window.setTimeout(() => setNoSelectionHint(false), 2500)
    return () => window.clearTimeout(t)
  }, [noSelectionHint])

  useEffect(() => {
    if (!confirmId) return
    const t = window.setTimeout(() => setConfirmId(null), 2500)
    return () => window.clearTimeout(t)
  }, [confirmId])

  // a turn can take 90 seconds; without a clock the three dots are all the
  // reader has to go on
  useEffect(() => {
    if (!sending) {
      setElapsed(0)
      return
    }
    // a running answer deserves the room — fold the previous summary away
    setSummaryOpen(false)
    const started = Date.now()
    setElapsed(0)
    const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [sending])

  const doSend = async (text: string, context?: AiChatContext) => {
    if (!activeId || requestBusy) return
    const id = activeId
    const requestId = ++sendRequestRef.current
    const ownsRequest = () => sendRequestRef.current === requestId && activeIdRef.current === id
    setInput('')
    if (inputRef.current) inputRef.current.style.height = 'auto'
    setAttached(null)
    setAttachOn(false)
    setError(null)
    setErrorInfo(null)
    setNotices([])
    setStreamText('')
    setNeedsConfig(false)
    setSendingChatId(id)
    setToolStatus(null)
    setToolTrace([])
    failedRef.current = { chatId: id, text, context: context ?? null }
    // optimistic echo: the user's message shows immediately; the streamed
    // 'done' event replaces it with the persisted copy plus the reply
    const tempId = `temp-${Date.now()}`
    setMessages(prev => [...(prev ?? []), {
      id: tempId, chat_id: id, role: 'user', content: text, context: null, created_at: Date.now(),
    }])
    const dropTemp = () => setMessages(prev => (prev ?? []).filter(m => m.id !== tempId))
    const controller = new AbortController()
    abortRef.current = controller
    try {
      await ensureIndex()
      const res = await sendAiChat(id, text, context ?? getReaderContext(), {
        allowSpoilers,
        signal: controller.signal,
        onEvent: e => {
          if (!ownsRequest()) return
          if (e.type === 'delta') {
            setStreamText(prev => (e.reset ? '' : prev + e.text))
            return
          }
          if (e.type === 'notice') {
            // a degradation: keep it so the panel can say how the answer was
            // actually produced, not just that one arrived
            setNotices(prev => [...prev, e.label])
            setToolStatus(e.label)
            return
          }
          if (e.type === 'tool' || e.type === 'status') setToolStatus(e.label)
        },
      })
      if (ownsRequest()) {
        dropTemp()
        setMessages(prev => {
          const list = prev ?? []
          // returning to this chat may already have reloaded the persisted
          // turn — appending it twice would duplicate it
          const known = new Set(list.map(m => m.id))
          const add = [res.user, res.assistant].filter(m => !known.has(m.id))
          return add.length ? [...list, ...add] : list
        })
        failedRef.current = null
        // what the assistant actually did to answer — the reader deserves to
        // see that the book was searched, not only what came back
        setToolTrace(res.toolEvents ?? [])
      }
      setChats(prev => prev ? prev.map(c => c.id === id ? {
        ...c,
        preview: res.assistant.content.slice(0, 140),
        count: c.count + 2,
        updated_at: res.assistant.created_at,
        title: res.title ?? c.title,
      } : c) : prev)
    } catch (err) {
      if (!ownsRequest()) return
      dropTemp()
      if ((err as Error)?.name === 'AbortError' || (err as Error)?.message?.startsWith('aborted')) {
        // stopped on purpose — nothing persisted, nothing to show
      } else {
        // the server's structured report (kind, retryability, retry-after,
        // provider detail) beats guessing from the message text, and it is
        // what makes the retry affordance honest
        const info = parseAiError(err, 'The AI assistant failed to respond. Try again.')
        setNeedsConfig(info.kind === 'config')
        setError(null)
        setErrorInfo(info.kind === 'config' ? null : info)
      }
    } finally {
      if (sendRequestRef.current === requestId) {
        setSendingChatId(current => current === id ? null : current)
        setToolStatus(null)
        if (abortRef.current === controller) abortRef.current = null
      }
    }
  }

  const send = () => void doSend(input, attached ?? undefined)

  const retry = () => {
    const f = failedRef.current
    if (f && f.chatId === activeId) void doSend(f.text, f.context ?? undefined)
  }

  const toggleAttach = () => {
    if (attachOn) {
      setAttachOn(false)
      setAttached(null)
      return
    }
    const ctx = getSelectionContext()
    if (!ctx) {
      setNoSelectionHint(true)
      return
    }
    setAttached(ctx)
    setAttachOn(true)
  }

  // Only speak up when there is something the reader needs to know: an
  // unconfigured provider, or a provider that asked us to wait. A healthy
  // assistant needs no badge.
  useEffect(() => {
    if (!activeId) return
    let cancelled = false
    const load = () => {
      getAiHealth().then(h => { if (!cancelled) setHealth(h) }).catch(() => { if (!cancelled) setHealth(null) })
    }
    load()
    const timer = window.setInterval(load, 10_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [activeId, sendingChatId])

  const aiStatusChip = (() => {
    if (!health) return null
    const cooling = health.cooldowns[0]
    if (cooling) {
      return { tone: 'warn' as const, text: `Waiting on provider · ${Math.ceil(cooling.waitMs / 1000)}s` }
    }
    if (!health.configured.key) return { tone: 'warn' as const, text: 'No AI key' }
    const failed = health.lastError && health.lastError.at > (health.lastSuccessAt ?? 0) ? health.lastError : null
    if (failed) return { tone: 'err' as const, text: `Last call failed · ${failed.kind}` }
    return null
  })()

  const chipPrompt = (text: string, needsSelection: boolean) => {
    const ctx = needsSelection ? (attached ?? getSelectionContext()) : undefined
    if (needsSelection && !ctx) {
      setNoSelectionHint(true)
      return
    }
    void doSend(text, ctx ?? undefined)
  }

  const summaryErrorMessage = (err: unknown): string => {
    // same honest reading as a chat failure: the server explains it better
    // than we can, and the wording stays consistent across the panel
    const info = parseAiError(err, 'The AI summary failed. Try again.')
    setNeedsConfig(info.kind === 'config')
    return info.kind === 'config' ? 'No AI provider configured.' : info.message
  }

  const runSummary = async (scope: 'chapter' | 'book' | 'position') => {
    if (!activeId || summaryLoading || requestBusy) return
    const chatId = activeId
    const requestId = ++summaryRequestRef.current
    const ownsSummary = () => summaryRequestRef.current === requestId && activeIdRef.current === chatId
    const controller = new AbortController()
    summaryAbortRef.current = controller
    setSummary(null)
    setSummaryError(null)
    setSummarySaved(false)
    setSummaryLoading(true)
    setNeedsConfig(false)
    failedSummaryRef.current = { chatId, scope }
    try {
      // the server owns the text: it picks the sections the reader may see
      // from its own index. The client only says WHERE the reader is.
      setSummaryProgress('Preparing the book for AI…')
      await ensureIndex()
      if (!ownsSummary()) return
      setSummaryProgress('Asking AI for a summary…')
      const position = getReaderContext()
      const result = await summarizeBook(bookId, {
        scope,
        chapter: position.chapter,
        currentSection: position.sectionIndex ?? 0,
        sectionFraction: position.sectionFraction,
        allowSpoilers,
      }, { signal: controller.signal })
      if (!ownsSummary()) return
      setSummary(result)
      setSummaryOpen(true)
      setSummaryProgress('')
      failedSummaryRef.current = null
    } catch (err) {
      if (!ownsSummary() || (err as Error)?.name === 'AbortError') return
      setSummaryError(summaryErrorMessage(err))
    } finally {
      if (ownsSummary()) {
        setSummaryLoading(false)
        setSummaryProgress('')
        if (summaryAbortRef.current === controller) summaryAbortRef.current = null
      }
    }
  }

  const saveSummary = async () => {
    if (!summary || summarySaved) return
    const heading = summary.scope === 'chapter'
      ? `AI summary — ${summary.chapter || 'Current chapter'}`
      : summary.scope === 'position'
        ? 'AI summary — Story so far'
        : 'AI summary — Entire book'
    const sections = [
      `## ${heading}`,
      `_Coverage: ${summary.coverage === 'complete' ? 'complete requested scope' : 'representative sample'}_`,
      '',
      summary.summary,
      summary.keyPoints.length ? `\n### Key points\n${summary.keyPoints.map(point => `- ${point}`).join('\n')}` : '',
      summary.characters.length ? `\n### Characters\n${summary.characters.map(item => `- ${item}`).join('\n')}` : '',
      summary.themes.length ? `\n### Themes\n${summary.themes.map(item => `- ${item}`).join('\n')}` : '',
    ].filter(Boolean).join('\n')
    try {
      const saved = await onSaveNote(sections)
      if (saved !== null) setSummarySaved(true)
    } catch {
      setSummaryError('Could not save the summary to the notebook.')
    }
  }

  const retrySummary = () => {
    const failed = failedSummaryRef.current
    if (failed && failed.chatId === activeId) void runSummary(failed.scope)
    else if (summary) void saveSummary()
  }

  const startNewChat = async () => {
    try {
      const r = await createAiChat(bookId)
      setChats(prev => [r.chat, ...(prev ?? [])])
      selectChat(r.chat.id)
      setMessages([])
      setError(null)
      setNeedsConfig(false)
      setAttached(null)
      setSummary(null)
      setSummaryError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start a new chat')
    }
  }

  const removeChat = async (id: string) => {
    try {
      await deleteAiChat(id)
      setChats(prev => prev?.filter(c => c.id !== id) ?? prev)
      if (activeId === id) {
        selectChat(null)
        setMessages(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the chat')
    } finally {
      setConfirmId(null)
    }
  }

  const saveRename = async () => {
    const title = renameDraft.trim().slice(0, 80)
    setRenaming(false)
    if (!title || !active) return
    try {
      await renameAiChat(active.id, title)
      setChats(prev => prev?.map(c => c.id === active.id ? { ...c, title } : c) ?? prev)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename the chat')
    }
  }

  const chips: { label: string; text?: string; needsSelection?: boolean; scope?: 'chapter' | 'book' | 'position' }[] = [
    { label: 'Story so far', scope: 'position' },
    { label: 'Where did I leave off?', text: 'Remind me briefly what has happened so far up to where I am reading now — the key people, situation and open threads.' },
    { label: 'Can you read the whole book?', text: 'Can you read and use the whole book if I wanted you to? Answer honestly: tell me exactly which parts of the book you can reach right now, and what would change that. Do not search the book for this one.' },
    { label: 'Summarize chapter', scope: 'chapter' },
    { label: 'Explain this passage', text: 'Walk me through the selected passage step by step: what exactly happens here, who is involved, what each part means — and why it matters at this point in the story. Do not just summarize it.', needsSelection: true },
    { label: 'Who is mentioned here?', text: 'List the characters and names in the selected passage and briefly remind me who each one is based on the book so far.', needsSelection: true },
    { label: allowSpoilers ? 'Summarize whole book' : 'Summarize up to here', scope: 'book' },
    { label: 'Translate to Hindi', text: 'Translate the selected text to Hindi.', needsSelection: true },
  ]

  return (
    <div className="ai-chat">
      {active ? (
        <>
          <header className="ai-chat-head">
            <button
              className="btn ghost icon-btn ai-chat-back"
              onClick={() => { selectChat(null); setMessages(null) }}
              title="All chats"
              aria-label="All chats"
            ><ChevronLeft size={16} /></button>
            {renaming ? (
              <input
                className="ai-chat-title-input"
                autoFocus
                value={renameDraft}
                onChange={e => setRenameDraft(e.target.value)}
                onKeyDown={e => {
                  e.stopPropagation()
                  if (e.key === 'Enter') void saveRename()
                  else if (e.key === 'Escape') setRenaming(false)
                }}
                onBlur={() => void saveRename()}
              />
            ) : (
              <button
                className="ai-chat-title"
                title="Rename chat"
                onClick={() => { setRenaming(true); setRenameDraft(active.title) }}
              >{active.title}</button>
            )}
            <button
              className={`btn ghost icon-btn ai-chat-del${confirmId === active.id ? ' danger' : ''}`}
              title={confirmId === active.id ? 'Click again to delete' : 'Delete chat'}
              onClick={() => {
                if (confirmId === active.id) void removeChat(active.id)
                else setConfirmId(active.id)
              }}
            >{confirmId === active.id ? 'Sure?' : <Trash2 size={15} />}</button>
            {aiStatusChip && (
              <button
                className={`ai-status-chip ${aiStatusChip.tone}`}
                onClick={onOpenSettings}
                title={`${aiStatusChip.text} — open AI settings`}
                role="status"
              >
                <span className="ai-health-dot" aria-hidden="true" />
                {aiStatusChip.text}
              </button>
            )}
            <button
              className={`ai-reach-toggle${allowSpoilers ? ' full' : ''}`}
              onClick={() => setAllowSpoilers(!allowSpoilers)}
              title={spoilerModeTitle(allowSpoilers)}
              aria-label={spoilerModeTitle(allowSpoilers)}
              aria-pressed={allowSpoilers}
            >
              {allowSpoilers ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{spoilerModeLabel(allowSpoilers)}</span>
            </button>
            <button
              className="btn ghost icon-btn"
              onClick={() => void rebuildIndex()}
              disabled={indexState === 'working'}
              title={indexState === 'working' ? (indexLabel || 'Rebuilding index…') : 'Rebuild book index (fixes missing search results)'}
              aria-label="Rebuild book index"
            ><RefreshCw size={15} className={indexState === 'working' ? 'spin' : ''} /></button>
          </header>

          <div ref={threadRef} className="ai-chat-thread" aria-live="polite" aria-busy={sending || summaryLoading}>
            {indexError && (
               <div className="ai-msg assistant">
                 <div className="ai-msg-bubble ai-msg-error">
                   {indexError} <button className="chip" onClick={() => void rebuildIndex()}>Retry index</button>
                 </div>
               </div>
             )}
             {messagesLoadError ? (
               <div className="ai-msg assistant">
                 <div className="ai-msg-bubble ai-msg-error">
                   {messagesLoadError} <button className="chip" onClick={() => setChatReload(v => v + 1)}>Retry</button>
                 </div>
               </div>
             ) : !messages ? (
              <p className="sidebar-empty" role="status">Loading conversation…</p>
            ) : messages.length === 0 ? (
              <div className="ai-chat-welcome">
                <p className="ai-chat-welcome-title">Ask anything about “{bookTitle}”</p>
                <p className="sidebar-empty">
                  The assistant reads this book alongside you — ask anything and
                  it searches the text, reads chapters and uses what you're
                  reading right now. The whole book is indexed: it reads up to
                  your position while the header says “Spoiler-free”, and every
                  chapter once that says “Full book”. Conversations are saved
                  with this book.
                </p>
              </div>
            ) : (
              messages.map(m => (
                <div key={m.id} className={`ai-msg ${m.role}`} title={new Date(m.created_at).toLocaleString()}>
                  {m.role === 'user' && m.context && (
                    <div className="ai-msg-context">
                      {(() => {
                        try {
                          const c = JSON.parse(m.context) as AiChatContext
                          const parts = [
                            c.selection ? `“${snippet(c.selection, 90)}”` : null,
                            c.chapter ? `${snippet(c.chapter, 40)}` : null,
                          ]
                          return parts.filter(Boolean).join(' · ')
                        } catch {
                          return null
                        }
                      })()}
                    </div>
                  )}
                  {m.role === 'assistant' ? (
                    <div className="ai-msg-bubble ai-markdown-bubble"><Markdown content={m.content} onCiteClick={onCiteJump} /></div>
                  ) : (
                    <div className="ai-msg-bubble">{m.content}</div>
                  )}
                </div>
              ))
            )}
            {summaryLoading && (
              <div className="ai-summary-status" role="status">
                <Sparkles size={14} /> {summaryProgress || 'Preparing summary…'}
              </div>
            )}
            {summaryError && (
              <div className="ai-msg assistant">
                <div className="ai-msg-bubble ai-msg-error">
                  {summaryError} <button className="chip" onClick={retrySummary}>Retry</button>
                  {needsConfig && <button className="chip" onClick={onOpenSettings}>Open AI settings</button>}
                </div>
              </div>
            )}
            {summary && (
              <article className={`ai-summary-card${summaryOpen ? ' open' : ''}`}>
                <header
                  className="ai-summary-head"
                  role="button"
                  tabIndex={0}
                  aria-expanded={summaryOpen}
                  title={summaryOpen ? 'Collapse the summary' : 'Show the summary'}
                  onClick={() => setSummaryOpen(o => !o)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSummaryOpen(o => !o) } }}
                >
                  <span><Sparkles size={14} /> {summary.scope === 'chapter'
                    ? (summary.chapter || 'Chapter summary')
                    : summary.scope === 'position' ? 'Story so far' : 'Book summary'}</span>
                  <span className="ai-summary-meta">
                    <span className="ai-summary-coverage">{summary.coverage === 'complete' ? 'Complete' : 'Sampled'}</span>
                    <button
                      className="chip ai-summary-save"
                      onClick={e => { e.stopPropagation(); void saveSummary() }}
                      disabled={summarySaved}
                      title={summarySaved ? 'Saved to notebook' : 'Save to notebook'}
                      aria-label={summarySaved ? 'Saved to notebook' : 'Save to notebook'}
                    >
                      <BookmarkPlus size={13} />
                    </button>
                    <ChevronDown size={14} className={`ai-summary-chevron${summaryOpen ? ' up' : ''}`} aria-hidden="true" />
                  </span>
                </header>
                {summaryOpen && (
                  <div className="ai-summary-body">
                    {summary.notice && <p className="ai-summary-notice"><Info size={12} /> {summary.notice}</p>}
                    <p className="ai-summary-text">{summary.summary}</p>
                    {summary.keyPoints.length > 0 && (
                      <section><h4>Key points</h4><ul>{summary.keyPoints.map(point => <li key={point}>{point}</li>)}</ul></section>
                    )}
                    {summary.characters.length > 0 && (
                      <section><h4>Characters</h4><ul>{summary.characters.map(item => <li key={item}>{item}</li>)}</ul></section>
                    )}
                    {summary.themes.length > 0 && (
                      <section><h4>Themes</h4><ul>{summary.themes.map(item => <li key={item}>{item}</li>)}</ul></section>
                    )}
                    <footer className="ai-summary-foot">
                      <span>
                        {summary.sectionsUsed?.length && summary.totalSections
                          ? `sections ${summary.sectionsUsed[0]}–${summary.sectionsUsed[summary.sectionsUsed.length - 1]} of ${summary.totalSections} · `
                          : ''}
                        {summary.sourceChars.toLocaleString()} source characters
                      </span>
                    </footer>
                  </div>
                )}
              </article>
            )}
            {sending && (
              <div className="ai-msg assistant" role="status" aria-label="AI is responding">
                <span className="sr-only">AI is responding</span>
                {streamText && (
                  <div className="ai-msg-bubble ai-streaming">
                    {streamText}
                    <span className="ai-caret" aria-hidden="true" />
                  </div>
                )}
                <div className="ai-tool-status">
                  {!streamText && <div className="ai-msg-bubble ai-typing"><span /><span /><span /></div>}
                  {(toolStatus || indexLabel) && (
                    <span className="ai-tool-label"><BookText size={12} /> {toolStatus ?? indexLabel}</span>
                  )}
                  {/* silence for ten seconds should say what it is waiting for */}
                  {!toolStatus && !indexLabel && elapsed >= 10 && (
                    <span className="ai-tool-label ai-tool-waiting">
                      Still waiting on the provider… {elapsed}s
                    </span>
                  )}
                  <button className="chip" onClick={stopSending} title="Stop generating" aria-label="Stop generating">
                    <Square size={10} /> Stop
                  </button>
                </div>
              </div>
            )}
            {notices.length > 0 && !sending && (() => {
              const visible = showAllTurnDetails ? notices : notices.slice(-2)
              const hidden = notices.length - visible.length
              return (
                <div className="ai-turn-notices">
                  {visible.map((n, i) => (
                    <p key={i} className="ai-notice"><Info size={12} /> {n}</p>
                  ))}
                  {hidden > 0 && (
                    <button className="chip ai-notices-toggle" onClick={() => setShowAllTurnDetails(true)}>
                      +{hidden} more notice{hidden === 1 ? '' : 's'}
                    </button>
                  )}
                  {showAllTurnDetails && notices.length > 2 && (
                    <button className="chip ai-notices-toggle" onClick={() => setShowAllTurnDetails(false)}>Fewer details</button>
                  )}
                </div>
              )
            })()}
            {toolTrace.length > 0 && !sending && (() => {
              const visible = showAllTurnDetails ? toolTrace : toolTrace.slice(-2)
              const hidden = toolTrace.length - visible.length
              return (
                <div className="ai-turn-notices ai-tool-trace">
                  {visible.map((t, i) => (
                    <p key={i} className="ai-notice"><BookText size={12} /> {t}</p>
                  ))}
                  {hidden > 0 && (
                    <button className="chip ai-notices-toggle" onClick={() => setShowAllTurnDetails(true)}>
                      +{hidden} more step{hidden === 1 ? '' : 's'}
                    </button>
                  )}
                </div>
              )
            })()}
            {(error || errorInfo) && !needsConfig && (
              <div className="ai-msg assistant">
                <div className="ai-msg-bubble ai-msg-error">
                  <span>{errorInfo?.message ?? error}</span>
                  {errorInfo?.detail && errorInfo.detail !== errorInfo.message && (
                    <span className="ai-error-detail">{errorInfo.detail}</span>
                  )}
                  {retryInSeconds > 0
                    ? <button className="chip" disabled>Retry in {retryInSeconds}s</button>
                    : errorInfo && !errorInfo.retryable
                      ? <button className="chip" onClick={onOpenSettings}>Check AI settings</button>
                      : <button className="chip" onClick={retry}>Retry</button>}
                </div>
              </div>
            )}
            {needsConfig && (
              <div className="ai-msg assistant">
                <div className="ai-msg-bubble ai-msg-error">
                  No AI provider configured.{' '}
                  <button className="chip" onClick={onOpenSettings}>Open Settings → AI & Lookup</button>{' '}
                  to connect one.
                </div>
              </div>
            )}
          </div>

          <div className="ai-chat-footer">
            <div className="ai-chips">
              {chips.map(c => (
                <button
                  key={c.label}
                  className="chip"
                  disabled={requestBusy || summaryLoading}
                  onClick={() => c.scope ? void runSummary(c.scope) : chipPrompt(c.text ?? '', !!c.needsSelection)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {attached && (
              <div className="ai-attach">
                <span className="ai-attach-label">
                  <Paperclip size={12} strokeWidth={2.2} /> {attached.selection ? `“${snippet(attached.selection)}”` : 'Selection'}
                </span>
                <button className="ai-attach-x" onClick={() => { setAttached(null); setAttachOn(false) }} title="Remove" aria-label="Remove attached selection"><X size={13} /></button>
              </div>
            )}
            {noSelectionHint && (
              <p className="ai-attach-hint">Select text in the book first, then attach it.</p>
            )}
            <div className="ai-input-row">
              <button
                className={`btn ghost icon-btn${attachOn ? ' active' : ''}`}
                onClick={toggleAttach}
                title={attachOn ? 'Selection attached' : 'Attach selected text'}
                aria-label={attachOn ? 'Selection attached' : 'Attach selected text'}
              ><Paperclip size={15} /></button>
              <textarea
                ref={inputRef}
                className="ai-input"
                rows={1}
                placeholder="Ask about the book…"
                value={input}
                onChange={e => {
                  setInput(e.target.value)
                  e.target.style.height = 'auto'
                  e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px'
                }}
                onKeyDown={e => {
                  e.stopPropagation()
                  // an IME Enter (CJK input) confirms a candidate — it must
                  // not fire the message; only a clean Enter sends
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <button
                className="btn primary small ai-send"
                onClick={() => void send()}
                disabled={!input.trim() || requestBusy}
                title="Send (Enter)"
                aria-label="Send message"
              ><Send size={14} /></button>
            </div>
          </div>
        </>
      ) : (
        <>
          <header className="ai-chat-head">
            <span className="ai-chat-title static">AI Assistant</span>
            <span style={{ display: 'flex', gap: 6 }}>
              <button
                className={`ai-reach-toggle${allowSpoilers ? ' full' : ''}`}
                onClick={() => setAllowSpoilers(!allowSpoilers)}
                title={spoilerModeTitle(allowSpoilers)}
                aria-label={spoilerModeTitle(allowSpoilers)}
                aria-pressed={allowSpoilers}
              >
                {allowSpoilers ? <Eye size={13} /> : <EyeOff size={13} />}
                <span>{spoilerModeLabel(allowSpoilers)}</span>
              </button>
              <button
                className="btn ghost icon-btn"
                onClick={() => void rebuildIndex()}
                disabled={indexState === 'working'}
                title={indexState === 'working' ? (indexLabel || 'Rebuilding…') : 'Rebuild book index'}
                aria-label="Rebuild book index"
              ><RefreshCw size={14} className={indexState === 'working' ? 'spin' : ''} /></button>
              <button className="btn primary small" onClick={() => void startNewChat()}><Plus size={14} /> New chat</button>
            </span>
          </header>
          <div className="ai-chat-list" aria-live="polite">
            {!chats ? (
              <p className="sidebar-empty" role="status">Loading chats…</p>
            ) : chatLoadError ? (
              <div className="ai-chat-welcome">
                <p className="ai-chat-welcome-title">Could not load chats</p>
                <p className="sidebar-empty">The server did not return your saved conversations.</p>
                <button className="btn primary small" onClick={() => {
                  setChats(null)
                  setChatLoadError(false)
                  setChatReload(v => v + 1)
                }}>Try again</button>
              </div>
            ) : chats.length === 0 ? (
              <div className="ai-chat-welcome">
                <p className="ai-chat-welcome-title">Chat with “{bookTitle}”</p>
                <p className="sidebar-empty">
                  The assistant reads this book alongside you and can search its
                  text, read chapters, and explain the passage you're on. The
                  whole book is indexed — “{spoilerModeLabel(allowSpoilers)}”
                  in the header says how much of it it may read. Each chat is
                  saved with this book — create one to start.
                </p>
                <button className="btn primary small" onClick={() => void startNewChat()}><Plus size={14} /> New chat</button>
              </div>
            ) : (
              <ul className="ai-chat-list">
                {chats.map(c => (
                  <li key={c.id} className="ai-chat-item">
                    <button className="ai-chat-item-main" onClick={() => { setSummary(null); setSummaryError(null); selectChat(c.id) }}>
                      <span className="ai-chat-item-title">{c.title}</span>
                      <span className="ai-chat-item-preview">{c.preview ?? 'No messages yet'}</span>
                      <span className="ai-chat-item-meta">{c.count} message{c.count === 1 ? '' : 's'} · {rel(c.updated_at)}</span>
                    </button>
                    <button
                      className={`ai-chat-item-del${confirmId === c.id ? ' confirming' : ''}`}
                      onClick={() => {
                        if (confirmId === c.id) void removeChat(c.id)
                        else setConfirmId(c.id)
                      }}
                      title={confirmId === c.id ? 'Click again to delete' : 'Delete chat'}
                    >{confirmId === c.id ? 'Sure?' : <Trash2 size={14} />}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}
