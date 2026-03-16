/**
 * Reproduction of dexie-react-hooks `useDocument` double-release bug.
 *
 * Bug: useDocument calls DexieYProvider.load(doc) during render, and registers
 * a useEffect cleanup that calls DexieYProvider.release(doc). The effect's
 * dependency array is [doc, unregisterToken]. When `unregisterToken` changes
 * from {} → undefined on a subsequent re-render (triggered here by
 * setLoaded(true)), React runs the cleanup from the previous effect, calling
 * release(doc) without a matching load. This drops refCount to 0, and after
 * the 100ms grace period the Y.Doc is destroyed. Because the docCache removes
 * the destroyed doc, useLiveQuery fires again with a new Y.Doc instance, which
 * triggers useDocument to reload — and the cycle repeats every ~100ms forever.
 * The UI appears functional but all IndexedDB writes are permanently lost.
 *
 * See: https://github.com/dexie/dexie-react-hooks (bug report)
 */

import { useState, useEffect, useRef } from 'react'
import * as Y from 'yjs'
import { DexieYProvider } from 'y-dexie'
import { useLiveQuery, useDocument } from 'dexie-react-hooks'
import { db, DOC_ID, DOC_ID_FIXED } from './db'

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function ts() {
  return Date.now()
}

function useIdbWriteCount(docId: string) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const orig = IDBObjectStore.prototype.add
    function handler(this: IDBObjectStore, value: unknown, key?: IDBValidKey): IDBRequest {
      // y-dexie stores updates as { k: parentId, ... } in $docs.content_updates
      if (this.name === '$docs.content_updates' && (value as { k?: unknown })?.k === docId) {
        setCount((c) => c + 1)
      }
      return orig.call(this, value, key)
    }
    IDBObjectStore.prototype.add = handler as typeof orig
    return () => {
      IDBObjectStore.prototype.add = orig
    }
  }, [docId])
  return count
}

// ---------------------------------------------------------------------------
// BUGGY version — uses useDocument from dexie-react-hooks
// ---------------------------------------------------------------------------

function BuggyDocViewer({ id }: { id: string }) {
  const row = useLiveQuery(() => db.docs.get(id), [id])

  // useDocument loads the doc during render and registers a cleanup that
  // calls release. The effect deps include `unregisterToken`, so a re-render
  // where the doc hasn't changed (unregisterToken goes {} → undefined) will
  // run the cleanup without a matching load.
  const provider = useDocument(row?.content)
  const [loaded, setLoaded] = useState(false)
  const [events, setEvents] = useState<string[]>(['waiting for row…'])

  const log = (msg: string) =>
    setEvents((prev) => [...prev, `+${ts() - mountTime.current}ms  ${msg}`])
  const mountTime = useRef(ts())

  useEffect(() => {
    if (!provider) return
    log('provider ready, awaiting whenLoaded…')
    // This .then() resolves quickly when the doc already has data in IDB.
    // setLoaded(true) causes a re-render where unregisterToken becomes
    // undefined, triggering the extra cleanup → release → grace timer → destroy.
    provider.whenLoaded.then(() => {
      log('whenLoaded resolved → calling setLoaded(true) [re-render trigger]')
      setLoaded(true)
    })
  }, [provider]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!row?.content) return
    const doc = row.content
    doc.on('destroy', () => log('⚠️  Y.Doc DESTROYED (persistence lost!)'))
    return () => doc.off('destroy', () => {})
  }, [row?.content]) // eslint-disable-line react-hooks/exhaustive-deps

  const idbWrites = useIdbWriteCount(id)

  const handleType = () => {
    if (!row?.content) return
    row.content.getMap('data').set('key', Math.random())
    log(`nodesMap.set() called — IDB writes so far: ${idbWrites}`)
  }

  return (
    <Panel title="BUGGY — useDocument from dexie-react-hooks" color="#ffeaea">
      <p>
        <strong>Status:</strong> {loaded ? 'loaded ✓' : 'not loaded'}
      </p>
      <p>
        <strong>IDB writes to $docs.content_updates:</strong> {idbWrites}
      </p>
      <button onClick={handleType}>Write to Y.Doc</button>
      <EventLog events={events} />
      <p style={{ fontSize: 12, color: '#888' }}>
        Expected: doc destroyed ~100ms after mount, then immediately recreated
        in an infinite loop. IDB write count stays 0 throughout.
      </p>
    </Panel>
  )
}

// ---------------------------------------------------------------------------
// FIXED version — manages DexieYProvider lifecycle directly in useEffect
// ---------------------------------------------------------------------------

function FixedDocViewer({ id }: { id: string }) {
  const row = useLiveQuery(() => db.docs.get(id), [id])
  const doc = row?.content // stable Y.Doc reference from y-dexie's docCache
  const [loaded, setLoaded] = useState(false)
  const [events, setEvents] = useState<string[]>(['waiting for row…'])

  const log = (msg: string) =>
    setEvents((prev) => [...prev, `+${ts() - mountTime.current}ms  ${msg}`])
  const mountTime = useRef(ts())

  // Exactly one load per one release, keyed on `doc` identity.
  // The setLoaded(true) re-render does NOT change `doc`, so this effect
  // does not re-run and the release/load count stays balanced.
  useEffect(() => {
    if (!doc) return
    const provider = DexieYProvider.load(doc, { gracePeriod: 1000 })
    log('DexieYProvider.load called')
    let active = true
    provider.whenLoaded.then(() => {
      log('whenLoaded resolved → calling setLoaded(true) [re-render trigger]')
      if (active) setLoaded(true)
    })
    doc.on('destroy', () => log('⚠️  Y.Doc DESTROYED'))
    return () => {
      active = false
      setLoaded(false)
      DexieYProvider.release(doc)
      log('DexieYProvider.release called (cleanup)')
    }
  }, [doc]) // eslint-disable-line react-hooks/exhaustive-deps

  const idbWrites = useIdbWriteCount(id)

  const handleType = () => {
    if (!doc) return
    doc.getMap('data').set('key', Math.random())
    log(`nodesMap.set() called — IDB writes so far: ${idbWrites}`)
  }

  return (
    <Panel title="FIXED — DexieYProvider managed directly in useEffect" color="#eaffea">
      <p>
        <strong>Status:</strong> {loaded ? 'loaded ✓' : 'not loaded'}
      </p>
      <p>
        <strong>IDB writes to $docs.content_updates:</strong> {idbWrites}
      </p>
      <button onClick={handleType}>Write to Y.Doc</button>
      <EventLog events={events} />
      <p style={{ fontSize: 12, color: '#888' }}>
        Expected: doc survives indefinitely, IDB write count increments on each
        button press.
      </p>
    </Panel>
  )
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function Panel({
  title,
  color,
  children,
}: {
  title: string
  color: string
  children: React.ReactNode
}) {
  return (
    <div
      style={{
        background: color,
        border: '1px solid #ccc',
        borderRadius: 8,
        padding: 16,
        flex: 1,
        minWidth: 0,
        fontFamily: 'monospace',
      }}
    >
      <h2 style={{ fontSize: 14, marginTop: 0 }}>{title}</h2>
      {children}
    </div>
  )
}

function EventLog({ events }: { events: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [events])
  return (
    <div
      ref={ref}
      style={{
        background: '#111',
        color: '#eee',
        borderRadius: 4,
        padding: 8,
        fontSize: 11,
        height: 200,
        overflowY: 'auto',
        marginTop: 8,
      }}
    >
      {events.map((e, i) => (
        <div key={i}>{e}</div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export default function App() {
  return (
    <div style={{ fontFamily: 'sans-serif', padding: 24, maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 18 }}>
        dexie-react-hooks — <code>useDocument</code> double-release repro
      </h1>
      <p style={{ fontSize: 13, color: '#444', maxWidth: 800 }}>
        Both panels use the same Dexie table and the same pattern: a{' '}
        <code>useLiveQuery</code> to get the row, a provider to load the Y.Doc,
        and <code>setLoaded(true)</code> inside <code>provider.whenLoaded</code>
        . The only difference is how the provider lifecycle is managed.{' '}
        <strong>
          Reload the page (with existing data in IDB) to see the bug trigger.
        </strong>{' '}
        The buggy panel enters an infinite destroy/reload loop. "Write to Y.Doc"
        in the buggy panel logs "IDB writes so far: 0" every time; the fixed
        panel increments on each press. Note: run without React{' '}
        <code>StrictMode</code> to see the cleanest signal.
      </p>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <BuggyDocViewer id={DOC_ID} />
        <FixedDocViewer id={DOC_ID_FIXED} />
      </div>
    </div>
  )
}
