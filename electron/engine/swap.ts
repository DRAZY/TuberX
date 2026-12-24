import { existsSync, renameSync, rmSync } from 'node:fs'

/** Where the previous copy waits while its replacement moves in. */
export const previousCopy = (target: string) => `${target}.old`

/**
 * Put `staging` in the place of `target` without a moment where a failure loses both: the old copy is moved
 * aside, the new one moved in, and only then is the old one deleted. If the new one cannot be moved in, the
 * old one goes back.
 *
 * Moving is retried because Windows refuses it while a file inside is open: an antivirus scan of the fresh
 * download, or yt-dlp still running. If it stays refused, nothing has changed and the error says so.
 */
export async function swapIn(staging: string, target: string, opts: { tries?: number; waitMs?: number; rename?: typeof renameSync } = {}): Promise<void> {
  const { tries = 6, waitMs = 500, rename = renameSync } = opts
  const move = async (from: string, to: string) => {
    for (let n = 1; ; n++) {
      try {
        return rename(from, to)
      } catch (e) {
        if (n >= tries) throw e
        await new Promise((r) => setTimeout(r, waitMs))
      }
    }
  }
  const old = previousCopy(target)
  restoreInterruptedSwap(target)
  const hadOld = existsSync(target)
  if (hadOld) await move(target, old)
  try {
    await move(staging, target)
  } catch (e) {
    if (hadOld) await move(old, target)
    throw e
  }
  discard(old)
}

/** A swap cut short (crash, power loss) leaves the old copy aside: put it back if nothing took its place, else delete it. */
export function restoreInterruptedSwap(target: string): boolean {
  const old = previousCopy(target)
  if (!existsSync(old)) return false
  if (existsSync(target)) {
    discard(old)
    if (existsSync(old)) throw new Error(`could not remove ${old}`)
    return false
  }
  renameSync(old, target)
  return true
}

function discard(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    /* still open somewhere: the next launch or update removes it */
  }
}
