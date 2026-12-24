import { afterAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '../shared/types'

/** The signal each running download was given: Pause, Stop and Remove work only if they reach it. */
const signals: AbortSignal[] = []
const data = mkdtempSync(join(tmpdir(), 'tuberx-queue-')) // logs and settings of the engine modules land here
afterAll(() => rmSync(data, { recursive: true, force: true }))
const app = { getPath: () => data, setPath() {}, getName: () => 'TuberX', getVersion: () => '0.0.0', getLocale: () => 'en', getAppPath: () => data, isPackaged: false, on() {} }
const electron = { app, safeStorage: {}, ipcMain: { on() {} }, shell: {} }
mock.module('electron', () => ({ ...electron, default: electron }))
const realYtdlp = await import('../electron/engine/ytdlp') // after the stand-in for electron, which it loads
mock.module('../electron/engine/ytdlp', () => ({
  ...realYtdlp,
  dropLocalTemp: () => {},
  fetchMetadata: async (url: string) => ({ id: url, url, title: 'cancel test', formats: [{ id: 'v:best', kind: 'video', label: 'Best' }], defaultFormatId: 'v:best' }),
  download: (o: { signal: AbortSignal; onProgress: (p: unknown) => void }) => new Promise((_, fail) => {
    signals.push(o.signal)
    o.signal.addEventListener('abort', () => {
      fail(new Error('cancelled'))
      setTimeout(() => o.onProgress({ stage: 'download', percent: 5 }), 5) // a second stream, still closing down
    })
  }),
}))
const { QueueManager } = await import('../electron/queue/manager')

const settings = { concurrentDownloads: 3, destination: data, skipIfExists: false } as Settings
const db = { loadQueue: () => [], saveRow() {}, deleteRows() {}, historyFor: () => [], historyHas: () => false }
const settle = () => new Promise((r) => setTimeout(r, 20))
/** Paste and download: the lookup starts the download itself. */
async function autoStarted(url: string) {
  signals.length = 0
  const queue = new QueueManager(db as never, () => settings)
  queue.add([url], true)
  await settle()
  const row = () => queue.list()[0]
  expect(row().status).toBe('downloading')
  expect(signals).toHaveLength(1)
  return { queue, row }
}

test('Stop reaches a download its lookup started', async () => {
  const { queue, row } = await autoStarted('https://example.com/a')
  queue.cancel(row().id)
  await settle()
  expect(signals[0].aborted).toBe(true)
  expect(row().status).toBe('ready')
})

test('Pause reaches a download its lookup started', async () => {
  const { queue, row } = await autoStarted('https://example.com/b')
  queue.pause(row().id)
  await settle()
  expect(signals[0].aborted).toBe(true)
  expect(row().status).toBe('paused')
})

test('Remove stops a download its lookup started', async () => {
  const { queue, row } = await autoStarted('https://example.com/c')
  queue.remove([row().id])
  await settle()
  expect(signals[0].aborted).toBe(true)
  expect(queue.list()).toHaveLength(0)
})
