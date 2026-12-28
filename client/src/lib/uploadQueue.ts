export type UploadQueueStatus = 'queued' | 'parsing' | 'ready' | 'uploading' | 'done' | 'error'

export interface UploadQueueItem {
  id: string
  file: File
  meta: { title: string; author: string; cover: Blob | null } | null
  status: UploadQueueStatus
  error?: string
  /** the library already holds a book with byte-identical content — the
   *  reader must opt in ("Add anyway") or the file is skipped on Add */
  duplicate?: { id: string; title: string; author: string } | null
  addAnyway?: boolean
}

export interface UploadQueueSummary {
  queued: number
  parsing: number
  ready: number
  uploading: number
  done: number
  error: number
}

export function isSupportedBookFile(file: File): boolean {
  return /\.(epub|txt)$/i.test(file.name)
}

export function summarizeUploadQueue(items: Pick<UploadQueueItem, 'status'>[]): UploadQueueSummary {
  const summary: UploadQueueSummary = { queued: 0, parsing: 0, ready: 0, uploading: 0, done: 0, error: 0 }
  for (const item of items) summary[item.status]++
  return summary
}
