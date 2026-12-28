import { useCallback, useEffect, useState } from 'react'
import * as api from '../api'
import type { ProofreadRule } from '../types'

// proofread find-and-replace rules for a book (global + book-scoped),
// kept in sync with the server so rules persist across sessions
export function useProofread(bookId: string) {
  const [rules, setRules] = useState<ProofreadRule[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void api.listProofreadRules(bookId).then(res => {
      if (cancelled) return
      setRules(res.rules)
      setLoading(false)
    }).catch(err => {
      console.error('Failed to load proofread rules', err)
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [bookId])

  const addRule = useCallback(async (input: api.ProofreadRuleInput):
    Promise<ProofreadRule | null> => {
    try {
      const res = await api.createProofreadRule({ bookId, ...input })
      setRules(prev => [...prev, res.rule])
      return res.rule
    } catch (err) {
      console.error('Failed to save proofread rule', err)
      return null
    }
  }, [bookId])

  const updateRule = useCallback(async (
    id: string,
    patch: Partial<Omit<api.ProofreadRuleInput, 'bookId'>> & { enabled?: boolean },
  ) => {
    try {
      const res = await api.updateProofreadRule(id, patch)
      setRules(prev => prev.map(r => (r.id === id ? res.rule : r)))
    } catch (err) {
      console.error('Failed to update proofread rule', err)
    }
  }, [])

  const removeRule = useCallback(async (id: string) => {
    try {
      await api.deleteProofreadRule(id)
      setRules(prev => prev.filter(r => r.id !== id))
    } catch (err) {
      console.error('Failed to delete proofread rule', err)
    }
  }, [])

  return { rules, loading, addRule, updateRule, removeRule }
}
