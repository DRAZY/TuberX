import { join } from 'node:path'
import type * as Fs from 'node:fs'

/**
 * Copy every file an update is about to replace into `backup`, so a copy that fails half way can be undone.
 * Only files the new version also has are taken: anything else in the app folder is never touched by the
 * update. Pass Electron's original-fs in the app: the patched fs treats app.asar as a folder.
 */
export async function backupReplaced(incoming: string, appDir: string, backup: string, fs: Pick<typeof Fs, 'promises'>): Promise<number> {
  await fs.promises.mkdir(backup, { recursive: true })
  let copied = 0
  for (const entry of await fs.promises.readdir(incoming, { withFileTypes: true })) {
    const [from, to] = [join(appDir, entry.name), join(backup, entry.name)]
    const existing = await fs.promises.stat(from).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return undefined // new in this version
      throw e
    })
    if (!existing) continue
    if (entry.isDirectory()) copied += await backupReplaced(join(incoming, entry.name), from, to, fs)
    else {
      await fs.promises.copyFile(from, to)
      copied++
    }
  }
  return copied
}
