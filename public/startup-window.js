// Window buttons and a top edge to drag from the moment the window opens,
// before any of the interface has loaded. They sit in #root, so the
// interface's first render replaces them. Tauri itself handles the dragging.
(function () {
  var tauri = window.__TAURI_INTERNALS__
  var root = document.getElementById('root')
  if (!tauri || !root) return

  var bar = document.createElement('header')
  bar.className = 'startup-window'
  var drag = document.createElement('div')
  drag.className = 'startup-window-drag'
  drag.setAttribute('data-tauri-drag-region', '')
  bar.append(drag)
  root.append(bar)
  // macOS draws its own buttons.
  if (/Macintosh|Mac OS X/.test(navigator.userAgent)) return

  function ask(command) {
    return tauri.invoke('plugin:window|' + command, { label: 'main' })
      .catch(function (error) { console.error('[nubols] window control failed', error) })
  }
  function button(label, size, paths, press) {
    var element = document.createElement('button')
    element.type = 'button'
    element.addEventListener('click', press)
    draw(element, label, size, paths)
    bar.append(element)
    return element
  }
  function draw(element, label, size, paths) {
    var space = 'http://www.w3.org/2000/svg'
    var icon = document.createElementNS(space, 'svg')
    var attributes = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true }
    for (var name in attributes) icon.setAttribute(name, attributes[name])
    paths.forEach(function (d) {
      var path = document.createElementNS(space, 'path')
      path.setAttribute('d', d)
      icon.append(path)
    })
    element.setAttribute('aria-label', label)
    element.replaceChildren(icon)
  }

  button('Minimize window', 15, ['M5 12h14'], function () { ask('minimize') })
  var expand = ['M15 3h6v6', 'm21 3-7 7', 'm3 21 7-7', 'M9 21H3v-6']
  var size = button('Maximize window', 13, expand, function () { ask('toggle_maximize').then(showSize) })
  button('Close window', 16, ['M18 6 6 18', 'm6 6 12 12'], function () { ask('close') }).className = 'startup-window-close'

  function showSize() {
    return ask('is_maximized').then(function (maximized) {
      if (maximized) draw(size, 'Restore window', 13, ['m14 10 7-7', 'M20 10h-6V4', 'm3 21 7-7', 'M4 14h6v6'])
      else draw(size, 'Maximize window', 13, expand)
    })
  }
  showSize()
  // Double-clicking the top edge changes the size too.
  addEventListener('resize', function () { if (bar.isConnected) showSize() })
})()
