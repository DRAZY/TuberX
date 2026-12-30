import { afterEach, expect, test } from 'bun:test'
import { onSpawnTimed, run } from '../electron/engine/run'
import { pageLine, processLine, stepTimer } from '../electron/startup'

afterEach(() => onSpawnTimed(undefined))

test('each startup step is timed on its own', () => {
  let clock = 1000
  const steps = stepTimer(() => clock)
  clock += 40
  steps.mark('database')
  clock += 5
  steps.mark('queue (12 rows, 3 lookups restarted)')
  expect(steps.line()).toBe('database 40 ms, queue (12 rows, 3 lookups restarted) 5 ms')
})

test('page steps read on the launch clock, and an unknown one never looks like a real time', () => {
  const t = { navigation: 10_400, html: 0, script: 19_700, mounted: 19_900, list: 20_000, rows: 7 }
  expect(pageLine(t, 10_000)).toBe('page: load began +0.4 s, HTML read ?, script running +9.7 s, interface built +9.9 s, list shown +10.0 s (7 rows)')
})

test('process creation times, including the one that came before launch', () => {
  const metrics = [{ type: 'Browser', creationTime: 9_000 }, { type: 'Utility', name: 'Network Service', creationTime: 10_500 }]
  expect(processLine(metrics, 10_000)).toBe('processes: Browser -1.0 s, Network Service +0.5 s')
})

test('every process start is timed while startup is being watched', async () => {
  const seen: string[] = []
  onSpawnTimed((cmd) => seen.push(cmd))
  await run(process.execPath, ['-e', '0']).done
  onSpawnTimed(undefined)
  await run(process.execPath, ['-e', '0']).done
  expect(seen).toEqual([process.execPath])
})
