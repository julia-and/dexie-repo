import { createRoot } from 'react-dom/client'
import { initDb } from './db'
import App from './App'

// Note: intentionally NOT using StrictMode so the bug reproduces cleanly.
// In StrictMode, React double-invokes the render body; useDocument's second
// invocation skips load() (doc === providerRef.current.doc), so the
// unregisterToken {} → undefined transition never occurs. The underlying
// issue (load called outside of an effect, so StrictMode's simulated unmount
// can fire an unmatched release) still exists but manifests differently.
initDb().then(() => {
  createRoot(document.getElementById('root')!).render(
    <App />
  )
})
