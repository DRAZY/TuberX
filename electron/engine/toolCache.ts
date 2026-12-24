/**
 * Remembered tool versions (issue #5: slow first launch on Windows).
 *
 * Starting a tool to ask its version costs little on macOS, but on Windows the antivirus scans an unsigned
 * exe inside process creation, and that runs on the app's main thread. ffmpeg (~146 MB) and deno (~97 MB)
 * took the window 10-28 s to appear on a cold launch. A version only changes when the file changes, so a
 * tool whose path, size and modified time match the last good check is not started again.
 *
 * Pure on purpose: no electron or fs imports, so it is tested directly.
 */
export interface ToolFingerprint {
  path: string
  size: number
  mtimeMs: number
}

export interface CachedTool extends ToolFingerprint {
  version: string
}

export function sameFile(a: ToolFingerprint, b: ToolFingerprint): boolean {
  return a.path === b.path && a.size === b.size && a.mtimeMs === b.mtimeMs
}

/** The remembered version when the file on disk is the one that was checked; otherwise null (start it). */
export function cachedVersion(entry: CachedTool | undefined, now: ToolFingerprint | null): string | null {
  if (!entry || !now || !entry.version) return null
  return sameFile(entry, now) ? entry.version : null
}

export interface ToolStore {
  get(name: string): CachedTool | undefined
  set(name: string, entry: CachedTool): void
}

/**
 * The remembered versions, best effort: a file that cannot be opened, read or written (antivirus, full disk,
 * permissions) says nothing about the tools themselves, so it must never make a working one look broken. What
 * cannot be saved is remembered until TuberX closes. The first problem is reported, repeats are not.
 */
export function toolMemory(open: () => ToolStore, report: (message: string) => void): ToolStore {
  const session = new Map<string, CachedTool>()
  let store: ToolStore | undefined
  let reported = false
  const failed = (what: string, e: unknown) => {
    if (!reported) report(`could not ${what} the remembered tool versions, tools still work: ${(e as Error).message}`)
    reported = true
  }
  return {
    get(name) {
      const mine = session.get(name)
      if (mine) return mine
      try {
        return (store ??= open()).get(name)
      } catch (e) {
        failed('read', e)
        return undefined
      }
    },
    set(name, entry) {
      session.set(name, entry)
      try {
        ;(store ??= open()).set(name, entry)
      } catch (e) {
        failed('save', e)
      }
    },
  }
}
