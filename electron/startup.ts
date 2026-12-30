import type { StartupTimes } from '../shared/types'

/** Startup timings for engine.log: where a slow first launch spends its time (issue #5). */

/** Times the steps between "ready" and the window. `mark` closes the step that just ran. */
export function stepTimer(now: () => number = Date.now): { mark(name: string): void; line(): string } {
  let last = now()
  const steps: string[] = []
  return {
    mark(name) {
      const t = now()
      steps.push(`${name} ${t - last} ms`)
      last = t
    },
    line: () => steps.join(', '),
  }
}

const at = (time: number, launchedAt: number) => `${time < launchedAt ? '-' : '+'}${(Math.abs(time - launchedAt) / 1000).toFixed(1)} s`

/** The page's own milestones, on the same clock as the other startup lines. A missing one reads "?". */
export function pageLine(t: StartupTimes, launchedAt: number): string {
  const show = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? at(v, launchedAt) : '?')
  return `page: load began ${show(t.navigation)}, HTML read ${show(t.html)}, script running ${show(t.script)}, interface built ${show(t.mounted)}, list shown ${show(t.list)} (${Number(t.rows) || 0} rows)`
}

/** When Windows or macOS created each of the app's processes. */
export function processLine(metrics: { type: string; name?: string; creationTime: number }[], launchedAt: number): string {
  return `processes: ${metrics.map((m) => `${m.name || m.type} ${at(m.creationTime, launchedAt)}`).join(', ')}`
}
