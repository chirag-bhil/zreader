// Pre-paint theme resolution. Kept as an external script (not inline) because
// the served CSP is `script-src 'self'` and blocks inline scripts — the dark
// flash it was written to prevent came back in production. The static :root is
// a dark palette, so read the same settings blob the app uses (leniently —
// any problem falls back to the defaults) and set data-theme + color-scheme
// before the first paint.
try {
  var s = JSON.parse(localStorage.getItem('zreader.settings') || '{}')
  var theme = typeof s.theme === 'string' && s.theme ? s.theme : 'sepia'
  var mode = s.themeMode === 'light' || s.themeMode === 'dark' ? s.themeMode
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  document.documentElement.dataset.theme = theme + '-' + mode
  var meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', mode)
} catch (e) { /* defaults apply */ }
