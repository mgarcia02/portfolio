const EVENTS = ['pointermove', 'pointerdown', 'touchstart', 'wheel', 'keydown', 'scroll'] as const

/** Resolves the first time the visitor moves, touches, types or scrolls. */
export function firstInteraction(): Promise<void> {
  return new Promise((resolve) => {
    const listeners = new AbortController()
    const onEvent = (event: Event) => {
      // Layout refreshes also fire scroll events, but they leave the page at the top.
      if (event.type === 'scroll' && window.scrollY === 0) return
      listeners.abort()
      resolve()
    }
    EVENTS.forEach((name) => addEventListener(name, onEvent, { passive: true, signal: listeners.signal }))
  })
}
