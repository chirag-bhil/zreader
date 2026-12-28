import { readFileSync, renameSync, writeFileSync } from 'node:fs'

// zreader patch for foliate-js. Run `node scripts/patch-foliate.mjs` after
// pnpm install to re-apply.
//   paginator.js — the View methods (scrolled/columnize/setImageSize/expand)
//     read this.document (iframe.contentDocument) unguarded: a settings
//     restyle racing a page turn or book switch hits a detached iframe and
//     crashes with 'this.document is null'. A torn-down section can also keep
//     its document while losing its body, which crashes setImageSize
//     (doc.body.querySelectorAll) and #afterScroll's visible-range walk
//     (createTreeWalker on a null root). Plus the page-turn animation.
//   epub.js — a spine item that is not HTML content (an NCX or image listed
//     in a malformed EPUB2 spine) breaks both whole-book search and reading.
const PAGINATOR = 'node_modules/foliate-js/paginator.js'
const EPUB = 'node_modules/foliate-js/epub.js'
const pristine = new Map([
  [PAGINATOR, readFileSync(PAGINATOR, 'utf8')],
  [EPUB, readFileSync(EPUB, 'utf8')],
])
const out = new Map(pristine)

const PATCH = '// zreader patch: a section iframe can be mid-teardown (settings\n        // restyle racing a page turn) — never touch a null document'

const edits = [
  ['scrolled', [
    '    scrolled({ margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        const doc = this.document',
    '    scrolled({ margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        if (!this.document) return\n        const doc = this.document',
  ], '    scrolled({ margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        if (!this.document) return'],
  ['columnize', [
    '    columnize({ width, height, margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        this.#size = vertical ? height : width\n\n        const doc = this.document',
    '    columnize({ width, height, margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        this.#size = vertical ? height : width\n\n        // zreader patch: see scrolled()\n        if (!this.document) return\n        const doc = this.document',
  ], '    columnize({ width, height, margin, gap, columnWidth }) {\n        const vertical = this.#vertical\n        this.#size = vertical ? height : width\n\n        // zreader patch: see scrolled()\n        if (!this.document) return'],
  ['setImageSize', [
    '    setImageSize() {\n        const { width, height, margin } = this.#layout\n        const vertical = this.#vertical\n        const doc = this.document',
    '    setImageSize() {\n        const { width, height, margin } = this.#layout\n        const vertical = this.#vertical\n        // zreader patch: a section document mid-teardown can still exist while\n        // its body (or view) is already gone — doc.body.querySelectorAll on a\n        // null body is the this.document crash one level deeper\n        const doc = this.document\n        if (!doc?.body || !doc.defaultView) return',
  ], 'setImageSize() {\n        const { width, height, margin } = this.#layout\n        const vertical = this.#vertical\n        // zreader patch'],
  ['expand', [
    '    expand() {\n        const { documentElement } = this.document',
    '    expand() {\n        // zreader patch: see scrolled()\n        if (!this.document) return\n        const { documentElement } = this.document',
  ], '    expand() {\n        // zreader patch: see scrolled()'],
  ['afterScroll', [
    '    #afterScroll(reason) {\n        const range = this.#getVisibleRange()',
    '    #afterScroll(reason) {\n        // zreader patch: a section mid-teardown keeps its document but loses\n        // its body, so the visible-range walk throws (createTreeWalker(null)).\n        // Skipping the relocation is the only safe option here — fabricating\n        // an empty range would hand the CFI builder a Document node, whose\n        // parentNode is null and cannot be indexed.\n        if (!this.#view?.document?.body) return\n        const range = this.#getVisibleRange()',
  ], '    #afterScroll(reason) {\n        // zreader patch'],
  ['setStylesImportant', [
    'const setStylesImportant = (el, styles) => {\n    const { style } = el',
    'const setStylesImportant = (el, styles) => {\n    // zreader patch: a section iframe mid-teardown can present a blank\n    // document whose documentElement is null — never destructure it\n    if (!el) return\n    const { style } = el',
  ], '// zreader patch: a section iframe mid-teardown can present a blank'],
  // layered page-turn animation (slide / curl), ported from Readest's
  // paginator (readest#555): the View Transitions API rasterizes the
  // outgoing page into a snapshot that animates over the live, stationary
  // incoming page. Covers every turn path — taps, keys, and the TTS
  // word-follow page turn — since they all funnel into #scrollTo
  ['turnVTModule', [
    'export class Paginator extends HTMLElement {',
    `// zreader patch: page-turn animation support. The ::view-transition
// pseudo tree attaches to the document root — the choreography must live
// in a document-level stylesheet, not the paginator's shadow root.
const TURN_VT_CLASSES = [
    'foliate-vt', 'foliate-vt-slide', 'foliate-vt-curl',
    'foliate-vt-flip', 'foliate-vt-fade',
    'foliate-vt-forward', 'foliate-vt-backward',
    'foliate-vt-left', 'foliate-vt-right',
    'foliate-vt-eat-left', 'foliate-vt-eat-right',
]

const injectTurnVTStyles = () => {
    const id = 'zreader-turn-vt-styles'
    if (document.getElementById(id)) return
    const style = document.createElement('style')
    style.id = id
    style.textContent = \`
    .foliate-vt::view-transition { pointer-events: none; }
    .foliate-vt::view-transition-old(root),
    .foliate-vt::view-transition-new(root) { animation: none; }
    /* the turn layers must OCCLUDE, not blend — the UA pairs old/new with
       mix-blend-mode: plus-lighter for its default cross-fade, which turns
       the still page ghostly under a moving page; back both layers with
       the page colour since book backgrounds can be transparent */
    .foliate-vt::view-transition-old(foliate-turn),
    .foliate-vt::view-transition-new(foliate-turn) {
        animation: none;
        background: var(--foliate-vt-bg, Canvas);
        mix-blend-mode: normal;
    }
    /* Slide: the moving page travels over the still page with a soft edge
       shadow, like the Apple Books slide. Forward moves the outgoing
       snapshot out on top; backward brings the incoming snapshot in over
       the still outgoing page. */
    .foliate-vt-slide.foliate-vt-forward::view-transition-old(foliate-turn) {
        z-index: 1;
        animation: foliate-turn-slide-out 300ms cubic-bezier(0.25, 0.46, 0.45, 0.94) both;
        box-shadow: 0 0 24px rgba(0, 0, 0, 0.35);
    }
    .foliate-vt-slide.foliate-vt-forward.foliate-vt-right::view-transition-old(foliate-turn) {
        animation-name: foliate-turn-slide-out-reverse;
    }
    .foliate-vt-slide.foliate-vt-backward::view-transition-new(foliate-turn) {
        animation: foliate-turn-slide-in 300ms cubic-bezier(0.25, 0.46, 0.45, 0.94) both;
        box-shadow: 0 0 24px rgba(0, 0, 0, 0.35);
    }
    .foliate-vt-slide.foliate-vt-backward.foliate-vt-right::view-transition-new(foliate-turn) {
        animation-name: foliate-turn-slide-in-reverse;
    }
    @keyframes foliate-turn-slide-out { to { transform: translateX(-100%); } }
    @keyframes foliate-turn-slide-out-reverse { to { transform: translateX(100%); } }
    @keyframes foliate-turn-slide-in { from { transform: translateX(-100%); } }
    @keyframes foliate-turn-slide-in-reverse { from { transform: translateX(100%); } }
    /* Curl: a curved fold line travels across the page, peeling it off the
       still page underneath like the Kindle curl. The fold is a transparent
       disc growing out of the corner a reader lifts, slid across the OLD
       snapshot via an animated gradient stop (registered custom property);
       a flat snapshot cannot mesh-bend like a native curl — this is the
       closest two-layer approximation. */
    @property --foliate-fold {
        syntax: '<percentage>';
        inherits: false;
        initial-value: 0%;
    }
    .foliate-vt-curl.foliate-vt-eat-right::view-transition-old(foliate-turn) {
        z-index: 1;
        -webkit-mask-image: radial-gradient(circle at 108% 108%, transparent calc(var(--foliate-fold) - 6%), black var(--foliate-fold));
        mask-image: radial-gradient(circle at 108% 108%, transparent calc(var(--foliate-fold) - 6%), black var(--foliate-fold));
        animation: foliate-turn-curl-fold 450ms cubic-bezier(0.3, 0.1, 0.4, 1) both;
    }
    .foliate-vt-curl.foliate-vt-eat-left::view-transition-old(foliate-turn) {
        z-index: 1;
        -webkit-mask-image: radial-gradient(circle at -8% 108%, transparent calc(var(--foliate-fold) - 6%), black var(--foliate-fold));
        mask-image: radial-gradient(circle at -8% 108%, transparent calc(var(--foliate-fold) - 6%), black var(--foliate-fold));
        animation: foliate-turn-curl-fold 450ms cubic-bezier(0.3, 0.1, 0.4, 1) both;
    }
    .foliate-vt-curl::view-transition-new(foliate-turn) { animation: none; }
    @keyframes foliate-turn-curl-fold {
        from { --foliate-fold: 0%; }
        to { --foliate-fold: 118%; }
    }
    /* Flip: a hard page flip like iBooks on the iPad — the page swings up
       around the spine on a 3D axis and lands on the other side. Forward
       lifts the old snapshot off around the spine edge; backward swings the
       incoming snapshot down onto the page. The page disappears edge-on
       (backface hidden) instead of showing mirrored content. */
    .foliate-vt-flip.foliate-vt-forward::view-transition-old(foliate-turn) {
        z-index: 1;
        backface-visibility: hidden;
        box-shadow: 0 0 32px rgba(0, 0, 0, 0.3);
    }
    .foliate-vt-flip.foliate-vt-forward.foliate-vt-left::view-transition-old(foliate-turn) {
        transform-origin: left center;
        animation: foliate-turn-flip-away 480ms cubic-bezier(0.45, 0.05, 0.55, 0.95) both;
    }
    .foliate-vt-flip.foliate-vt-forward.foliate-vt-right::view-transition-old(foliate-turn) {
        transform-origin: right center;
        animation: foliate-turn-flip-away-reverse 480ms cubic-bezier(0.45, 0.05, 0.55, 0.95) both;
    }
    .foliate-vt-flip.foliate-vt-backward::view-transition-new(foliate-turn) {
        z-index: 1;
        backface-visibility: hidden;
        box-shadow: 0 0 32px rgba(0, 0, 0, 0.3);
    }
    .foliate-vt-flip.foliate-vt-backward.foliate-vt-left::view-transition-new(foliate-turn) {
        transform-origin: right center;
        animation: foliate-turn-flip-land 480ms cubic-bezier(0.45, 0.05, 0.55, 0.95) both;
    }
    .foliate-vt-flip.foliate-vt-backward.foliate-vt-right::view-transition-new(foliate-turn) {
        transform-origin: left center;
        animation: foliate-turn-flip-land-reverse 480ms cubic-bezier(0.45, 0.05, 0.55, 0.95) both;
    }
    @keyframes foliate-turn-flip-away {
        to { transform: perspective(1500px) rotateY(92deg); opacity: 0.85; }
    }
    @keyframes foliate-turn-flip-away-reverse {
        to { transform: perspective(1500px) rotateY(-92deg); opacity: 0.85; }
    }
    @keyframes foliate-turn-flip-land {
        from { transform: perspective(1500px) rotateY(92deg); opacity: 0.85; }
    }
    @keyframes foliate-turn-flip-land-reverse {
        from { transform: perspective(1500px) rotateY(-92deg); opacity: 0.85; }
    }
    /* Fade: a quiet cross-fade for readers who want motion without drama. */
    .foliate-vt-fade::view-transition-old(foliate-turn) {
        animation: foliate-turn-fade-out 240ms ease both;
    }
    .foliate-vt-fade::view-transition-new(foliate-turn) {
        animation: foliate-turn-fade-in 240ms ease both;
    }
    @keyframes foliate-turn-fade-out { to { opacity: 0; } }
    @keyframes foliate-turn-fade-in { from { opacity: 0; } }
    \`
    document.head.append(style)
}

export class Paginator extends HTMLElement {`,
  ], 'zreader patch: page-turn animation support'],
  ['turnVTMethods', [
    '    async #scrollTo(offset, reason, smooth) {\n        const { size } = this\n        if (this.containerPosition === offset) {',
    `    #vtActive = false
    #vtNamed = null

    // the layered styles only apply to real page turns in paginated mode,
    // on engines with the View Transitions API, and only when the user
    // hasn't asked the OS for reduced motion
    #vtTurnStyle() {
        const style = this.getAttribute('turn-style')
        if ((style !== 'slide' && style !== 'curl' && style !== 'flip' && style !== 'fade')
            || this.scrolled) return null
        if (typeof document.startViewTransition !== 'function') return null
        try {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null
        } catch { /* very old engines */ }
        return style
    }

    #vtTurnSetup(style, forward) {
        injectTurnVTStyles()
        const side = this.#rtl ? 'right' : 'left'
        // the curl consumes the old page from the outer edge going forward,
        // from the spine going backward
        const eatSide = (forward !== this.#rtl) ? 'right' : 'left'
        const html = document.documentElement
        html.classList.remove(...TURN_VT_CLASSES)
        html.classList.add('foliate-vt', \`foliate-vt-\${style}\`,
            forward ? 'foliate-vt-forward' : 'foliate-vt-backward',
            \`foliate-vt-\${side}\`, \`foliate-vt-eat-\${eatSide}\`)
        // name the outermost host — the paginator lives inside closed shadow
        // roots, and the snapshot layers attach to the named element's box
        let named = this
        while (named.getRootNode() instanceof ShadowRoot) named = named.getRootNode().host
        named.style.viewTransitionName = 'foliate-turn'
        this.#vtNamed = named
        // back the layers with the page colour so transparent book
        // backgrounds don't blend the two pages together — a transparent
        // html/body colour (alpha < 1) would ghost the moving page, so
        // only accept opaque colours before falling back to Canvas
        const doc = this.#view?.document
        const pickBg = el => {
            if (!el) return ''
            const c = doc.defaultView.getComputedStyle(el).backgroundColor
            const m = c.match(/^rgba?\(([^)]+)\)$/)
            if (m) {
                const parts = m[1].split(/[,,\s/]+/).filter(Boolean)
                const a = parts.length > 3 ? Number(parts[3]) : 1
                if (Number.isFinite(a) && a < 1) return ''
            }
            return c
        }
        const bg = pickBg(doc?.documentElement) || pickBg(doc?.body) || 'Canvas'
        html.style.setProperty('--foliate-vt-bg', bg)
    }

    #vtTurnCleanup() {
        document.documentElement.classList.remove(...TURN_VT_CLASSES)
        if (this.#vtNamed) {
            this.#vtNamed.style.removeProperty('view-transition-name')
            this.#vtNamed = null
        }
    }

    // turn the page inside a View Transitions capture: the live content
    // jumps to the destination inside the callback, then the rasterized
    // outgoing page animates on top of it (slide) or peels away (curl)
    async #viewTransitionTurn(offset, reason, style) {
        if (this.#vtActive) return
        this.#vtActive = true
        const { size } = this
        const startPosition = this.containerPosition
        const forward = Math.abs(offset) > Math.abs(startPosition)
        this.#vtTurnSetup(style, forward)
        const transition = document.startViewTransition(() => {
            this.containerPosition = offset
        })
        try {
            await transition.finished
        } catch { /* skipped or interrupted */ }
        this.#vtTurnCleanup()
        this.#vtActive = false
        // re-assert the destination like the animated path does at its end
        this.containerPosition = offset
        this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
        this.#afterScroll(reason)
    }

    async #scrollTo(offset, reason, smooth) {
        const { size } = this
        if (this.containerPosition === offset) {`,
  ], '#vtActive = false'],
  ['turnVTBranch', [
    "        // FIXME: vertical-rl only, not -lr\n        if (this.scrolled && this.#vertical) offset = -offset\n        if ((reason === 'snap' || smooth) && this.hasAttribute('animated')) return animate(",
    `        // FIXME: vertical-rl only, not -lr
        if (this.scrolled && this.#vertical) offset = -offset
        // zreader patch: layered page-turn animation for real page changes
        // ('page' = taps/keys, 'navigation' = TTS word-follow and jumps,
        // 'snap' = drag release) — sub-page settles stay plain scrolls
        const vtStyle = this.#vtTurnStyle()
        const isTurn = Math.abs(offset - this.containerPosition) > size / 2
            && (reason === 'page' || reason === 'navigation' || reason === 'snap')
        if (vtStyle && isTurn) return this.#viewTransitionTurn(offset, reason, vtStyle)
        // engines without the View Transitions API still get a smooth push
        // turn — the client sets 'animated' whenever a turn style is chosen
        if (isTurn && this.hasAttribute('animated')) return animate(
            this.containerPosition, offset, 300, easeOutQuad,
            x => this.containerPosition = x,
        ).then(() => {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
        })
        if ((reason === 'snap' || smooth) && this.hasAttribute('animated')) return animate(`,
  ], '// zreader patch: layered page-turn animation for real page changes'],
  ['themeBackgroundRefresh', [
    `        // NOTE: needs \`requestAnimationFrame\` in Chromium
        requestAnimationFrame(() => {
            this.#replaceBackground(this.#view.docBackground, this.columnCount)
        })`,
    `        // NOTE: needs \`requestAnimationFrame\` in Chromium
        requestAnimationFrame(() => {
            // zreader patch: View.load snapshots the book background before
            // ReaderView injects the user's theme and texture stylesheet. The
            // body is then hidden, so refreshing only the CSS leaves the old
            // book background painted by the paginator. Temporarily remove
            // Foliate's inline hide, read the now-computed zreader background,
            // then copy it into the paginator's page layer.
            const view = this.#view
            const doc = view?.document
            const body = doc?.body
            const inlineBackground = body?.style.getPropertyValue('background') ?? ''
            if (body && inlineBackground === 'none') body.style.removeProperty('background')
            const background = doc ? getBackground(doc) : view?.docBackground
            if (body && inlineBackground === 'none') body.style.setProperty('background', 'none')
            if (view && background) view.docBackground = background
            this.#replaceBackground(background, this.columnCount)
        })`,
  ], '// zreader patch: View.load snapshots the book background'],
  ['pageMaterialStyleLayer', [
    `                    const $style = doc.createElement('style')
                    doc.head.append($style)
                    this.#styleMap.set(doc, [$styleBefore, $style])`,
    `                    const $style = doc.createElement('style')
                    doc.head.append($style)
                    const $materialStyle = doc.createElement('style')
                    doc.head.append($materialStyle)
                    this.#styleMap.set(doc, [$styleBefore, $style, $materialStyle])`,
  ], 'this.#styleMap.set(doc, [$styleBefore, $style, $materialStyle])'],
  ['setPageMaterial', [
    `    focusView() {
        this.#view.document.defaultView.focus()
    }`,
    `    setPageMaterial(styles) {
        const view = this.#view
        const doc = view?.document
        const materialStyle = this.#styleMap.get(doc)?.[2]
        if (!doc?.body || !materialStyle) return
        materialStyle.textContent = styles
        requestAnimationFrame(() => {
            if (this.#view !== view || !doc.body) return
            const body = doc.body
            const inlineBackground = body.style.getPropertyValue('background')
            if (inlineBackground === 'none') body.style.removeProperty('background')
            const background = getBackground(doc)
            if (inlineBackground === 'none') body.style.setProperty('background', 'none')
            if (background) view.docBackground = background
            this.#replaceBackground(background, this.columnCount)
        })
    }
    focusView() {
        this.#view.document.defaultView.focus()
    }`,
  ], '    setPageMaterial(styles) {'],
  ['pageMaterialLayer', [
    `        const htmlStyle = doc.defaultView.getComputedStyle(doc.documentElement)
        const themeBgColor = htmlStyle.getPropertyValue('--theme-bg-color')
        if (background && themeBgColor) {
            const parsedBackground = background.split(/\\s(?=(?:url|rgb|hsl|#[0-9a-fA-F]{3,6}))/)
            parsedBackground[0] = themeBgColor
            background = parsedBackground.join(' ')
        }
        if (/cover.*fixed|fixed.*cover/.test(background)) {
            background = background.replace('cover', 'auto 100%').replace('fixed', '')
        }
        this.#background.innerHTML = ''
        this.#background.style.display = 'grid'
        this.#background.style.gridTemplateColumns = \`repeat(\${columnCount}, 1fr)\`
        for (let i = 0; i < columnCount; i++) {
            const column = document.createElement('div')
            column.style.background = background
            column.style.width = '100%'
            column.style.height = '100%'
            this.#background.appendChild(column)
        }`,
    `        const htmlStyle = doc.defaultView.getComputedStyle(doc.documentElement)
        // zreader patch: copy material blend mode and page depth
        const bodyStyle = doc.defaultView.getComputedStyle(doc.body)
        const themeBgColor = htmlStyle.getPropertyValue('--theme-bg-color')
        const blendMode = bodyStyle.backgroundBlendMode || 'normal'
        const depth = Math.max(0, Math.min(0.7, parseFloat(htmlStyle.getPropertyValue('--zreader-page-depth')) / 100 || 0))
        const edge = htmlStyle.getPropertyValue('--zreader-page-edge').trim() || 'transparent'
        if (background && themeBgColor) {
            const parsedBackground = background.split(/\\s(?=(?:url|rgb|hsl|#[0-9a-fA-F]{3,6}))/)
            parsedBackground[0] = themeBgColor
            background = parsedBackground.join(' ')
        }
        if (/cover.*fixed|fixed.*cover/.test(background)) {
            background = background.replace('cover', 'auto 100%').replace('fixed', '')
        }
        this.#background.innerHTML = ''
        this.#background.style.display = 'grid'
        this.#background.style.gridTemplateColumns = \`repeat(\${columnCount}, 1fr)\`
        for (let i = 0; i < columnCount; i++) {
            const column = document.createElement('div')
            column.style.background = background
            column.style.backgroundBlendMode = blendMode
            column.style.border = \`1px solid \${edge}\`
            column.style.borderRadius = depth ? '3px' : '1px'
            column.style.boxShadow = depth
                ? \`0 1px 3px rgba(0, 0, 0, \${(depth * 0.22).toFixed(3)}), 0 12px 28px rgba(0, 0, 0, \${(depth * 0.3).toFixed(3)})\`
                : 'none'
            column.style.width = '100%'
            column.style.height = '100%'
            this.#background.appendChild(column)
        }`,
  ], '// zreader patch: copy material blend mode and page depth'],
  // A malformed EPUB2 can put a non-HTML item (usually the NCX) in the
  // spine. foliate then hands that item's manifest media type to two places
  // that can't take it: the section iframe's blob URL (an XML or image
  // document has no <body>, so the paginator's load handler throws before
  // its promise resolves and reading hangs on that section forever) and
  // DOMParser.parseFromString (whose SupportedType enum rejects it, which
  // aborts whole-book search at that section). Swap such items for an
  // HTML-typed copy at section build time; the manifest entry stays as the
  // book declared it.
  ['spineSectionType', [
    '            if (!item) {\n                console.warn(`Could not find item with ID "${idref}" in manifest`)\n                return null\n            }\n            return {\n                id: item.href,\n                load: () => this.#loader.loadItem(item),\n                unload: () => this.#loader.unloadItem(item),\n                createDocument: () => this.loadDocument(item),',
    '            if (!item) {\n                console.warn(`Could not find item with ID "${idref}" in manifest`)\n                return null\n            }\n            // zreader patch: a spine item is supposed to be HTML content, but\n            // broken EPUB2s list the NCX (or an image) there — render such an\n            // item as HTML instead; see scripts/patch-foliate.mjs\n            const sectionItem = [MIME.XHTML, MIME.HTML, MIME.SVG, MIME.XML,\n                \'text/xml\'].includes(item.mediaType)\n                ? item : { ...item, mediaType: MIME.HTML }\n            return {\n                id: item.href,\n                load: () => this.#loader.loadItem(sectionItem),\n                unload: () => this.#loader.unloadItem(sectionItem),\n                createDocument: () => this.loadDocument(sectionItem),',
  ], 'zreader patch: a spine item is supposed to be HTML content', EPUB],
  // #scrollBounds is only written at anchor points (#scrollTo), so a
  // programmatic scrollBy (the auto-scroll loop, touch panning) clamps
  // against a stale position and stalls after roughly one viewport of a
  // long scrolled section — the reported "auto-scroll stops mid-chapter".
  // Scrolled mode has no page snapping to respect, so there it clamps
  // directly against the live content range; paginated keeps its original
  // bounds math untouched.
  ['scrollByScrolledLiveClamp', [
    `    scrollBy(dx, dy) {
        const delta = this.#vertical ? dy : dx
        const [offset, a, b] = this.#scrollBounds
        const rtl = this.#rtl
        const min = rtl ? offset - b : offset - a
        const max = rtl ? offset + a : offset + b
        this.containerPosition = Math.max(min, Math.min(max,
            this.containerPosition + delta))
    }`,
    `    scrollBy(dx, dy) {
        const delta = this.#vertical ? dy : dx
        // zreader patch: clamp scrolled-mode scrollBy against the live
        // content range, not the stale #scrollBounds anchor
        if (this.scrolled) {
            const { size, viewSize } = this
            const over = Math.max(0, viewSize - size)
            const pos = this.containerPosition + delta
            this.containerPosition = this.#rtl
                ? Math.min(0, Math.max(-over, pos))
                : Math.max(0, Math.min(over, pos))
            return
        }
        const [offset, a, b] = this.#scrollBounds
        const rtl = this.#rtl
        const min = rtl ? offset - b : offset - a
        const max = rtl ? offset + a : offset + b
        this.containerPosition = Math.max(min, Math.min(max,
            this.containerPosition + delta))
    }`,
  ], 'zreader patch: clamp scrolled-mode scrollBy'],
]

let applied = 0
for (const [name, [from, to], marker, file = PAGINATOR] of edits) {
  const src = out.get(file)
  // already patched (idempotent re-run)
  if (marker && src.includes(marker)) { applied++; continue }
  if (src.includes(from)) {
    out.set(file, src.replace(from, to))
    applied++
  } else {
    console.warn(`[patch-foliate] pattern not found: ${name}`)
  }
}
// write via temp + rename: pnpm links node_modules files into its global
// store by hardlink, so in-place writes would silently mutate the store
// copy (and survive as "pre-patched" on future installs)
for (const [file, src] of out) {
  if (src === pristine.get(file)) continue
  writeFileSync(`${file}.tmp`, src)
  renameSync(`${file}.tmp`, file)
}
console.log(`[patch-foliate] ${applied}/13 patches applied (${PAGINATOR}, ${EPUB})`)
console.log('[patch-foliate] NOTE: restart the vite dev server with --force (or delete node_modules/.vite) so the pre-bundled dep cache picks up the patched file')
