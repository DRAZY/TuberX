import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { installMode, isDeveloperIdSigned, isExtractedZip, parkedExePath, portableAssets, robocopySucceeded, verifyReleaseFile, zipApplyCommandLine, zipOutcome, RELEASE_DOWNLOAD_PREFIX, UNINSTALLER, ZIP_APPLY_SCRIPT } from '../electron/updatePlan'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { toolEntitlements } = require('../scripts/mac-sign.cjs') as { toolEntitlements: (app: string, file: string) => string | null }

const DEVID = `Executable=/Applications/TuberX.app/Contents/MacOS/TuberX
Identifier=dev.drazy.tuberx
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=28+7 location=embedded
Signature size=9000
Authority=Developer ID Application: Andre Hall (W966GFT83K)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=15 Oct 2026 at 22:00:00
TeamIdentifier=W966GFT83K`
const ADHOC = `Executable=/Applications/TuberX.app/Contents/MacOS/TuberX
Identifier=dev.drazy.tuberx
CodeDirectory v=20400 size=1234 flags=0x20002(adhoc,linker-signed) hashes=28+7 location=embedded
Signature=adhoc
TeamIdentifier=not set`

describe('install mode', () => {
  test('Mac: in place only for a Developer-ID build; an ad-hoc build gets the one-time manual download', () => {
    expect(installMode({ platform: 'darwin', packaged: true, developerIdSigned: true })).toEqual({ kind: 'mac' })
    expect(installMode({ platform: 'darwin', packaged: true, developerIdSigned: false })).toEqual({ kind: 'manual', reason: 'unsigned' })
  })
  test('Windows: installer in place; portable in place only when its folder is writable', () => {
    expect(installMode({ platform: 'win32', packaged: true })).toEqual({ kind: 'installer' })
    expect(installMode({ platform: 'win32', packaged: true, portableExe: 'D:\\TuberX.exe', portableDirWritable: true })).toEqual({ kind: 'portable' })
    expect(installMode({ platform: 'win32', packaged: true, portableExe: 'D:\\TuberX.exe', portableDirWritable: false })).toEqual({ kind: 'manual', reason: 'readonly' })
  })
  test('Windows portable zip: in place only when its folder is writable; the self-extracting exe still wins', () => {
    expect(installMode({ platform: 'win32', packaged: true, zipDir: 'D:\\Apps\\TuberX', zipDirWritable: true })).toEqual({ kind: 'zip' })
    expect(installMode({ platform: 'win32', packaged: true, zipDir: 'C:\\Program Files\\TuberX', zipDirWritable: false })).toEqual({ kind: 'manual', reason: 'readonly' })
    expect(installMode({ platform: 'win32', packaged: true, portableExe: 'D:\\TuberX.exe', portableDirWritable: true, zipDir: 'C:\\x', zipDirWritable: true })).toEqual({ kind: 'portable' })
  })
  test('dev runs and other platforms never install in place', () => {
    expect(installMode({ platform: 'darwin', packaged: false, developerIdSigned: true })).toEqual({ kind: 'manual', reason: 'dev' })
    expect(installMode({ platform: 'linux', packaged: true })).toEqual({ kind: 'manual', reason: 'unsupported' })
  })
})

describe('Developer ID detection (codesign -dv output)', () => {
  test('accepts our Developer ID Application signature', () => expect(isDeveloperIdSigned(DEVID)).toBe(true))
  test('rejects ad-hoc', () => expect(isDeveloperIdSigned(ADHOC)).toBe(false))
  test("rejects another team's Developer ID", () => {
    expect(isDeveloperIdSigned(DEVID.replaceAll('W966GFT83K', 'ABCDE12345'))).toBe(false)
  })
  test('rejects a development certificate from our team', () => {
    expect(isDeveloperIdSigned(DEVID.replace('Developer ID Application:', 'Apple Development:'))).toBe(false)
  })
  test('rejects empty output (codesign missing or failed)', () => expect(isDeveloperIdSigned('')).toBe(false))
})

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const asset = (name: string, digest?: string) => ({ name, browser_download_url: `${RELEASE_DOWNLOAD_PREFIX}v0.4.0/${name}`, digest })

describe('portable self-update', () => {
  const assets = [
    asset('TuberX-Setup-0.4.0-x64.exe'),
    asset('TuberX-Portable-0.4.0-x64.exe', `sha256:${sha('exe')}`),
    asset('TuberX-Portable-0.4.0-x64.exe.sha256'),
    asset('TuberX-0.4.0-arm64.dmg'),
  ]
  test('picks the portable exe and its .sha256, not the installer', () => {
    const r = portableAssets(assets)
    expect(r?.exe.name).toBe('TuberX-Portable-0.4.0-x64.exe')
    expect(r?.sums?.name).toBe('TuberX-Portable-0.4.0-x64.exe.sha256')
  })
  test('refuses an asset hosted anywhere but this repo’s releases', () => {
    expect(portableAssets([{ name: 'TuberX-Portable-0.4.0-x64.exe', browser_download_url: 'https://evil.example/TuberX-Portable-0.4.0-x64.exe' }])).toBeNull()
    expect(portableAssets([asset('TuberX-Setup-0.4.0-x64.exe')])).toBeNull()
  })

  const name = 'TuberX-Portable-0.4.0-x64.exe'
  const good = sha('exe')
  const sums = `${good}  ${name}\n`
  test('accepts when GitHub digest and .sha256 agree with the download', () => {
    expect(verifyReleaseFile(good, name, sums, `sha256:${good}`)).toBe(good)
  })
  test('accepts either statement alone', () => {
    expect(verifyReleaseFile(good, name, null, `sha256:${good}`)).toBe(good)
    expect(verifyReleaseFile(good, name, sums, null)).toBe(good)
  })
  test('refuses when nothing states the expected hash', () => {
    expect(() => verifyReleaseFile(good, name, null, null)).toThrow(/no checksum/)
  })
  test('refuses a mismatch against either statement', () => {
    expect(() => verifyReleaseFile(sha('tampered'), name, sums, `sha256:${good}`)).toThrow(/failed its checksum/)
    expect(() => verifyReleaseFile(sha('tampered'), name, null, `sha256:${good}`)).toThrow(/digest GitHub recorded/)
    expect(() => verifyReleaseFile(good, name, sums, `sha256:${sha('other')}`)).toThrow(/digest GitHub recorded/)
  })
  test('refuses a .sha256 that lists a different file', () => {
    expect(() => verifyReleaseFile(good, name, `${good}  TuberX-Portable-0.3.0-x64.exe\n`, `sha256:${good}`)).toThrow(/does not list/)
  })
  test('parks the old exe beside the new one', () => expect(parkedExePath('D:\\Apps\\TuberX.exe')).toBe('D:\\Apps\\TuberX.exe.old'))
})

describe('mac-sign hook: per-tool entitlements', () => {
  const appPath = '/tmp/release/mac-arm64/TuberX.app'
  const res = (...p: string[]) => join(appPath, 'Contents', 'Resources', ...p)
  test('deno gets the JIT profile, every other bundled tool the empty one', () => {
    expect(toolEntitlements(appPath, res('bin', 'deno'))).toMatch(/entitlements\.mac\.deno\.plist$/)
    for (const f of [res('bin', 'ffmpeg'), res('bin', 'aria2c'), res('bin', 'yt-dlp', 'yt-dlp'), res('bin', 'yt-dlp', '_internal', 'Python.framework'), res('pot', 'server', 'node_modules', 'canvas', 'build', 'Release', 'canvas.node')])
      expect(toolEntitlements(appPath, f)).toMatch(/entitlements\.mac\.tool\.plist$/)
  })
  test('Electron itself keeps electron-builder’s entitlements', () => {
    expect(toolEntitlements(appPath, appPath)).toBeNull()
    expect(toolEntitlements(appPath, join(appPath, 'Contents', 'Frameworks', 'TuberX Helper (Renderer).app'))).toBeNull()
    expect(toolEntitlements(appPath, res('app.asar'))).toBeNull()
  })
})

describe('portable zip self-update (0.3.16 on)', () => {
  test('an install folder with the NSIS uninstaller is the installer build, one without is the extracted zip', () => {
    const installed = new Set([`C:\\Users\\a\\AppData\\Local\\Programs\\TuberX\\${UNINSTALLER}`])
    expect(isExtractedZip('C:\\Users\\a\\AppData\\Local\\Programs\\TuberX', (p) => installed.has(p))).toBe(false)
    expect(isExtractedZip('C:\\Users\\a\\AppData\\Local\\Programs\\TuberX\\', (p) => installed.has(p))).toBe(false)
    expect(isExtractedZip('D:\\Apps\\TuberX', (p) => installed.has(p))).toBe(true)
  })
  test('picks the portable zip and its .sha256, never the Mac zip or the installer', () => {
    const assets = [
      asset('TuberX-Setup-0.4.0-x64.exe'),
      asset('TuberX-0.4.0-arm64-mac.zip'),
      asset('TuberX-Portable-0.4.0-x64.zip'),
      asset('TuberX-Portable-0.4.0-x64.zip.sha256'),
    ]
    const r = portableAssets(assets, 'x64', 'zip')
    expect(r?.exe.name).toBe('TuberX-Portable-0.4.0-x64.zip')
    expect(r?.sums?.name).toBe('TuberX-Portable-0.4.0-x64.zip.sha256')
    expect(portableAssets(assets, 'x64', 'exe')).toBeNull()
  })
  test('the apply script takes every path as an argument and uses absolute system tools', () => {
    expect(ZIP_APPLY_SCRIPT).toContain('\r\n')
    expect(ZIP_APPLY_SCRIPT).toContain('DisableDelayedExpansion')
    for (const tool of ['tasklist.exe', 'find.exe', 'ping.exe', 'robocopy.exe']) expect(ZIP_APPLY_SCRIPT).toContain(`%SystemRoot%\\System32\\${tool}`)
    expect(ZIP_APPLY_SCRIPT).toContain('"%~2" "%~3"')
    expect(ZIP_APPLY_SCRIPT).not.toMatch(/\/(MIR|PURGE|MOV|MOVE)\b/i) // never deletes from the app folder
    expect(ZIP_APPLY_SCRIPT).toContain('start "" /D "%~3" "%~3\\TuberX.exe"') // started in its own folder, not the one it has to delete
  })
  test('the launcher starts the script in its own hidden console and keeps each path whole', () => {
    const line = zipApplyCommandLine('C:\\Windows\\System32\\cmd.exe', 4242, 'D:\\My Apps\\TuberX\\.tuberx-update\\app', 'D:\\My Apps\\TuberX', 'D:\\a&b %x%\\apply.log', 'D:\\a&b %x%\\old')
    expect(line).toBe('/d /s /c "start "" /b "C:\\Windows\\System32\\cmd.exe" /d /c .\\apply.cmd 4242 "D:\\My Apps\\TuberX\\.tuberx-update\\app" "D:\\My Apps\\TuberX" "D:\\a&b %x%\\apply.log" "D:\\a&b %x%\\old""')
    expect(zipApplyCommandLine('a"b', 1, 'c', 'd', 'e', 'f')).toBe('/d /s /c "start "" /b "ab" /d /c .\\apply.cmd 1 "c" "d" "e" "f""')
  })
  test('the script is never started detached: without a console its pipes and redirections do not reach the tools', async () => {
    const source = await Bun.file(new URL('../electron/appUpdate.ts', import.meta.url)).text()
    expect(source).toContain('zipApplyCommandLine(cmdExe')
    expect(source).not.toContain('detached: true')
  })
  test('a failed copy puts the old files back before TuberX starts, and a TuberX that never closed is not copied over', () => {
    const at = (s: string) => {
      const i = ZIP_APPLY_SCRIPT.indexOf(s)
      expect(i).toBeGreaterThan(-1)
      return i
    }
    expect(at('if %rc% LSS 8 goto launch')).toBeLessThan(at('"%~5" "%~3"'))
    expect(at('"%~5" "%~3"')).toBeLessThan(at('\r\n:launch'))
    expect(at('\r\n:launch')).toBeLessThan(at('start ""'))
    expect(ZIP_APPLY_SCRIPT).toContain('GEQ 120 goto running')
    expect(ZIP_APPLY_SCRIPT).not.toContain('timeout.exe') // quits when its input is not a keyboard
    expect(ZIP_APPLY_SCRIPT).toContain('"%~5" "%~3" /E /R:20') // no /IS: a file still held but unchanged is not a failure
  })
  test('the log says which version the folder holds', () => {
    expect(zipOutcome('robocopy exit 3 after waiting 1 s')).toBe('applied')
    expect(zipOutcome('robocopy exit 9 after waiting 1 s\r\nrestore exit 1')).toBe('restored')
    expect(zipOutcome('robocopy exit 9 after waiting 1 s\r\nrestore exit 8')).toBe('incomplete')
    expect(zipOutcome('robocopy exit 9 after waiting 1 s')).toBe('incomplete') // the restore was cut short
    expect(zipOutcome('still running after 120 s')).toBe('stillRunning')
    expect(zipOutcome('')).toBe('incomplete')
  })
  test('robocopy 0-7 finished, 8 and above failed', () => {
    for (const c of [0, 1, 2, 3, 7]) expect(robocopySucceeded(c)).toBe(true)
    for (const c of [8, 16, -1, Number.NaN]) expect(robocopySucceeded(c)).toBe(false)
  })
})
