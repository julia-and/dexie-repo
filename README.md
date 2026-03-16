# dexie-react-hooks `useDocument` double-release bug

Minimal reproduction of a bug in `dexie-react-hooks@4.2.0` where `useDocument`
triggers an **infinite destroy/reload loop** on Y.Docs, permanently disabling
IndexedDB persistence.

## Bug summary

`useDocument` calls `DexieYProvider.load(doc)` inside the render body and
registers a `useEffect` cleanup that calls `DexieYProvider.release(doc)`. The
effect's dependency array is `[doc, unregisterToken]`.

When `unregisterToken` transitions from `{}` (set during first render) to
`undefined` (skipped on re-render when `doc === providerRef.current.doc`), React
runs the cleanup from the previous effect — calling `release(doc)` without a
matching `load`. This drops `refCount` to 0.

After the 100ms grace period `doc.destroy()` fires. Because y-dexie's
`docCache` removes destroyed docs, `useLiveQuery` fires again with a **new**
`Y.Doc` instance, which causes `useDocument` to reload — and the cycle repeats
**every ~100ms forever**.

The UI appears functional but all IndexedDB writes are silently dropped.

## Trigger condition

The bug requires data to already exist in IndexedDB (second page load). On
first load, `provider.whenLoaded` resolves slowly (IDB empty → no updates to
apply) and the timing may not trigger the re-render that changes
`unregisterToken`. On reload, `whenLoaded` resolves within ~10ms, triggering
the re-render immediately.

## Reproduction steps

```bash
npm install
npm run dev
```

1. Open `http://localhost:5200/`
2. Wait for both panels to show "loaded ✓" (seeds IDB on first load)
3. **Hard-reload** the page
4. Watch the BUGGY panel — `⚠️ Y.Doc DESTROYED (persistence lost!)` appears
   every ~100ms in an infinite loop
5. Click "Write to Y.Doc" in both panels:
   - BUGGY: logs "IDB writes so far: **0**" every time
   - FIXED: logs "IDB writes so far: **1**", **2**, **3**… incrementing correctly

## Packages

| Package | Version |
|---|---|
| dexie | ^4.3.0 |
| dexie-react-hooks | ^4.2.0 |
| y-dexie | ^4.2.2 |
| yjs | latest |
| react | 19 |

## Workaround

Replace `useDocument` with a direct `DexieYProvider` lifecycle managed in
`useEffect` with `[doc]` as the dependency:

```tsx
const doc = row?.content  // stable Y.Doc reference from y-dexie's docCache

useEffect(() => {
  if (!doc) { setLoaded(false); return }
  const provider = DexieYProvider.load(doc, { gracePeriod: 1000 })
  let active = true
  provider.whenLoaded.then(() => { if (active) setLoaded(true) })
  return () => {
    active = false
    setLoaded(false)
    DexieYProvider.release(doc)
  }
}, [doc])
```

Because `doc` identity is stable across re-renders (y-dexie's docCache returns
the same `Y.Doc` instance for the same row), `setLoaded(true)` re-renders do
not re-run this effect. Load/release calls stay balanced.

## Root cause

`useDocument` calls `DexieYProvider.load` in the **render body** rather than
inside a `useEffect`. This means:

1. There is no React-managed cleanup that mirrors the load — the release only
   happens via the `useEffect` cleanup.
2. The `unregisterToken` value (used as an effect dep) is `Object.create(null)`
   on first render but `undefined` on subsequent renders where
   `doc === providerRef.current.doc`. This spurious dep change triggers cleanup
   without a new load.

**Suggested fix**: Move `DexieYProvider.load` into the `useEffect` body, keyed
only on `[doc]`, so React's cleanup/re-run lifecycle guarantees load/release
symmetry.
