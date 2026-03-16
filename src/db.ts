import Dexie, { EntityTable } from 'dexie'
import yDexie from 'y-dexie'
import * as Y from 'yjs'

interface DocRow {
  id: string
  content: Y.Doc
}

class AppDB extends Dexie {
  docs!: EntityTable<DocRow, 'id'>

  constructor() {
    super('ReproApp', { addons: [yDexie] })
    this.version(1).stores({
      docs: 'id, content: Y.Doc',
    })
  }
}

export const db = new AppDB()

export const DOC_ID = 'test-doc'

export const DOC_ID_FIXED = 'test-doc-fixed'

export async function initDb() {
  // Ensure both doc rows exist so useLiveQuery resolves immediately on next load
  for (const id of [DOC_ID, DOC_ID_FIXED]) {
    if (!(await db.docs.get(id))) {
      await db.docs.add({ id } as any)
    }
  }
}
