/* The client's half of the AI index.
 *
 * The SUMMARY source lives on the server now: it owns the text, so it can
 * gate it by the reader's position and fit it to the model's window. The
 * client only extracts the readable text of a section (for the index) and
 * hands it over.
 */

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim()

export function extractSectionText(doc: Document): string {
  const body = doc.body
  if (!body) return ''
  const clone = body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('script, style, noscript, svg').forEach(node => node.remove())
  return normalize(clone.textContent ?? '')
}
