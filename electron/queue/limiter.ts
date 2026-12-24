/**
 * Runs at most `max` jobs at once; the rest wait their turn. Used for link lookups: each one is a yt-dlp
 * process, so a 200-video playlist must not start 200 of them (issue #5).
 *
 * Urgent jobs (a link the user just pasted) go ahead of waiting background ones (a playlist fanning out,
 * rows restored at launch). A job aborted while it waits is dropped without ever starting.
 */
export class Limiter {
  private running = 0
  private urgent: (() => void)[] = []
  private background: (() => void)[] = []

  constructor(private max: number) {}

  async run<T>(job: () => Promise<T>, opts: { urgent?: boolean; signal?: AbortSignal } = {}): Promise<T> {
    await this.slot(opts.urgent ? this.urgent : this.background, opts.signal)
    try {
      opts.signal?.throwIfAborted()
      return await job()
    } finally {
      this.running--
      this.next()
    }
  }

  private slot(line: (() => void)[], signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const enter = () => {
        signal?.removeEventListener('abort', drop)
        this.running++
        resolve()
      }
      const drop = () => {
        const at = line.indexOf(enter)
        if (at !== -1) line.splice(at, 1)
        reject(signal!.reason)
      }
      signal?.addEventListener('abort', drop, { once: true })
      line.push(enter)
      this.next()
    })
  }

  private next(): void {
    while (this.running < this.max) {
      const enter = this.urgent.shift() ?? this.background.shift()
      if (!enter) return
      enter()
    }
  }
}
