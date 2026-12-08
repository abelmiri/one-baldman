let requested = false

// Keep the full offline download off the title screen's critical path.
export function registerServiceWorker() {
  if (requested || !import.meta.env.PROD || !('serviceWorker' in navigator)) return
  requested = true
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(error => {
    requested = false
    console.warn('Offline game registration failed:', error)
  })
}
