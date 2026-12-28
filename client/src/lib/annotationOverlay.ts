export interface DrawnAnnotation {
  id: string
  cfi: string
  type: 'highlight' | 'underline'
  signature: string
}

export interface AnnotationOverlayPlan<T extends {
  id: string
  cfi: string
  kind: 'highlight' | 'underline'
  signature: string
}> {
  remove: DrawnAnnotation[]
  add: T[]
  keep: T[]
}

export function planAnnotationOverlaySync<T extends {
  id: string
  cfi: string
  kind: 'highlight' | 'underline'
  signature: string
}>(drawn: Iterable<DrawnAnnotation>, desired: Iterable<T>): AnnotationOverlayPlan<T> {
  const previous = new Map<string, DrawnAnnotation>()
  for (const entry of drawn) previous.set(entry.id, entry)

  const remove: DrawnAnnotation[] = []
  const add: T[] = []
  const keep: T[] = []
  const seen = new Set<string>()
  for (const annotation of desired) {
    seen.add(annotation.id)
    const old = previous.get(annotation.id)
    if (!old) {
      add.push(annotation)
      continue
    }
    if (old.cfi !== annotation.cfi || old.type !== annotation.kind || old.signature !== annotation.signature) {
      remove.push(old)
      add.push(annotation)
      continue
    }
    keep.push(annotation)
  }
  for (const old of previous.values()) {
    if (!seen.has(old.id)) remove.push(old)
  }
  return { remove, add, keep }
}
