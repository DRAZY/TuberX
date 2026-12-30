import { nextTick } from 'vue'
import { hasBridge } from '@/lib/ipc'

const marks = { script: 0, mounted: 0 }

/** Called from main.ts as the page starts and once the interface is built. */
export function markStartup(step: keyof typeof marks): void {
  marks[step] = Date.now()
}

/** Tell the main process when each step happened, once the list is on the page. It goes to engine.log only. */
export async function reportStartup(rows: number): Promise<void> {
  if (!hasBridge()) return
  await nextTick()
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const html = nav?.responseEnd ? performance.timeOrigin + nav.responseEnd : 0
  await window.tuberx.app.started({ navigation: performance.timeOrigin, html, ...marks, list: Date.now(), rows }).catch(() => {})
}
