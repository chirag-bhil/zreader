import { useCallback, useEffect, useState } from 'react'
import * as api from '../api'
import type { Collection } from '../types'

export function useCollections() {
  const [collections, setCollections] = useState<Collection[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      setCollections(await api.listCollections())
    } catch (err) {
      console.error('Failed to load collections', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const create = useCallback(async (name: string): Promise<Collection | null> => {
    try {
      const col = await api.createCollection(name)
      setCollections(prev => [...prev, col].sort((a, b) => a.name.localeCompare(b.name)))
      return col
    } catch (err) {
      console.error('Failed to create collection', err)
      return null
    }
  }, [])

  const rename = useCallback(async (id: string, name: string): Promise<boolean> => {
    try {
      await api.renameCollection(id, name)
      setCollections(prev => prev.map(c => c.id === id ? { ...c, name } : c)
        .sort((a, b) => a.name.localeCompare(b.name)))
      return true
    } catch (err) {
      console.error('Failed to rename collection', err)
      return false
    }
  }, [])

  const remove = useCallback(async (id: string) => {
    try {
      await api.deleteCollection(id)
      setCollections(prev => prev.filter(c => c.id !== id))
    } catch (err) {
      console.error('Failed to delete collection', err)
    }
  }, [])

  return { collections, loading, refresh, create, rename, remove }
}
