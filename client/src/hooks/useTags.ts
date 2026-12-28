import { useCallback, useEffect, useState } from 'react'
import * as api from '../api'
import type { Tag } from '../types'

export function useTags() {
  const [tags, setTags] = useState<Tag[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      setTags(await api.listTags())
    } catch (err) {
      console.error('Failed to load tags', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const create = useCallback(async (name: string): Promise<Tag | null> => {
    try {
      const tag = await api.createTag(name)
      setTags(prev => [...prev, tag].sort((a, b) => a.name.localeCompare(b.name)))
      return tag
    } catch (err) {
      console.error('Failed to create tag', err)
      return null
    }
  }, [])

  const remove = useCallback(async (id: string) => {
    try {
      await api.deleteTag(id)
      setTags(prev => prev.filter(t => t.id !== id))
    } catch (err) {
      console.error('Failed to delete tag', err)
    }
  }, [])

  return { tags, loading, refresh, create, remove }
}
