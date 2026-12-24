/**
 * Windows check of the portable self-update, run by hand on a real PC (see scripts/pack-windows-update-test.ts).
 * TuberX.exe runs this file as plain Node, so nothing has to be installed.
 *
 *   update    the built TuberX, told it is an old version, downloads the newest published release, verifies it,
 *             installs it over itself and restarts. Every file must then match the release.
 *   rollback  the same, but one file is held open so it cannot be replaced. Every file must be the old one again,
 *             and TuberX must have reported the failure.
 *
 * It works on a copy in the temp folder with its own settings, and removes both afterwards. Launching any copy of
 * TuberX claims the tuberx:// links, so that registration is saved first and put back.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

process.noAsar = true // app.asar is a file here, not a folder

const mode = process.argv[2]
const source = dirname(process.argv[1])
const resultFile = join(source, `update-test-${mode}.txt`)
const sys = (...p: string[]) => join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p)
const powershell = sys('WindowsPowerShell', 'v1.0', 'powershell.exe')
const LINK_KEYS = ['tuberx', 'tuberxlater']
const OURS = /^(update-test.*|\d - .*\.cmd|README - update tests\.txt|\.tuberx-update)$/i

const lines: string[] = []
function say(text: string): void {
  lines.push(text)
  fs.writeFileSync(resultFile, lines.join('\r\n') + '\r\n')
}
let failed = 0
function check(ok: boolean, what: string, detail = ''): void {
  if (!ok) failed++
  say(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ` (${detail})` : ''}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, seconds: number, probe: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    const v = await probe()
    if (v) return v
  }
  throw new Error(`gave up after ${seconds} s waiting for: ${what}`)
}
function files(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), base) : [relative(base, join(dir, e.name))]))
}
function sha(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash('sha256')
    fs.createReadStream(path).on('data', (d) => h.update(d)).on('error', fail).on('end', () => ok(h.digest('hex')))
  })
}
/** Files of `want` that are missing or different in `got`. */
async function differing(want: string, got: string): Promise<string[]> {
  const bad: string[] = []
  for (const f of files(want)) if (!fs.existsSync(join(got, f)) || (await sha(join(want, f))) !== (await sha(join(got, f)))) bad.push(f)
  return bad
}

let work = ''
let holder: ChildProcess | undefined
const saved = new Map<string, string | undefined>()

/**
 * Everything that belongs to the test copy: programs in its folder or with it on their command line (the update script,
 * robocopy), and what those started. A child must be younger than its parent, because Windows reuses process numbers.
 * The user's own TuberX lives elsewhere and never matches.
 */
const OURS_PS = `$ProgressPreference = 'SilentlyContinue'
$all = @(Get-CimInstance Win32_Process)
$ours = @($all | Where-Object { "$($_.ExecutablePath) $($_.CommandLine)".IndexOf($env:TX_TEST, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
for ($i = 0; $i -lt $ours.Count; $i++) { $p = $ours[$i]
  $ours += @($all | Where-Object { $c = $_; $c.ParentProcessId -eq $p.ProcessId -and $c.CreationDate -ge $p.CreationDate -and -not ($ours | Where-Object { $_.ProcessId -eq $c.ProcessId }) }) }
`
function onCopy(action: string): string {
  if (!work) return '' // an empty folder name would match every program on the computer
  const r = spawnSync(powershell, ['-NoProfile', '-EncodedCommand', Buffer.from(OURS_PS + action, 'utf16le').toString('base64')], { env: { ...process.env, TX_TEST: work }, windowsHide: true, encoding: 'utf8', timeout: 60_000 })
  return (r.stdout || r.stderr || r.error?.message || '').trim()
}
const stopCopy = () => onCopy('$ours | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }')
/** Which programs of the copy are running, to show where a stuck update stands. */
const running = () => onCopy('$ours | ForEach-Object { "$($_.Name) $($_.ProcessId) started $($_.CreationDate.ToString(\'HH:mm:ss\'))" }').replace(/\s*\r?\n/g, '; ') || 'nothing'

/** A port nobody uses: a fixed one can still be held by whatever an earlier run left behind. */
function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer().on('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => ok(port))
    })
  })
}

async function main(): Promise<void> {
  say(`TuberX ${mode} test, ${new Date().toISOString()}`)
  if (mode !== 'update' && mode !== 'rollback') throw new Error('expected "update" or "rollback"')
  if (process.platform !== 'win32' && !process.env.TX_TEST_ANY_OS) throw new Error('this test is for Windows')
  const names = fs.readdirSync(source).filter((n) => !OURS.test(n))
  if (!names.includes('TuberX.exe') || !fs.existsSync(join(source, 'resources', 'app.asar'))) throw new Error('put the test files in the extracted TuberX portable folder, beside TuberX.exe')
  if (names.some((n) => /^uninstall/i.test(n))) throw new Error('this is an installed TuberX; the test needs the extracted portable zip')

  work = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'tuberx-update-test-')))
  const disk = fs.statfsSync(work)
  if (disk.bavail * disk.bsize < 3.5e9) throw new Error('needs about 3.5 GB of free disk space for the copies')
  const [original, copy, data, incoming] = ['original', 'TuberX copy', 'data', 'incoming'].map((n) => join(work, n))

  say('Copying TuberX to a temporary folder...')
  for (const n of names) await fs.promises.cp(join(source, n), join(copy, n), { recursive: true, preserveTimestamps: true })
  await fs.promises.cp(copy, original, { recursive: true, preserveTimestamps: true })
  fs.rmSync(join(copy, 'TuberX.exe:Zone.Identifier'), { force: true }) // the "downloaded file" mark would ask before the restart
  fs.writeFileSync(join(copy, 'my own file.txt'), 'mine')
  fs.mkdirSync(data)
  fs.writeFileSync(join(data, 'settings.json'), JSON.stringify({ settings: { destination: join(work, 'downloads'), updateCheckEvery: 'never' } }))

  for (const key of LINK_KEYS) {
    const file = join(work, `${key}.reg`)
    const r = spawnSync(sys('reg.exe'), ['export', `HKCU\\Software\\Classes\\${key}`, file, '/y'], { windowsHide: true })
    saved.set(key, r.status === 0 ? file : undefined)
  }

  const logFile = join(data, 'logs', 'engine.log')
  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '')
  const env: NodeJS.ProcessEnv = { ...process.env, TUBERX_USER_DATA: data, TUBERX_FAKE_VERSION: '0.1.0' }
  delete env.ELECTRON_RUN_AS_NODE
  say('Starting the copy. A TuberX window opens; leave it alone, it closes by itself.')
  const port = await freePort()
  spawn(join(copy, 'TuberX.exe'), [`--remote-debugging-port=${port}`], { cwd: copy, env, detached: true, stdio: 'ignore' }).unref()
  const page = await until('the TuberX window', 90, async () => {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json()) as { type: string; webSocketDebuggerUrl: string }[]
      return targets.find((t) => t.type === 'page')
    } catch {
      return undefined
    }
  })
  const before = await until('the launch line in engine.log', 30, () => log().match(/\[app\] launch (\S+)/)?.[1])
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, fail) => {
    ws.onopen = ok
    ws.onerror = () => fail(new Error('could not talk to the TuberX window'))
  })
  let id = 0
  const js = (expression: string) =>
    new Promise<Record<string, unknown> | undefined>((ok, fail) => {
      const mine = ++id
      const timer = setTimeout(() => fail(new Error(`no answer from TuberX to: ${expression}`)), 60_000)
      ws.addEventListener('message', function on(e: MessageEvent) {
        const m = JSON.parse(String(e.data)) as { id: number; result?: { result?: { value?: Record<string, unknown> } } }
        if (m.id !== mine) return
        clearTimeout(timer)
        ws.removeEventListener('message', on)
        ok(m.result?.result?.value)
      })
      ws.send(JSON.stringify({ id: mine, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })

  const found = await until('the newest release on GitHub', 120, async () => {
    const s = await js('window.tuberx ? window.tuberx.update.check() : undefined')
    if (s?.state === 'error') throw new Error(`the update check failed: ${String(s.error)}`)
    return s?.state === 'available' ? s : undefined
  })
  if (found.manualReason) throw new Error(`TuberX says it cannot update itself here: ${String(found.manualReason)}`)
  const latest = String(found.latest)
  say(`TuberX ${before} is installing ${latest}. Downloading about 300 MB...`)
  void js('void window.tuberx.update.install()').catch(() => {})

  const problem = () => {
    const line = log().match(/\[update\] in-place install failed: .*/)?.[0]
    if (line) throw new Error(line)
  }
  await until('the download to be verified and extracted', 1800, () => {
    problem()
    return /\[update\] zip: .* extracted to /.test(log())
  })
  // Links to the new files: TuberX deletes its own copy after the update, and they are the proof of what should be there.
  const staged = join(copy, '.tuberx-update', 'app')
  for (const f of files(staged)) {
    fs.mkdirSync(dirname(join(incoming, f)), { recursive: true })
    fs.linkSync(join(staged, f), join(incoming, f))
  }
  if (mode === 'rollback') {
    // Readable by everyone, writable by no one: TuberX can still run from it, the update cannot replace it.
    holder = spawn(powershell, ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:TX_HOLD, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 600"], { env: { ...process.env, TX_HOLD: join(copy, 'resources', 'app.asar') }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let out = ''
    holder.stdout?.on('data', (d: Buffer) => (out += d.toString()))
    await until('app.asar to be held open', 30, () => out.includes('held'))
    say('Holding resources\\app.asar open so the update cannot replace it...')
  }
  await until('TuberX to restart for the update', 600, () => {
    problem()
    return /\[update\] zip: copying /.test(log())
  })
  ws.close()
  say('TuberX closed. Waiting for the update to be copied and TuberX to start again...')
  // The script waits up to about 4 minutes for TuberX to close, so 8 minutes tells a slow update from a stuck one.
  const applyLog = join(copy, '.tuberx-update', 'apply.log')
  const t0 = Date.now()
  let nextLook = 10_000
  let applied = ''
  const second = await until('TuberX to start again', 480, () => {
    try {
      const text = fs.readFileSync(applyLog, 'utf8').trim()
      if (text && text !== applied) say(`  update script: ${(applied = text).replace(/\s*\r?\n/g, '; ')}`)
    } catch {
      /* not written yet, or already removed */
    }
    const started = [...log().matchAll(/\[app\] launch (\S+)/g)][1]?.[1]
    if (!started && Date.now() - t0 >= nextLook) {
      say(`  after ${Math.round((Date.now() - t0) / 1000)} s, running: ${running()}`)
      nextLook = Date.now() - t0 + 30_000
    }
    return started
  })
  const outcome = await until('the result in engine.log', 30, () => log().match(/zip: last update .*/)?.[0])
  await until('the update folder to be removed', 90, () => !fs.existsSync(join(copy, '.tuberx-update'))).catch(() => undefined)

  say('')
  say(outcome)
  const expected = mode === 'update' ? incoming : original
  if (mode === 'update') {
    check(second === latest, `the version that started is ${latest}`, `it was ${second}`)
    check(/last update applied/.test(outcome), 'the update was applied')
  } else {
    check(second === before, `the version that started is still ${before}`, `it was ${second}`)
    check(/last update restored/.test(outcome), 'the refused update was undone')
    check(await until('the message', 30, () => /in-place install failed: /.test(log())).catch(() => false), 'TuberX reported the failed update')
  }
  const bad = await differing(expected, copy)
  check(!bad.length, `all ${files(expected).length} files are the ${mode === 'update' ? 'new' : 'old'} version`, bad.slice(0, 5).join(', '))
  check(fs.readFileSync(join(copy, 'my own file.txt'), 'utf8') === 'mine', 'a file of your own in the folder was left alone')
  const left = join(copy, '.tuberx-update')
  const gone = !fs.existsSync(left)
  check(gone, 'the update folder was removed', gone ? '' : `${files(left).length} files left; running: ${running()}`)
}

async function cleanup(): Promise<void> {
  if (!work) return
  stopCopy()
  holder?.kill()
  await sleep(1500)
  for (const [key, file] of saved) {
    const hive = `HKCU\\Software\\Classes\\${key}`
    const r = file ? spawnSync(sys('reg.exe'), ['import', file], { windowsHide: true }) : spawnSync(sys('reg.exe'), ['delete', hive, '/f'], { windowsHide: true })
    if (file && r.status !== 0) say(`NOTE  could not restore the ${key}:// links; start your own TuberX once to repair them`)
  }
  const engineLog = join(work, 'data', 'logs', 'engine.log')
  if (failed && fs.existsSync(engineLog)) {
    fs.copyFileSync(engineLog, join(source, `update-test-${mode}-engine.log`))
    say(`The log of the test copy was kept as update-test-${mode}-engine.log`)
  }
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 1000 })
  } catch (e) {
    // Windows' own delete skips what it cannot remove, so whatever is left is what something still holds.
    const rd = spawnSync(sys('cmd.exe'), ['/d', '/c', 'rd', '/s', '/q', work], { windowsHide: true, encoding: 'utf8' })
    if (!fs.existsSync(work)) return
    const held = files(work)
    say(`NOTE  could not delete ${work}; it is safe to delete by hand`)
    say(`      ${(e as Error).message}; ${(rd.stderr ?? '').trim().split(/\r?\n/)[0]}; ${held.length} files left: ${held.slice(0, 5).join(', ')}; running: ${running()}`)
  }
}

main()
  .catch((e: Error) => check(false, e.message))
  .then(cleanup)
  .then(() => {
    say('')
    say(failed ? `RESULT: ${failed} FAILED` : 'RESULT: ALL PASSED')
    process.exit(failed ? 1 : 0)
  })
