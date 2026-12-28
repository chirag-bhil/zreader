import { useCallback, useEffect, useState } from 'react'
import * as api from '../api'
import type { UploadedFont } from '../types'

export function useFonts() {
  const [fonts, setFonts] = useState<UploadedFont[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      setFonts(await api.listFonts())
    } catch (err) {
      console.error('Failed to load fonts', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const upload = useCallback(async (file: File): Promise<boolean> => {
    try {
      const font = await api.uploadFont(file)
      setFonts(prev => [...prev, font].sort((a, b) => a.name.localeCompare(b.name)))
      return true
    } catch (err) {
      console.error('Failed to upload font', err)
      return false
    }
  }, [])

  const remove = useCallback(async (id: string) => {
    try {
      await api.deleteFont(id)
      setFonts(prev => prev.filter(f => f.id !== id))
    } catch (err) {
      console.error('Failed to delete font', err)
    }
  }, [])

  return { fonts, loading, refresh, upload, remove }
}
