import { afterEach, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupReplaced } from '../electron/zipBackup'

const root = fs.mkdtempSync(join(tmpdir(), 'tuberx-zip-'))
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))
const put = (path: string, text: string) => {
  fs.mkdirSync(join(root, path, '..'), { recursive: true })
  fs.writeFileSync(join(root, path), text)
}
const read = (path: string) => fs.readFileSync(join(root, path), 'utf8')

test('the backup holds exactly the files being replaced, and undoes a half-finished copy', async () => {
  put('app/TuberX.exe', 'old exe')
  put('app/resources/app.asar', 'old asar')
  put('app/my downloads/video.mp4', 'mine')
  put('app/.tuberx-update/app/TuberX.exe', 'new exe')
  put('app/.tuberx-update/app/resources/app.asar', 'new asar')
  put('app/.tuberx-update/app/resources/added.bin', 'new file')
  const [incoming, app, old] = ['app/.tuberx-update/app', 'app', 'app/.tuberx-update/old'].map((p) => join(root, p))

  expect(await backupReplaced(incoming, app, old, fs)).toBe(2)
  expect(fs.existsSync(join(old, 'my downloads'))).toBe(false)
  expect(fs.existsSync(join(old, 'resources/added.bin'))).toBe(false)

  put('app/TuberX.exe', 'new exe') // copied, then the next file is refused
  fs.cpSync(old, app, { recursive: true })
  expect([read('app/TuberX.exe'), read('app/resources/app.asar'), read('app/my downloads/video.mp4')]).toEqual(['old exe', 'old asar', 'mine'])
})
