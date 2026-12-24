/**
 * Keeps engine.log readable. aria2c prints a six-line progress banner every second, which was 84 % of a real
 * user's log (issue #5) and rotated the useful lines away. Banner decoration is dropped and progress is kept
 * to one line per interval, enough to see a transfer slow down or stop. Everything else passes untouched.
 */
const BANNER = /^\s*$|^\s*\*\*\* Download Progress Summary as of |^=+$|^-+$|^FILE: /
const PROGRESS = /^\[#[0-9a-f]+ |^\s*TXP\|/

export function quietLog(log: ((line: string) => void) | undefined, everyMs = 15_000, now: () => number = Date.now): ((line: string) => void) | undefined {
  if (!log) return undefined
  let last = -Infinity
  return (line) => {
    if (BANNER.test(line)) return
    if (PROGRESS.test(line)) {
      const t = now()
      if (t - last < everyMs) return
      last = t
    }
    log(line)
  }
}
