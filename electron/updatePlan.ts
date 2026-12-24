import { expectedSha256 } from './engine/checksum'

/**
 * Pure decisions behind app updates (no Electron imports, so they are unit-tested in tests/updatePlan.test.ts).
 */

/** Apple Team ID the Developer ID builds are signed with. */
export const TEAM_ID = 'W966GFT83K'

/**
 * How an update gets onto this machine.
 * - installer: Windows NSIS build; electron-updater downloads and runs the installer silently, then relaunches.
 * - mac: Developer-ID-signed Mac build; electron-updater + Squirrel.Mac swap the bundle and relaunch.
 * - portable: Windows self-extracting portable exe (0.3.15 and earlier) in a writable folder; TuberX swaps the exe.
 * - zip: Windows portable zip, extracted once into a writable folder; TuberX downloads and verifies the new zip,
 *   extracts it beside the app, and a small script copies it over the app folder once TuberX has exited.
 * - manual: open the release page; `reason` says why, so the UI can explain it.
 */
export type InstallMode =
  | { kind: 'installer' | 'mac' | 'portable' | 'zip' }
  | { kind: 'manual'; reason: ManualReason }
export type ManualReason = 'unsigned' | 'readonly' | 'dev' | 'unsupported'

export interface InstallEnv {
  platform: NodeJS.Platform
  packaged: boolean
  /** Windows portable: the exe the user started (PORTABLE_EXECUTABLE_FILE), else undefined. */
  portableExe?: string
  /** Windows portable zip: the folder holding TuberX.exe, when the build was not installed by the NSIS installer. */
  zipDir?: string
  /** Windows portable zip: can TuberX write to its own folder? */
  zipDirWritable?: boolean
  /** macOS: is the running bundle signed with our Developer ID? */
  developerIdSigned?: boolean
  /** Windows portable: can TuberX write next to its exe? */
  portableDirWritable?: boolean
}

export function installMode(env: InstallEnv): InstallMode {
  if (!env.packaged) return { kind: 'manual', reason: 'dev' }
  if (env.platform === 'win32') {
    if (env.portableExe) return env.portableDirWritable ? { kind: 'portable' } : { kind: 'manual', reason: 'readonly' }
    if (env.zipDir) return env.zipDirWritable ? { kind: 'zip' } : { kind: 'manual', reason: 'readonly' }
    return { kind: 'installer' }
  }
  if (env.platform === 'darwin') {
    // Squirrel.Mac installs an update only when it satisfies the running app's designated requirement. An ad-hoc
    // build's requirement is its own cdhash, which no other build can match, so ad-hoc builds update by hand once.
    return env.developerIdSigned ? { kind: 'mac' } : { kind: 'manual', reason: 'unsigned' }
  }
  return { kind: 'manual', reason: 'unsupported' }
}

/**
 * Read `codesign -dv --verbose=2 <app>` output (codesign prints it on stderr): true only for a real Developer ID
 * Application signature from our team, never for ad-hoc or another team's certificate.
 */
export function isDeveloperIdSigned(codesignDisplay: string, teamId = TEAM_ID): boolean {
  if (/^Signature=adhoc$/m.test(codesignDisplay)) return false
  const team = codesignDisplay.match(/^TeamIdentifier=(\S+)$/m)?.[1]
  const leaf = codesignDisplay.match(/^Authority=(.+)$/m)?.[1] ?? ''
  return team === teamId && leaf.startsWith('Developer ID Application:') && leaf.endsWith(`(${teamId})`)
}

export interface ReleaseAsset {
  name: string
  browser_download_url: string
  /** "sha256:<hex>", recorded by GitHub when the asset was uploaded. */
  digest?: string | null
  size?: number
}

/** Releases are published from github.com/DRAZY/TuberX only; anything else is refused before download. */
export const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/DRAZY/TuberX/releases/download/'

/**
 * The NSIS installer leaves its uninstaller beside TuberX.exe; the portable zip has none. So a packaged Windows
 * build without one, and not started by the self-extracting launcher, is the extracted zip.
 */
export const UNINSTALLER = 'Uninstall TuberX.exe'
export function isExtractedZip(exeDir: string, exists: (p: string) => boolean): boolean {
  return !exists(`${exeDir.replace(/[\\/]+$/, '')}\\${UNINSTALLER}`)
}

/** A portable download in a release (TuberX-Portable-<version>-x64.zip, or .exe up to 0.3.15) and its .sha256. */
export function portableAssets(assets: ReleaseAsset[], arch = 'x64', ext: 'exe' | 'zip' = 'exe'): { exe: ReleaseAsset; sums: ReleaseAsset | null } | null {
  const exe = assets.find((a) => new RegExp(`^TuberX-Portable-[\\w.-]+-${arch}\\.${ext}$`).test(a.name))
  if (!exe || !exe.browser_download_url.startsWith(RELEASE_DOWNLOAD_PREFIX)) return null
  const sums = assets.find((a) => a.name === `${exe.name}.sha256` && a.browser_download_url.startsWith(RELEASE_DOWNLOAD_PREFIX)) ?? null
  return { exe, sums }
}

/**
 * Accept a downloaded release file only when its SHA-256 matches every published statement of it: GitHub's asset
 * digest and the release's `<name>.sha256` file. At least one must exist; with neither, nothing is installed.
 */
export function verifyReleaseFile(actualSha256: string, fileName: string, sumsText: string | null, apiDigest: string | null | undefined): string {
  const actual = actualSha256.toLowerCase()
  const api = apiDigest?.startsWith('sha256:') ? apiDigest.slice(7).toLowerCase() : null
  const listed = sumsText != null ? expectedSha256(sumsText, fileName) : null
  if (sumsText != null && !listed) throw new Error(`${fileName}.sha256 does not list ${fileName}; update not installed`)
  if (!api && !listed) throw new Error(`the release publishes no checksum for ${fileName}; update not installed`)
  if (listed && listed !== actual) throw new Error(`${fileName} failed its checksum (.sha256 says ${listed.slice(0, 12)}…, download is ${actual.slice(0, 12)}…); update not installed`)
  if (api && api !== actual) throw new Error(`${fileName} does not match the digest GitHub recorded (${api.slice(0, 12)}… vs ${actual.slice(0, 12)}…); update not installed`)
  return actual
}

/** Where the portable exe being replaced is parked until the next start deletes it. */
export function parkedExePath(exe: string): string {
  return `${exe}.old`
}

/** The portable zip's working folder inside the app folder: download, extracted copy, apply script and its log. */
export const ZIP_UPDATE_DIR = '.tuberx-update'

/**
 * Applies a downloaded portable zip once TuberX has exited. Arguments: %1 TuberX's process id, %2 the extracted
 * new version, %3 the app folder, %4 a log the next start copies into engine.log, %5 copies of the files being
 * replaced. Paths arrive as arguments and
 * never as script text, so a folder name containing % or & is not read as batch syntax. It waits up to two
 * minutes for the process to go, then robocopy retries any file still held; robocopy adds and overwrites and
 * never deletes anything in the app folder. If any file could not be copied, the old files are put back, so the
 * folder never holds two versions; if TuberX never exits, nothing is copied. TuberX is started again either way.
 * Putting back skips files that still match their copy (no /IS): the one that was refused is usually still held
 * and never changed. The wait is a ping because timeout.exe quits at once when it has no console input.
 */
export const ZIP_APPLY_SCRIPT = [
  '@echo off',
  'setlocal DisableDelayedExpansion',
  'set /a tries=0',
  ':wait',
  '"%SystemRoot%\\System32\\tasklist.exe" /FI "PID eq %~1" /NH 2>NUL | "%SystemRoot%\\System32\\find.exe" " %~1 " >NUL',
  'if errorlevel 1 goto copy',
  'set /a tries+=1',
  'if %tries% GEQ 120 goto running',
  '"%SystemRoot%\\System32\\ping.exe" -n 2 127.0.0.1 >NUL',
  'goto wait',
  ':copy',
  '"%SystemRoot%\\System32\\robocopy.exe" "%~2" "%~3" /E /IS /IT /R:20 /W:1 /NP /NFL /NDL /NJH /NJS >NUL',
  'set rc=%ERRORLEVEL%',
  '>"%~4" echo robocopy exit %rc% after waiting %tries% s',
  'if %rc% LSS 8 goto launch',
  '"%SystemRoot%\\System32\\robocopy.exe" "%~5" "%~3" /E /R:20 /W:1 /NP /NFL /NDL /NJH /NJS >NUL',
  'set rc=%ERRORLEVEL%',
  '>>"%~4" echo restore exit %rc%',
  'goto launch',
  ':running',
  '>"%~4" echo still running after %tries% s',
  ':launch',
  'start "" /D "%~3" "%~3\\TuberX.exe"', // without /D TuberX would sit in the working folder, which Windows then refuses to delete
  'exit /b 0',
  '',
].join('\r\n')

/** robocopy exit codes 0-7 mean the copy finished (with or without changes); 8 and above mean files failed. */
export function robocopySucceeded(code: number): boolean {
  return Number.isInteger(code) && code >= 0 && code < 8
}

/**
 * What the apply script's log says happened: the new version is in, the old one was put back, nothing was
 * touched because TuberX never closed, or neither version is whole (including a log that cannot be read).
 */
export type ZipOutcome = 'applied' | 'restored' | 'stillRunning' | 'incomplete'
export function zipOutcome(log: string): ZipOutcome {
  const code = (re: RegExp) => Number(log.match(re)?.[1] ?? NaN)
  if (/^still running/m.test(log)) return 'stillRunning'
  if (robocopySucceeded(code(/robocopy exit (\d+)/))) return 'applied'
  return robocopySucceeded(code(/restore exit (\d+)/)) ? 'restored' : 'incomplete'
}

/** File name of ZIP_APPLY_SCRIPT inside the working folder, which must be the current folder when it is started. */
export const ZIP_APPLY_FILE = 'apply.cmd'

/**
 * cmd.exe arguments (passed verbatim) for a launcher that starts ZIP_APPLY_SCRIPT and ends at once.
 * The script has to outlive TuberX and still have a console. Node's `detached` gives it none: each tool it runs then
 * gets a console of its own instead of the script's pipes, and `find` waits for typing forever (0.3.16 to 0.3.18 never
 * came back from an update). So the launcher is an ordinary hidden child, and `start /b` leaves the script behind in
 * the launcher's hidden console. The script is named relative to the current folder: a command that does not begin with
 * a quote keeps the quotes around its arguments.
 */
export function zipApplyCommandLine(cmdExe: string, pid: number, from: string, to: string, log: string, backup: string): string {
  const q = (s: string) => `"${s.replace(/"/g, '')}"`
  return `/d /s /c "start "" /b ${q(cmdExe)} /d /c .\\${ZIP_APPLY_FILE} ${pid} ${q(from)} ${q(to)} ${q(log)} ${q(backup)}"`
}
