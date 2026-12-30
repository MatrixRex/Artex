/** Export to folder: a folder picked or dropped on the Project menu, kept per project (in IndexedDB), and the selected
 *  cards' pictures written into it by the page. In a browser that is Chrome's own folder access (the page never learns
 *  the folder's path, only its name). In the desktop app the folder is a path, picked with its native dialog and written
 *  by the app (Electron has no Chrome folder picker); it stands in for the handle with the same name. */
import { api } from './api'

// Chrome has these; TypeScript's DOM types don't all yet.
type Permission = 'granted' | 'denied' | 'prompt'
interface Folder extends FileSystemDirectoryHandle {
  queryPermission(o: { mode: 'readwrite' }): Promise<Permission>
  requestPermission(o: { mode: 'readwrite' }): Promise<Permission>
}
declare global {
  interface Window {
    showDirectoryPicker?: (o?: { id?: string; mode?: 'readwrite'; startIn?: FileSystemHandle | string }) => Promise<FileSystemDirectoryHandle>
  }
  interface DataTransferItem {
    getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>
  }
}

export const folderAccess = () => !!window.artexDesktop || typeof window.showDirectoryPicker === 'function'

/** A folder in the desktop app: stored and passed around where a browser has a directory handle. */
interface DesktopFolder { kind: 'directory'; name: string; path: string }
const desktopFolder = (path: string): FileSystemDirectoryHandle =>
  ({ kind: 'directory', name: path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path, path } satisfies DesktopFolder) as unknown as FileSystemDirectoryHandle
const asDesktop = (f: FileSystemDirectoryHandle) => ('path' in f ? (f as unknown as DesktopFolder) : null)

const DB = 'artex-export', STORE = 'folders'

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = run(d.transaction(STORE, mode).objectStore(STORE))
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
  } finally {
    d.close()
  }
}

/** The project's export folder, if one was picked. */
export async function savedFolder(project: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    return ((await tx('readonly', (s) => s.get(project))) as FileSystemDirectoryHandle | undefined) ?? null
  } catch {
    return null
  }
}

export const saveFolder = (project: string, folder: FileSystemDirectoryHandle) => tx('readwrite', (s) => s.put(folder, project))

/** Chrome's folder picker, starting in the last folder; null when cancelled. */
export async function pickFolder(current?: FileSystemDirectoryHandle | null) {
  if (window.artexDesktop) {
    const path = await window.artexDesktop.dialog({ kind: 'folder', title: 'Export to folder', initial: current ? asDesktop(current)?.path : undefined })
    return path ? desktopFolder(path) : null
  }
  if (!window.showDirectoryPicker) throw new Error('Folder export needs Chrome or Edge')
  try {
    return await window.showDirectoryPicker({ id: 'artex-export', mode: 'readwrite', ...(current ? { startIn: current } : {}) })
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return null
    throw e
  }
}

/** The folder dropped on the page, or null when what was dropped isn't one. */
export async function droppedFolder(e: { dataTransfer: DataTransfer | null }): Promise<FileSystemDirectoryHandle | null> {
  if (window.artexDesktop) {
    const item = [...(e.dataTransfer?.items ?? [])].find((i) => i.kind === 'file')
    const file = item?.getAsFile()
    if (!item?.webkitGetAsEntry()?.isDirectory || !file) return null
    const path = window.artexDesktop.pathForFile(file)
    return path ? desktopFolder(path) : null
  }
  const item = [...(e.dataTransfer?.items ?? [])].find((i) => i.kind === 'file')
  const h = item?.getAsFileSystemHandle ? await item.getAsFileSystemHandle() : null
  return h?.kind === 'directory' ? (h as FileSystemDirectoryHandle) : null
}

/** Chrome asks "let this site edit files" once per folder (and again after a restart, unless allowed for good). */
async function allowed(folder: FileSystemDirectoryHandle) {
  if (asDesktop(folder)) return true
  const f = folder as Folder
  if ((await f.queryPermission({ mode: 'readwrite' })) === 'granted') return true
  return (await f.requestPermission({ mode: 'readwrite' })) === 'granted'
}

/** Write each card's picture into the folder (a file of the same name is replaced). */
export async function exportToFolder(folder: FileSystemDirectoryHandle, stacks: string[], format?: string) {
  if (!(await allowed(folder))) throw new Error(`Artex wasn't allowed to save in ${folder.name}`)
  const { files } = await api.exportPlan(stacks, format)
  let bytes = 0
  for (const f of files) {
    const res = await fetch(api.exportImageUrl(f.image, format))
    if (!res.ok) throw new Error(`Couldn't export ${f.name}`)
    const data = await res.blob()
    const desktop = asDesktop(folder)
    if (desktop) {
      await window.artexDesktop!.writeFile(desktop.path, f.name, await data.arrayBuffer())
      bytes += data.size
      continue
    }
    const out = await (await folder.getFileHandle(f.name, { create: true })).createWritable()
    await out.write(data)
    await out.close()
    bytes += data.size
  }
  return { files: files.length, bytes }
}
