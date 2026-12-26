// Keeps the last session in the browser, so closing the window never loses work.
import type { ModelFile, ProjectState } from '../core/project'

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

/** The model and its animation are saved together, so one can never be paired with the wrong other. */
export async function keepModel(model: ModelFile, state: ProjectState): Promise<void> {
  await run('readwrite', (s) => {
    s.put(model, 'model')
    return s.put(state, 'state')
  })
}
export const keepState = (state: ProjectState): Promise<unknown> => run('readwrite', (s) => s.put(state, 'state'))
export async function lastSession(): Promise<{ model: ModelFile; state: unknown } | undefined> {
  const model = await run<ModelFile | undefined>('readonly', (s) => s.get('model') as IDBRequest<ModelFile | undefined>)
  const state = await run<unknown>('readonly', (s) => s.get('state') as IDBRequest<unknown>)
  return model && state ? { model, state } : undefined
}
export const forget = (): Promise<unknown> => run('readwrite', (s) => s.clear())
