import type { Book } from '../types'

/** Share (or copy) a deep link to a book. If the OS share sheet is dismissed
 *  or unavailable we fall back to the clipboard so the action never silently
 *  does nothing. Shared by the desktop context menu and the mobile sheet. */
export function shareBookLink(book: Pick<Book, 'id' | 'title' | 'author'>): void {
  const url = `${location.origin}/?open=${encodeURIComponent(book.id)}`
  const share = {
    title: book.title,
    text: `${book.title}${book.author ? ` — ${book.author}` : ''}`,
    url,
  }
  if (navigator.share) {
    void navigator.share(share).catch(() => {
      void navigator.clipboard?.writeText(url).catch(() => {})
    })
  } else {
    void navigator.clipboard?.writeText(url).catch(() => {})
  }
}

/** Trim a typed tag name, create it, and toggle it onto the book. Returns
 *  true when the input should be cleared (the tag was created and applied). */
export async function addAndToggleTag(
  name: string,
  createTag: (name: string) => Promise<{ id: string } | null | undefined>,
  toggleTag: (id: string) => void,
): Promise<boolean> {
  const trimmed = name.trim()
  if (!trimmed) return false
  const tag = await createTag(trimmed)
  if (!tag) return false
  toggleTag(tag.id)
  return true
}
