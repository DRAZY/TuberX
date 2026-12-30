import { app, autoUpdater as nativeUpdater, powerMonitor, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { UPDATE_CHECK_MS, type UpdateStatus } from '../shared/types'
import { getSettings } from './settings'
import { send } from './ipc/handlers'
import { engineLog } from './queue/manager'
import { tm } from './i18n'
import { run } from './engine/run'
import { sysTool } from './engine/systools'
import { spawn } from 'node:child_process'
import {
  installMode,
  isDeveloperIdSigned,
  isExtractedZip,
  parkedExePath,
  portableAssets,
  verifyReleaseFile,
  ZIP_APPLY_FILE,
  ZIP_APPLY_SCRIPT,
  ZIP_UPDATE_DIR,
  zipApplyCommandLine,
  zipOutcome,
  type InstallMode,
  type ReleaseAsset,
} from './updatePlan'
import { backupReplaced } from './zipBackup'
import originalFs from 'original-fs'

/**
 * App updates. The source of truth is GitHub Releases (DRAZY/TuberX): a check 15 s after every launch, then
 * on the schedule the user picked (hourly by default; every six hours, daily, launch only, or never), again
 * when the machine wakes from sleep past the interval, and a manual one from Settings → About. Every result
 * is pushed to the renderer as `update:status` (About badge, Settings dot) and a new version raises a toast
 * with an action, once per version per session, in place of the last update message. Restarting into a version
 * that has been waiting looks for a newer one first, so nobody installs two in a row. Every check and install
 * step is written to engine.log.
 *
 * Installing (see updatePlan.installMode): "Install" downloads with progress, then restarts into the new
 * version by itself; if downloads are running it waits and offers "Restart to install" instead.
 * - Windows installer build: electron-updater fetches the NSIS installer and runs it silently, then relaunches.
 * - macOS, Developer ID build: electron-updater fetches the zip (latest-mac.yml), Squirrel.Mac verifies it
 *   against this app's code signature, swaps the bundle and relaunches.
 * - Windows portable zip (0.3.16 on): TuberX fetches the new zip, checks its SHA-256 the same way, extracts it
 *   into .tuberx-update in its own folder beside a copy of the files it replaces, then quits; a small script
 *   waits for it to exit, copies the new files over the app folder (putting the old ones back if any fails) and
 *   starts TuberX again. The next start logs the result, says so if it failed, and removes the folder.
 * - Windows portable exe (up to 0.3.15): TuberX fetches the new exe, checks its SHA-256 against GitHub's asset
 *   digest and the release's .sha256, renames the running exe aside (Windows allows that), moves the new one
 *   into its place and relaunches it; the parked old exe is deleted on the next start.
 * - Otherwise "Get the update" opens the release page: ad-hoc-signed Mac builds (Squirrel.Mac cannot accept a
 *   differently signed update, so the move to the Developer ID build is a one-time manual download), a portable
 *   exe in a folder TuberX cannot write to, and any in-place install that failed.
 */

const REPO = 'DRAZY/TuberX'
const RELEASE_URL = `https://github.com/${REPO}/releases/latest`
let status: UpdateStatus = { state: 'idle', current: app.getVersion() }
let announced = ''
let timer: NodeJS.Timeout | undefined
let listenersReady = false
let lastCheckAt = 0
let resumeHooked = false
/** Assets of the newest release seen by the last check (the portable self-update downloads from these). */
let latestAssets: ReleaseAsset[] = []
/** Set by Install: restart on our own once the download is ready (unless downloads are running). */
let restartWhenReady = false
/** Why an in-place install failed this session: fall back to the release page until the next launch. */
let inPlaceError: string | undefined
let isBusy: () => boolean = () => false
let modePromise: Promise<InstallMode> | undefined

const portableExe = process.platform === 'win32' ? process.env.PORTABLE_EXECUTABLE_FILE : undefined
/** The extracted portable zip's folder (0.3.16 on): a packaged Windows build with no NSIS uninstaller beside it. */
const zipDir = process.platform === 'win32' && app.isPackaged && !portableExe && isExtractedZip(dirname(process.execPath), existsSync) ? dirname(process.execPath) : undefined

/** main.ts tells us whether downloads are running, so a finished update never cuts one off. */
export function setUpdateBusyCheck(fn: () => boolean): void {
  isBusy = fn
}

function dirWritable(dir: string): boolean {
  const probe = join(dir, `.tuberx-write-test-${process.pid}`)
  try {
    writeFileSync(probe, '')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

async function macDeveloperIdSigned(): Promise<boolean> {
  // process.execPath = <bundle>.app/Contents/MacOS/TuberX
  const bundle = resolve(process.execPath, '..', '..', '..')
  try {
    const r = await run(sysTool('codesign'), ['-dv', '--verbose=2', bundle], { timeoutMs: 15000 }).done
    return isDeveloperIdSigned(`${r.stdout}\n${r.stderr}`)
  } catch (e) {
    engineLog('update', `codesign check failed: ${(e as Error).message}`)
    return false
  }
}

/** How this build installs updates; computed once (the codesign check takes a moment). */
export function updateInstallMode(): Promise<InstallMode> {
  return (modePromise ??= (async () => {
    const mode = installMode({
      platform: process.platform,
      packaged: app.isPackaged,
      portableExe,
      developerIdSigned: process.platform === 'darwin' && app.isPackaged ? await macDeveloperIdSigned() : undefined,
      portableDirWritable: portableExe ? dirWritable(dirname(portableExe)) : undefined,
      zipDir,
      zipDirWritable: zipDir ? dirWritable(zipDir) : undefined,
    })
    engineLog('update', `install mode: ${mode.kind}${mode.kind === 'manual' ? ` (${mode.reason})` : ''}`)
    return mode
  })())
}

/** True when "Install" updates in place (as opposed to opening the release page). */
export async function canInstallInPlace(): Promise<boolean> {
  return !inPlaceError && (await updateInstallMode()).kind !== 'manual'
}

function set(next: Partial<UpdateStatus>): void {
  status = { ...status, ...next, current: app.getVersion() }
  send('update:status', status)
}
export function updateStatus(): UpdateStatus {
  return status
}

/** "0.3.2" > "0.3.1" by numeric parts; pre-release suffixes are ignored. */
export function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((n) => Number(n) || 0)
  const pb = b.replace(/^v/, '').split(/[.-]/).map((n) => Number(n) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

interface Release { tag_name: string; html_url: string; published_at: string; body?: string; assets?: ReleaseAsset[] }
async function fetchLatestRelease(timeoutMs: number): Promise<Release> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `TuberX/${app.getVersion()}` },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`GitHub ${res.status}`)
  return (await res.json()) as Release
}

/** Ask GitHub for the latest release; resolves to the new version or null when current. */
export async function checkForUpdate(manual = false): Promise<UpdateStatus> {
  if (status.state === 'checking' || status.state === 'downloading' || status.state === 'ready') return status
  lastCheckAt = Date.now()
  set({ state: 'checking', error: undefined })
  try {
    const mode = await updateInstallMode()
    const rel = await fetchLatestRelease(20_000)
    const latest = rel.tag_name.replace(/^v/, '')
    const current = process.env.TUBERX_FAKE_VERSION || app.getVersion()
    latestAssets = rel.assets ?? []
    if (newer(latest, current)) {
      set({
        state: 'available',
        latest,
        url: rel.html_url || RELEASE_URL,
        publishedAt: rel.published_at,
        notes: rel.body?.slice(0, 2000),
        error: inPlaceError,
        manualReason: inPlaceError ? 'failed' : mode.kind === 'manual' ? mode.reason : undefined,
      })
      engineLog('update', `check (${manual ? 'manual' : 'scheduled'}): ${latest} available, running ${current}`)
      if (announced !== latest) {
        announced = latest
        send('toast', { kind: 'info', message: tm('update.toast', { version: latest }), action: 'update', tag: 'update' })
      }
    } else {
      set({ state: 'none', latest, checkedAt: Date.now() })
      engineLog('update', `check (${manual ? 'manual' : 'scheduled'}): up to date, ${current} is the latest release`)
    }
  } catch (e) {
    set({ state: 'error', error: (e as Error).message })
    engineLog('update', `check (${manual ? 'manual' : 'scheduled'}) failed: ${(e as Error).message}`)
    if (manual) send('toast', { kind: 'warn', message: `Update check failed: ${(e as Error).message}` })
  }
  return status
}

let recheck: Promise<boolean> | undefined
/**
 * A downloaded update can wait for days while newer ones come out. True when GitHub has a newer version than the
 * one waiting: it is then the one on offer. No answer within 5 s means the waiting one is installed.
 */
async function supersedeReady(): Promise<boolean> {
  const waiting = status.latest ?? ''
  try {
    const rel = await fetchLatestRelease(5000)
    const latest = rel.tag_name.replace(/^v/, '')
    if (!newer(latest, waiting)) return false
    engineLog('update', `${latest} came out while ${waiting} was waiting; installing ${latest} instead`)
    latestAssets = rel.assets ?? []
    announced = latest
    pendingRestart = undefined
    set({ state: 'available', latest, url: rel.html_url || RELEASE_URL, publishedAt: rel.published_at, notes: rel.body?.slice(0, 2000) })
    return true
  } catch (e) {
    engineLog('update', `could not look for anything newer than ${waiting}: ${(e as Error).message}`)
    return false
  }
}

/** Install button: download and restart into the new version, or open the release page for a manual install. */
export async function installUpdate(): Promise<void> {
  if (status.state === 'ready') {
    if (recheck) return // a second click while the first is still asking
    // The button is gone and the look for a newer version can take seconds, so say what is happening first.
    send('toast', { kind: 'info', message: tm('update.restarting', { version: status.latest ?? '' }), tag: 'update' })
    recheck = supersedeReady()
    const superseded = await recheck.finally(() => (recheck = undefined))
    if (!superseded) return restartNow()
  }
  if (status.state !== 'available') return
  if (!(await canInstallInPlace())) {
    await shell.openExternal(status.url ?? RELEASE_URL)
    return
  }
  const mode = await updateInstallMode()
  restartWhenReady = true
  set({ state: 'downloading', progress: 0, error: undefined })
  try {
    if (mode.kind === 'portable') await downloadPortable()
    else if (mode.kind === 'zip') await downloadZip()
    else await downloadWithUpdater()
  } catch (e) {
    failInPlace(e as Error)
  }
}

/** An in-place install went wrong: say so, keep the app running, and offer the release page instead. */
function failInPlace(err: Error): void {
  inPlaceError = err.message
  restartWhenReady = false
  engineLog('update', `in-place install failed: ${err.message}`)
  set({ state: 'available', progress: undefined, error: err.message, manualReason: 'failed' })
  send('toast', { kind: 'warn', message: tm('update.installFailed', { error: err.message }), action: 'update', tag: 'update' })
}

/** The download is complete and verified. */
function downloaded(version: string): void {
  set({ state: 'ready', latest: version, progress: 100 })
  engineLog('update', `${version} downloaded and verified`)
  if (restartWhenReady && !isBusy()) {
    send('toast', { kind: 'info', message: tm('update.restarting', { version }), tag: 'update' })
    setTimeout(() => restartNow(), 1500)
  } else {
    send('toast', { kind: 'success', message: tm('update.readyToast', { version }), action: 'update', tag: 'update' })
  }
}

let pendingRestart: (() => void) | undefined
function restartNow(): void {
  if (status.state !== 'ready') return
  engineLog('update', `restarting into ${status.latest}`)
  if (pendingRestart) return pendingRestart()
  // Windows installer: silent install, then start the new version. macOS: Squirrel.Mac swaps and relaunches.
  setImmediate(() => autoUpdater.quitAndInstall(true, true))
}

// ---- electron-updater (Windows installer, macOS Developer ID) ----

function wireUpdater(): void {
  if (listenersReady) return
  listenersReady = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = { info: (m: unknown) => engineLog('update', `updater: ${m}`), warn: (m: unknown) => engineLog('update', `updater warn: ${m}`), error: (m: unknown) => engineLog('update', `updater error: ${m}`), debug: () => {} }
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', progress: Math.min(99, Math.round(p.percent)) }))
  if (process.platform === 'darwin') {
    // electron-updater reports the zip as downloaded before Squirrel.Mac has taken it and checked its code
    // signature against this app; ready means Squirrel accepted it, so a mismatch surfaces before any restart.
    let version = ''
    autoUpdater.on('update-downloaded', (info) => {
      version = info.version
      engineLog('update', `${info.version} zip downloaded; handing it to Squirrel.Mac`)
    })
    nativeUpdater.on('update-downloaded', () => downloaded(version || status.latest || ''))
  } else {
    autoUpdater.on('update-downloaded', (info) => downloaded(info.version))
  }
  autoUpdater.on('error', (err) => {
    if (status.state === 'downloading' || status.state === 'ready') failInPlace(err)
    else engineLog('update', `updater error: ${err.message}`)
  })
}

async function downloadWithUpdater(): Promise<void> {
  wireUpdater()
  const r = await autoUpdater.checkForUpdates()
  if (!r?.updateInfo || !newer(r.updateInfo.version, app.getVersion())) throw new Error(tm('update.noFeed'))
  await autoUpdater.downloadUpdate()
  // 'update-downloaded' follows; Squirrel.Mac has verified the signature by the time quitAndInstall runs.
}

// ---- Windows portable self-update ----

async function downloadPortable(): Promise<void> {
  const exe = portableExe as string
  const found = portableAssets(latestAssets)
  if (!found) throw new Error(tm('update.noPortableAsset'))
  const { exe: asset, sums } = found
  const version = status.latest ?? ''
  const staging = join(dirname(exe), `.${asset.name}.download`)
  await downloadVerified(asset, sums, staging, 'portable')
  pendingRestart = () => swapPortableAndRelaunch(exe, staging)
  downloaded(version)
}

/** Stream a release file to `dest` with progress; keep it only when its SHA-256 matches what the release states. */
async function downloadVerified(asset: ReleaseAsset, sums: ReleaseAsset | null, dest: string, tag: string): Promise<void> {
  const staging = dest
  rmSync(staging, { force: true })
  engineLog('update', `${tag}: downloading ${asset.name}`)
  const sumsText = sums ? await (await fetchOk(sums.browser_download_url)).text() : null
  const res = await fetchOk(asset.browser_download_url)
  const total = Number(res.headers.get('content-length')) || asset.size || 0
  const hash = createHash('sha256')
  const out = createWriteStream(staging)
  let got = 0
  let lastPct = -1
  try {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      got += value.length
      const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0
      if (pct !== lastPct) set({ state: 'downloading', progress: (lastPct = pct) })
    }
    await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())))
    const sha = verifyReleaseFile(hash.digest('hex'), asset.name, sumsText, asset.digest)
    engineLog('update', `${tag}: ${asset.name} verified, sha256 ${sha}`)
  } catch (e) {
    out.destroy()
    rmSync(staging, { force: true })
    throw e
  }
}

// ---- Windows portable zip self-update (0.3.16 on) ----

/**
 * Download and verify the new portable zip, extract it inside the app folder, and arm the restart: TuberX
 * cannot overwrite its own running files, so a short script copies the new version over once TuberX exits.
 */
async function downloadZip(): Promise<void> {
  const dir = zipDir as string
  const found = portableAssets(latestAssets, 'x64', 'zip')
  if (!found) throw new Error(tm('update.noPortableAsset'))
  const { exe: asset, sums } = found
  const version = status.latest ?? ''
  const work = join(dir, ZIP_UPDATE_DIR)
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const zip = join(work, asset.name)
  await downloadVerified(asset, sums, zip, 'zip')
  const extracted = join(work, 'app')
  mkdirSync(extracted)
  // bsdtar ships with Windows 10 and later and reads zip files (the engine updater uses it the same way).
  const r = await run(sysTool('tar'), ['-xf', zip, '-C', extracted], { timeoutMs: 10 * 60_000 }).done
  rmSync(zip, { force: true })
  if (r.code !== 0) throw new Error(`could not extract ${asset.name} (tar exited ${r.code ?? '?'})`)
  if (!existsSync(join(extracted, 'TuberX.exe')) || !existsSync(join(extracted, 'resources', 'app.asar'))) {
    throw new Error(`${asset.name} does not contain TuberX.exe and resources\\app.asar; update not installed`)
  }
  engineLog('update', `zip: ${asset.name} extracted to ${extracted}`)
  // Done while TuberX still runs: a full disk or an unreadable file stops the update before anything is replaced.
  const backup = join(work, 'old')
  const kept = await backupReplaced(extracted, dir, backup, originalFs)
  writeFileSync(join(work, 'version'), version)
  engineLog('update', `zip: ${kept} current files copied to ${backup}`)
  pendingRestart = () => applyZipAndRelaunch(dir, work, extracted, backup)
  downloaded(version)
}

function applyZipAndRelaunch(dir: string, work: string, extracted: string, backup: string): void {
  const log = join(work, 'apply.log')
  const cmdExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  let settled = false
  const failed = (e: Error) => {
    if (settled) return
    settled = true
    pendingRestart = undefined
    rmSync(work, { recursive: true, force: true })
    failInPlace(e)
  }
  pendingRestart = () => {} // a second click must not start a second script
  try {
    writeFileSync(join(work, ZIP_APPLY_FILE), ZIP_APPLY_SCRIPT)
    const launcher = spawn(cmdExe, [zipApplyCommandLine(cmdExe, process.pid, extracted, dir, log, backup)], {
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: work,
    })
    launcher.on('error', failed)
    // Windows ends the launcher together with TuberX, so TuberX stays until the launcher has started the script.
    launcher.on('exit', (code) => {
      if (code !== 0) return failed(new Error(`could not start the update script (cmd exited ${code ?? '?'})`))
      if (settled) return
      settled = true
      engineLog('update', `zip: copying ${extracted} over ${dir} once TuberX exits, then relaunching`)
      app.quit()
    })
  } catch (e) {
    failed(e as Error)
  }
}

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { 'User-Agent': `TuberX/${app.getVersion()}` }, redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`download ${res.status} for ${url.split('/').pop()}`)
  return res
}

function swapPortableAndRelaunch(exe: string, staging: string): void {
  const parked = parkedExePath(exe)
  try {
    rmSync(parked, { force: true })
    renameSync(exe, parked) // Windows lets a running exe be renamed, not overwritten
    try {
      renameSync(staging, exe)
    } catch (e) {
      renameSync(parked, exe) // put the working exe back
      throw e
    }
  } catch (e) {
    pendingRestart = undefined
    rmSync(staging, { force: true })
    failInPlace(e as Error)
    return
  }
  engineLog('update', `portable: ${exe} replaced; relaunching`)
  app.relaunch({ execPath: exe })
  app.quit()
}

/** Portable build: delete the exe parked by the last self-update and any half-finished download. */
export function cleanupPortableUpdate(): void {
  if (zipDir) return cleanupZipUpdate(zipDir)
  if (!portableExe) return
  const parked = parkedExePath(portableExe)
  const attempt = (left: number) => {
    if (!existsSync(parked)) return
    try {
      rmSync(parked, { force: true })
      engineLog('update', `portable: removed ${parked}`)
    } catch {
      // the old launcher can hold its file for a few seconds after the relaunch
      if (left > 0) setTimeout(() => attempt(left - 1), 10_000)
    }
  }
  attempt(6)
}

/** Portable zip: record how the last update's copy went, say so if it failed, then delete its working folder. */
function cleanupZipUpdate(dir: string): void {
  const work = join(dir, ZIP_UPDATE_DIR)
  if (!existsSync(work)) return
  try {
    const log = join(work, 'apply.log')
    if (existsSync(log)) {
      const lines = readFileSync(log, 'utf8').trim()
      const outcome = zipOutcome(lines)
      engineLog('update', `zip: last update ${outcome} (${lines.replace(/\s*\r?\n/g, '; ')}); running ${app.getVersion()}`)
      if (outcome !== 'applied') {
        const versionFile = join(work, 'version')
        const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : ''
        // The window has to be up to show the message; the first update check comes later and keeps this result.
        setTimeout(() => {
          announced = version
          set({ latest: version || undefined, url: RELEASE_URL })
          failInPlace(new Error(tm(`update.zip.${outcome}`)))
        }, 5000)
      }
    }
  } catch {
    /* the log is informational */
  }
  const attempt = (left: number) => {
    try {
      rmSync(work, { recursive: true, force: true })
    } catch (e) {
      // the apply script can still be finishing for a moment after it starts TuberX
      if (left > 0) setTimeout(() => attempt(left - 1), 10_000)
      else engineLog('update', `zip: could not remove ${work}: ${(e as Error).message}`)
    }
  }
  attempt(6)
}

/**
 * Launch-time check 15 s after the window is up (unless the setting is "never"), then on the chosen
 * interval. Called again whenever the setting changes, so a new schedule takes effect at once.
 */
export function scheduleUpdateChecks(launch = true): void {
  if (timer) clearInterval(timer)
  timer = undefined
  const every = getSettings().updateCheckEvery
  const interval = UPDATE_CHECK_MS[every] ?? 0
  if (launch && every !== 'never') setTimeout(() => void checkForUpdate(false), 15_000)
  if (interval > 0) timer = setInterval(() => void checkForUpdate(false), interval)
  engineLog('update', `schedule: ${every}${interval ? ` (every ${Math.round(interval / 60000)} min)` : ''}`)
  if (!resumeHooked) {
    resumeHooked = true
    // A laptop asleep for the night should not wait another full interval after it wakes.
    powerMonitor.on('resume', () => {
      const ms = UPDATE_CHECK_MS[getSettings().updateCheckEvery] ?? 0
      if (ms > 0 && Date.now() - lastCheckAt > ms) void checkForUpdate(false)
    })
  }
}
