import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * One stand-in for electron, shared by every test that loads main-process modules: bun keeps the export names of
 * the first stand-in it sees for the whole run, so two different ones break whichever file loads second.
 */
export const data = mkdtempSync(join(tmpdir(), 'tuberx-test-')) // logs and settings of the engine modules land here
/** Call from afterAll in each file; a later file's first write makes the folder again. */
export const dropData = () => rmSync(data, { recursive: true, force: true })

export const nativeUpdater = new EventEmitter()
const app = { getPath: () => data, setPath() {}, getName: () => 'TuberX', getVersion: () => '0.3.17', getLocale: () => 'en', getAppPath: () => data, isPackaged: false, isReady: () => true, on() {}, quit() {} }
const electron = { app, autoUpdater: nativeUpdater, powerMonitor: { on() {} }, safeStorage: {}, ipcMain: { on() {}, handle() {} }, shell: { openExternal: async () => {} } }
mock.module('electron', () => ({ ...electron, default: electron }))
