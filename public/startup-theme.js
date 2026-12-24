// Runs before anything is drawn, so the window never shows white while the
// interface loads. A file of its own: the app's content policy blocks inline
// scripts. The key and colours are those of the shared UI's theme.
(function () {
  var choice = null
  try { choice = localStorage.getItem('nubols-color-mode') } catch { /* storage denied: dark */ }
  var light = choice === 'light' || (choice === 'system' && !matchMedia('(prefers-color-scheme: dark)').matches)
  var page = document.documentElement
  page.dataset.theme = light ? 'light' : 'dark'
  page.style.colorScheme = light ? 'light' : 'dark'
  page.style.backgroundColor = light ? '#f5f5f5' : '#080808'
})()
