import { expect, test } from 'bun:test'
import { Limiter } from '../electron/queue/limiter'

const tick = () => new Promise<void>((r) => setTimeout(r, 0))
/** Jobs that finish only when told to, recording the order they started in. */
function bench(max: number) {
  const limiter = new Limiter(max)
  const started: string[] = []
  const finish = new Map<string, () => void>()
  const add = (name: string, opts: { urgent?: boolean; signal?: AbortSignal } = {}) =>
    limiter.run(() => new Promise<string>((r) => { started.push(name); finish.set(name, () => r(name)) }), opts)
  return { started, finish, add }
}

test('a 200-link playlist never has more than the cap running, and every link runs', async () => {
  const limiter = new Limiter(4)
  let now = 0
  let peak = 0
  const out = await Promise.all(Array.from({ length: 200 }, (_, i) => limiter.run(async () => {
    peak = Math.max(peak, ++now)
    await tick()
    now--
    return i
  })))
  expect(peak).toBe(4)
  expect(out).toHaveLength(200)
})

test('a pasted link goes ahead of a playlist still waiting', async () => {
  const { started, finish, add } = bench(1)
  void add('p1'); void add('p2'); void add('pasted', { urgent: true })
  await tick()
  finish.get('p1')!()
  await tick()
  expect(started).toEqual(['p1', 'pasted'])
})

test('a link removed while waiting never starts and does not hold a slot', async () => {
  const { started, finish, add } = bench(1)
  const ac = new AbortController()
  void add('a')
  const dropped = add('b', { signal: ac.signal }).catch(() => 'dropped')
  void add('c')
  ac.abort()
  expect(await dropped).toBe('dropped')
  finish.get('a')!()
  await tick()
  expect(started).toEqual(['a', 'c'])
})

test('a failed lookup frees its slot', async () => {
  const limiter = new Limiter(1)
  await expect(limiter.run(async () => { throw new Error('no') })).rejects.toThrow('no')
  expect(await limiter.run(async () => 'next')).toBe('next')
})
