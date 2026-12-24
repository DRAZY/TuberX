/** Builds release/TuberX-Windows-update-tests.zip: unzip into an extracted portable TuberX folder on Windows, then double-click a test. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'tx-pack-'))
const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'windows-update-test.ts')], target: 'node', format: 'cjs', outdir: dir, naming: 'update-test.cjs' })
if (!built.success) throw new AggregateError(built.logs, 'build failed')

const cmd = (mode: string, about: string) => ['@echo off', 'title TuberX update test', 'cd /d "%~dp0"',
  'if not exist TuberX.exe echo Put these files in the extracted TuberX portable folder, beside TuberX.exe.& pause & exit /b 1',
  `echo ${about}`, 'echo This takes about 5 minutes, longer on a slow connection. Leave the TuberX window that opens alone.',
  'set ELECTRON_RUN_AS_NODE=1', `if exist update-test-${mode}.txt del update-test-${mode}.txt`,
  `start "" /wait TuberX.exe "%~dp0update-test.cjs" ${mode}`, 'echo.', `type update-test-${mode}.txt`, 'pause', ''].join('\r\n')
const files: Record<string, string> = {
  '1 - Test a real update.cmd': cmd('update', 'Testing a real update on a temporary copy of TuberX.'),
  '2 - Test a failed update.cmd': cmd('rollback', 'Testing that a failed update puts the old version back, on a temporary copy of TuberX.'),
  'README - update tests.txt': ['TuberX update tests', '', '1. Extract the portable TuberX zip into a new folder.', '2. Extract these files into that same folder, beside TuberX.exe.',
    '3. Double-click "1 - Test a real update", then "2 - Test a failed update", one at a time.', '', 'Each works on a temporary copy with its own settings and needs about 3.5 GB of free space.',
    'Your own TuberX, its settings and its downloads are not touched. Results are saved as update-test-update.txt and', 'update-test-rollback.txt; if a test fails, send those and the engine.log file saved beside them.', ''].join('\r\n'),
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
const out = resolve(import.meta.dir, '..', 'release', 'TuberX-Windows-update-tests.zip')
mkdirSync(resolve(out, '..'), { recursive: true })
rmSync(out, { force: true })
const z = spawnSync('/usr/bin/zip', ['-q', '-X', out, 'update-test.cjs', ...Object.keys(files)], { cwd: dir, stdio: 'inherit' })
rmSync(dir, { recursive: true, force: true })
if (z.status !== 0) throw new Error('zip failed')
console.log(out)
