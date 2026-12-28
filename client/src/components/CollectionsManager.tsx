import { useState } from 'react'
import { Pencil, Trash2, X } from 'lucide-react'
import type { Collection, Tag } from '../types'

interface Props {
  collections: Collection[]
  tags: Tag[]
  onCreateCollection: (name: string) => Promise<Collection | null>
  onRenameCollection: (id: string, name: string) => Promise<boolean>
  onDeleteCollection: (id: string) => Promise<void>
  onCreateTag: (name: string) => Promise<Tag | null>
  onDeleteTag: (id: string) => Promise<void>
  onClose: () => void
}

type Tab = 'collections' | 'tags'

export function CollectionsManager({
  collections, tags,
  onCreateCollection, onRenameCollection, onDeleteCollection,
  onCreateTag, onDeleteTag, onClose,
}: Props) {
  const [tab, setTab] = useState<Tab>('collections')
  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [busy, setBusy] = useState(false)

  const add = async () => {
    const name = newName.trim()
    if (!name || busy) return
    setBusy(true)
    const ok = tab === 'collections'
      ? await onCreateCollection(name)
      : await onCreateTag(name)
    setBusy(false)
    if (ok) setNewName('')
  }

  const rename = async (id: string) => {
    const name = renameValue.trim()
    if (!name || busy) return
    setBusy(true)
    const ok = await onRenameCollection(id, name)
    setBusy(false)
    if (ok) setRenamingId(null)
  }

  const del = (id: string, name: string) => {
    if (!confirm(`Delete ${tab === 'collections' ? 'collection' : 'tag'} "${name}"? Books stay in your library.`)) return
    if (tab === 'collections') void onDeleteCollection(id)
    else void onDeleteTag(id)
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog dialog-small" role="dialog" aria-modal="true" aria-label="Collections and tags" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>Collections & tags</h2>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body">
          <div className="sidebar-tabs manager-tabs">
            <button className={`sidebar-tab-btn${tab === 'collections' ? ' active' : ''}`}
              onClick={() => setTab('collections')}>
              Collections
            </button>
            <button className={`sidebar-tab-btn${tab === 'tags' ? ' active' : ''}`}
              onClick={() => setTab('tags')}>
              Tags
            </button>
          </div>

          <div className="col-add-row">
            <input
              value={newName}
              placeholder={tab === 'collections' ? 'New collection name…' : 'New tag name…'}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void add() }}
            />
            <button className="btn primary" onClick={() => void add()} disabled={!newName.trim() || busy}>
              Add
            </button>
          </div>

          {tab === 'collections' ? (
            collections.length === 0
              ? <p className="sidebar-empty">No collections yet. Create one to group your books.</p>
              : (
                <ul className="col-list">
                  {collections.map(c => (
                    <li key={c.id} className="col-item">
                      {renamingId === c.id ? (
                        <>
                          <input
                            className="col-rename-input"
                            value={renameValue}
                            autoFocus
                            onChange={e => setRenameValue(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') void rename(c.id)
                              if (e.key === 'Escape') setRenamingId(null)
                            }}
                          />
                          <button className="btn primary small" onClick={() => void rename(c.id)}>Save</button>
                          <button className="btn ghost small" onClick={() => setRenamingId(null)}>Cancel</button>
                        </>
                      ) : (
                        <>
                          <span className="col-name">{c.name}</span>
                          <span className="col-count">{c.count} {c.count === 1 ? 'book' : 'books'}</span>
                          <div className="col-actions">
                            <button className="book-action row-action" title="Rename" aria-label="Rename"
                              onClick={() => { setRenamingId(c.id); setRenameValue(c.name) }}><Pencil size={13} /></button>
                            <button className="book-action row-action book-action-danger" title="Delete" aria-label="Delete"
                              onClick={() => del(c.id, c.name)}><Trash2 size={13} /></button>
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )
          ) : (
            tags.length === 0
              ? <p className="sidebar-empty">No tags yet. Tags are a quick way to label books across shelves.</p>
              : (
                <ul className="col-list">
                  {tags.map(t => (
                    <li key={t.id} className="col-item">
                      <span className="col-name">#{t.name}</span>
                      <span className="col-count">{t.count} {t.count === 1 ? 'book' : 'books'}</span>
                      <div className="col-actions">
                        <button className="book-action row-action book-action-danger" title="Delete" aria-label="Delete"
                          onClick={() => del(t.id, t.name)}><Trash2 size={13} /></button>
                      </div>
                    </li>
                  ))}
                </ul>
              )
          )}
        </div>
      </div>
    </div>
  )
}
