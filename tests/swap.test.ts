import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previousCopy, restoreInterruptedSwap, swapIn } from '../electron/engine/swap'

let dir = ''
let target = ''
let staging = ''
const make = (path: string, version: string) => { mkdirSync(path); writeFileSync(join(path, 'v'), version) }
const version = (path: string) => readFileSync(join(path, 'v'), 'utf8')
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tuberx-swap-'))
  target = join(dir, 'yt-dlp')
  staging = join(dir, 'yt-dlp.new')
  make(staging, 'new')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('the new copy replaces the old one and nothing is left over', async () => {
  make(target, 'old')
  await swapIn(staging, target)
  expect(version(target)).toBe('new')
  expect(existsSync(previousCopy(target))).toBe(false)
  expect(existsSync(staging)).toBe(false)
})

test('a first install has no old copy to move', async () => {
  await swapIn(staging, target)
  expect(version(target)).toBe('new')
})

test('the old copy goes back when the new one cannot be moved in', async () => {
  make(target, 'old')
  const rename = ((from: string, to: string) => {
    if (from === staging) throw new Error('EPERM')
    renameSync(from, to)
  }) as typeof renameSync
  await expect(swapIn(staging, target, { tries: 2, waitMs: 1, rename })).rejects.toThrow('EPERM')
  expect(version(target)).toBe('old')
})

test('a yt-dlp in use is left whole', async () => {
  make(target, 'old')
  const rename = (() => { throw new Error('EBUSY') }) as typeof renameSync
  await expect(swapIn(staging, target, { tries: 2, waitMs: 1, rename })).rejects.toThrow('EBUSY')
  expect(version(target)).toBe('old')
})

test('a move refused for a moment is tried again', async () => {
  make(target, 'old')
  let refusals = 2
  const rename = ((from: string, to: string) => {
    if (refusals-- > 0) throw new Error('EPERM')
    renameSync(from, to)
  }) as typeof renameSync
  await swapIn(staging, target, { waitMs: 1, rename })
  expect(version(target)).toBe('new')
})

test('an interrupted swap is undone at the next launch', () => {
  make(previousCopy(target), 'old')
  expect(restoreInterruptedSwap(target)).toBe(true)
  expect(version(target)).toBe('old')
})
