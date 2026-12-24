/**
 * The cancel handle of whatever a row is doing now (its lookup, then its download). A finished step closes
 * only its own handle: a lookup that starts the download must not take the download's handle away with it,
 * or Pause, Stop and Remove have nothing left to act on (issue #5).
 */
export class Aborters {
  private current = new Map<string, AbortController>()

  open(id: string): AbortController {
    const ac = new AbortController()
    this.current.set(id, ac)
    return ac
  }

  close(id: string, ac: AbortController): void {
    if (this.current.get(id) === ac) this.current.delete(id)
  }

  /** False when the row has nothing running to stop. */
  abort(id: string): boolean {
    const ac = this.current.get(id)
    ac?.abort()
    return !!ac
  }
}
