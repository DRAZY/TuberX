import { expect, test } from 'bun:test'
import { quietLog } from '../electron/engine/logFilter'

const BANNER = [
  ' *** Download Progress Summary as of Sun Dec 06 18:18:44 2026 *** ',
  '===============================================================================',
  '[#e1b782 2.7MiB/3.5MiB(77%) CN:1 DL:482KiB ETA:1s]',
  'FILE: D:/Downloads/.tuberx-tmp//./VIDEO.f251.webm.part',
  '-------------------------------------------------------------------------------',
  '                                                                                ',
]

test('a minute of aria2c banners leaves one progress line per interval', () => {
  const kept: string[] = []
  let t = 0
  const log = quietLog((l) => kept.push(l), 15_000, () => t)!
  for (; t < 60_000; t += 1000) BANNER.forEach((l) => log(l))
  expect(kept).toEqual([BANNER[2], BANNER[2], BANNER[2], BANNER[2]])
})

test('everything that explains a failure is kept', () => {
  const lines = [
    'ERROR: aria2c exited with code 22',
    '[download] Destination: x.webm',
    '12/06 18:18:44 [ERROR] CUID#7 - Download aborted. URI=https://example.com',
    'Download Results:',
    'gid   |stat|avg speed  |path/URI',
    '======+====+===========+=======================================================',
    'fast: done in 27.1s',
  ]
  const kept: string[] = []
  const log = quietLog((l) => kept.push(l))!
  lines.forEach((l) => log(l))
  expect(kept).toEqual(lines)
})
