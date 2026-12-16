import './review.css'

// Use capture so child icons, switches and keyboard activation share the same rule.
function blockWrite(event: Event) {
  if (!document.documentElement.dataset.review || !(event.target instanceof Element)) return
  if (!event.target.closest('[data-mes-write]')) return
  if (event instanceof KeyboardEvent && !['Enter', ' '].includes(event.key)) return
  event.preventDefault()
  event.stopImmediatePropagation()
}
for (const event of ['click', 'keydown', 'pointerdown', 'mousedown', 'drop', 'submit']) {
  document.addEventListener(event, blockWrite, true)
}
