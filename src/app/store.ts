// Keeps the last session in the browser, so closing the window never loses work.
import type { ModelFile, ProjectState, PropFiles } from '../core/project'

const open = (): Promise<IDBDatabase> => new Promise((done, fail) => {
  const r = indexedDB.open('neko-animation', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('last')
  r.onsuccess = () => done(r.result)
  r.onerror = () => fail(r.error)
})

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((done, fail) => {
      const t = db.transaction('last', mode)
      const r = fn(t.objectStore('last'))
      t.oncomplete = () => done(r.result)
      t.onerror = () => fail(t.error)
      t.onabort = () => fail(t.error)
    })
  } finally {
    db.close()
  }
}

/** The model and its animation are saved together, so one can never be paired with the wrong other. Files of props and skin weights can be big and rarely change. */
let kept: { files?: PropFiles; skin?: ProjectState['skin'] } = {}
export async function keepModel(model: ModelFile, state: ProjectState, files: PropFiles): Promise<void> {
  const { skin, ...rest } = state
  await run('readwrite', (s) => {
    s.put(files, 'props')
    s.put(skin, 'skin')
    s.put(model, 'model')
    return s.put(rest, 'state')
  })
  kept = { files, ...(skin ? { skin } : {}) }
}
export async function keepState(state: ProjectState, files: PropFiles): Promise<void> {
  const { skin, ...rest } = state
  await run('readwrite', (s) => {
    if (files !== kept.files) s.put(files, 'props')
    if (skin !== kept.skin) s.put(skin, 'skin')
    return s.put(rest, 'state')
  })
  kept = { files, ...(skin ? { skin } : {}) }
}
export async function lastSession(): Promise<{ model: ModelFile; state: unknown; files: PropFiles } | undefined> {
  const model = await run<ModelFile | undefined>('readonly', (s) => s.get('model') as IDBRequest<ModelFile | undefined>)
  const state = await run<unknown>('readonly', (s) => s.get('state') as IDBRequest<unknown>)
  const files = await run<PropFiles | undefined>('readonly', (s) => s.get('props') as IDBRequest<PropFiles | undefined>)
  const skin = await run<unknown>('readonly', (s) => s.get('skin') as IDBRequest<unknown>)
  return model && state ? { model, state: { ...state, skin }, files: files ?? new Map() } : undefined
}
export const forget = (): Promise<unknown> => run('readwrite', (s) => s.clear())
