import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { dropData, nativeUpdater } from './fixtures/electron'

/** Update messages must not pile up, and a waiting update must not be installed when a newer one is out. */
const realFetch = globalThis.fetch
afterAll(() => {
  globalThis.fetch = realFetch
  dropData()
})

let live = '' // the version GitHub names as latest; '' = no answer
const installed: string[] = []
let fetched = ''
const updater = Object.assign(new EventEmitter(), {
  checkForUpdates: async () => ({ updateInfo: { version: live } }),
  downloadUpdate: async () => {
    fetched = live
    updater.emit('update-downloaded', { version: live })
    nativeUpdater.emit('update-downloaded')
  },
  quitAndInstall: () => installed.push(fetched),
})
mock.module('electron-updater', () => ({ autoUpdater: updater, default: { autoUpdater: updater } }))
mock.module('original-fs', () => ({ default: {} }))
// Stand-ins outlive this file in bun, so the real installMode answers again once these tests are done.
const plan = { ...(await import('../electron/updatePlan')) }
let pretendInstaller = true
afterAll(() => void (pretendInstaller = false))
mock.module('../electron/updatePlan', () => ({ ...plan, installMode: (env: Parameters<typeof plan.installMode>[0]) => (pretendInstaller ? { kind: 'installer' } : plan.installMode(env)) }))

type Message = { message: string; action?: string; tag?: string }
const sent: Message[] = []
mock.module('../electron/ipc/handlers', () => ({ send: (event: string, p: Message) => event === 'toast' && sent.push(p) }))
globalThis.fetch = (async () => {
  if (!live) throw new Error('offline')
  return new Response(JSON.stringify({ tag_name: `v${live}`, html_url: 'https://example.com', published_at: '', assets: [] }))
}) as unknown as typeof fetch

const { checkForUpdate, installUpdate, setUpdateBusyCheck, updateStatus } = await import('../electron/appUpdate')
const { createPinia, setActivePinia } = await import('pinia')
const { useUiStore } = await import('../src/stores/ui')
const settle = () => new Promise((r) => setTimeout(r, 20))

beforeEach(() => {
  sent.length = 0
  setActivePinia(createPinia())
})

test('three releases in one session leave one message, for the newest', async () => {
  for (live of ['0.3.18', '0.3.19', '0.3.20']) await checkForUpdate()
  expect(sent).toHaveLength(3)
  const ui = useUiStore()
  ui.toast('info', 'something else', { label: 'x', run() {} })
  for (const m of sent) ui.toast('info', m.message, { label: 'Get the update', run() {} }, m.tag)
  expect(ui.toasts.map((t) => t.message)).toEqual(['something else', expect.stringContaining('0.3.20')])
})

test('restarting into a waiting update takes a newer one that came out meanwhile', async () => {
  setUpdateBusyCheck(() => true) // downloads are running, so the finished update waits for the user
  await installUpdate()
  expect(updateStatus()).toMatchObject({ state: 'ready', latest: '0.3.20' })

  live = '0.3.21'
  await installUpdate()
  await settle()
  expect(installed).toEqual([])
  expect(updateStatus()).toMatchObject({ state: 'ready', latest: '0.3.21' })
  expect(sent.every((m) => m.tag === 'update')).toBe(true)
})

test('two quick clicks restart once', async () => {
  await Promise.all([installUpdate(), installUpdate()])
  await settle()
  expect(installed).toEqual(['0.3.21'])
})

test('with no answer from GitHub the waiting update is installed', async () => {
  live = ''
  await installUpdate()
  await settle()
  expect(installed).toEqual(['0.3.21', '0.3.21'])
})
