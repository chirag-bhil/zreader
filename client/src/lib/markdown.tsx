import { createElement, type MouseEvent } from 'react'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function inlineToHtml(text: string): string {
  // text is already html-escaped
  // inline code `code`
  text = text.replace(/`([^`]+?)`/g, '<code>$1</code>')
  // citation links [Source: ...](#cite-N) — rendered as jump links
  text = text.replace(/\[([^\]]+?)\]\(#cite-(\d+)\)/g, '<a href="#cite-$2" class="cite-link" data-cite="$2">$1</a>')
  // images ![alt](url) before links
  text = text.replace(/!\[([^\]]*?)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  // links [text](url)
  text = text.replace(/\[([^\]]+?)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  text = text.replace(/\[([^\]]+?)\]\((\/[^\s)]*)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  // bold **text** or __text__
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__(.+?)__/g, '<strong>$1</strong>')
  // italic *text* or _text_  (avoid already bold)
  text = text.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
  text = text.replace(/(?<!_)_(?!_)(.+?)(?<!_)_(?!_)/g, '<em>$1</em>')
  // strikethrough ~~text~~
  text = text.replace(/~~(.+?)~~/g, '<del>$1</del>')
  return text
}

export function markdownToHtml(source: string): string {
  if (!source) return ''
  const escaped = escapeHtml(source)

  // protect code blocks ```...```
  const codeBlocks: string[] = []
  let html = escaped.replace(/```(\w+)?\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length
    const cls = lang ? ` class="language-${lang}"` : ''
    codeBlocks.push(`<pre><code${cls}>${code.trimEnd()}</code></pre>`)
    return `__CODEBLOCK_${idx}__`
  })

  // split into blocks by 2+ newlines
  const blocks = html.split(/\n{2,}/)
  const out: string[] = []

  for (let block of blocks) {
    block = block.trim()
    if (!block) continue
    // restore code block placeholder as-is
    if (/^__CODEBLOCK_\d+__$/.test(block)) {
      const idx = Number(block.match(/\d+/)![0])
      out.push(codeBlocks[idx]!)
      continue
    }
    // horizontal rule
    if (/^(\*{3,}|-{3,}|_{3,})$/.test(block.trim())) {
      out.push('<hr />')
      continue
    }
    // headings # to ######
    const heading = block.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      const level = heading[1]!.length
      out.push(`<h${level}>${inlineToHtml(heading[2]!.trim())}</h${level}>`)
      continue
    }
    // blockquote > ...
    if (/^&gt;/.test(block) || /^>/.test(block)) {
      // block may have multiple lines starting with >
      const inner = block
        .split('\n')
        .map(l => l.replace(/^&gt;\s?/, '').replace(/^>\s?/, '').trim())
        .join('\n')
      // blockquote may contain multiple paragraphs — render inline
      const innerHtml = inner.split(/\n{2,}/).map(p => inlineToHtml(p.trim())).join('</p><p>')
      out.push(`<blockquote><p>${innerHtml}</p></blockquote>`)
      continue
    }
    // unordered list
    if (/^([-*+]\s+.+(\n[-*+]\s+.+)*)$/.test(block)) {
      const items = block.split('\n').map(l => l.replace(/^[-*+]\s+/, '').trim()).filter(Boolean)
      out.push(`<ul>${items.map(i => `<li>${inlineToHtml(i)}</li>`).join('')}</ul>`)
      continue
    }
    // ordered list
    if (/^(\d+\.\s+.+(\n\d+\.\s+.+)*)$/.test(block)) {
      const items = block.split('\n').map(l => l.replace(/^\d+\.\s+/, '').trim()).filter(Boolean)
      out.push(`<ol>${items.map(i => `<li>${inlineToHtml(i)}</li>`).join('')}</ol>`)
      continue
    }
    // table (simple pipe table)
    if (block.includes('|') && block.split('\n').length > 1 && block.split('\n')[1]!.includes('-')) {
      const lines = block.split('\n').filter(l => l.trim())
      const header = lines[0]!.split('|').map(c => c.trim()).filter(Boolean)
      const rows = lines.slice(2).map(l => l.split('|').map(c => c.trim()).filter(Boolean))
      if (header.length) {
        let table = '<table><thead><tr>'
        for (const h of header) table += `<th>${inlineToHtml(h)}</th>`
        table += '</tr></thead><tbody>'
        for (const r of rows) {
          if (!r.length) continue
          table += '<tr>'
          for (const c of r) table += `<td>${inlineToHtml(c)}</td>`
          table += '</tr>'
        }
        table += '</tbody></table>'
        out.push(table)
        continue
      }
    }
    // paragraph — handle single newlines as <br> or separate?
    // keep single line breaks as <br> inside paragraph
    const withBreaks = block.split('\n').map(l => inlineToHtml(l.trim())).join('<br />')
    out.push(`<p>${withBreaks}</p>`)
  }

  let finalHtml = out.join('\n')
  // restore code blocks (they were already placeholders, already restored)
  // unescape the placeholder? already done
  // inline code inside code blocks is already escaped, fine
  return finalHtml
}

export function Markdown({ content, className, onCiteClick }: { content: string; className?: string; onCiteClick?: (sectionIndex: number) => void }) {
  const html = markdownToHtml(content)
  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const link = target.closest('a.cite-link') as HTMLAnchorElement | null
    if (!link || !onCiteClick) return
    const cite = link.getAttribute('data-cite') || link.getAttribute('href')?.replace('#cite-', '')
    const idx = cite ? parseInt(cite, 10) - 1 : NaN
    if (!Number.isFinite(idx) || idx < 0) return
    e.preventDefault()
    e.stopPropagation()
    onCiteClick(idx)
  }
  return createElement('div', {
    className: className ?? 'ai-markdown',
    dangerouslySetInnerHTML: { __html: html },
    onClick: onCiteClick ? handleClick : undefined,
  })
}
