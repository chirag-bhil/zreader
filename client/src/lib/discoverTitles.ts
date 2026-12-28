/* Open Library returns the same work under several records: trilogy boxes,
   "Collection" reissues, subtitle variants, punctuation and editions. Compare
   works, not raw titles — the reported bug was a saved trilogy re-appearing as
   its first volume in "For you". */
export function titleKey(title: string): string {
  return title.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[:;,(\[]/)[0]!
    .replace(/\s+or\s+(?:there|the)\s+.*$/i, '')
    .replace(/\b(the|a|an|trilogy|collection|boxed|omnibus|series|set)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}
