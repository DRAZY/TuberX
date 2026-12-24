import { describe, expect, test } from 'bun:test'
import { cachedVersion, sameFile, toolMemory, type CachedTool } from '../electron/engine/toolCache'

const ffmpeg = { path: 'C:\\TuberX\\resources\\bin\\ffmpeg.exe', size: 145872384, mtimeMs: 1725256200000 }

describe('remembered tool versions (#5)', () => {
  test('an unchanged file reuses the remembered version, so nothing is started', () => {
    expect(cachedVersion({ ...ffmpeg, version: '7.1' }, { ...ffmpeg })).toBe('7.1')
  })

  test('a changed size, date or path means the tool is checked again', () => {
    const entry = { ...ffmpeg, version: '7.1' }
    expect(cachedVersion(entry, { ...ffmpeg, size: ffmpeg.size + 1 })).toBeNull()
    expect(cachedVersion(entry, { ...ffmpeg, mtimeMs: ffmpeg.mtimeMs + 1000 })).toBeNull()
    expect(cachedVersion(entry, { ...ffmpeg, path: 'C:\\Users\\a\\AppData\\Roaming\\TuberX\\bin\\ffmpeg.exe' })).toBeNull()
  })

  test('nothing remembered, a missing file, or an empty version is a check', () => {
    expect(cachedVersion(undefined, ffmpeg)).toBeNull()
    expect(cachedVersion({ ...ffmpeg, version: '7.1' }, null)).toBeNull()
    expect(cachedVersion({ ...ffmpeg, version: '' }, ffmpeg)).toBeNull()
  })

  test('sameFile compares path, size and modified time', () => {
    expect(sameFile(ffmpeg, { ...ffmpeg })).toBe(true)
    expect(sameFile(ffmpeg, { ...ffmpeg, mtimeMs: 0 })).toBe(false)
  })
})

describe('a version file that cannot be used never makes a working tool look broken', () => {
  const entry: CachedTool = { ...ffmpeg, version: '7.1' }
  const denied = () => {
    throw new Error('EPERM: operation not permitted')
  }

  test('a refused save is remembered until the app closes, and reported once', () => {
    const said: string[] = []
    const memory = toolMemory(() => ({ get: () => undefined, set: denied }), (m) => said.push(m))
    expect(() => memory.set('ffmpeg', entry)).not.toThrow()
    memory.set('deno', entry)
    expect(memory.get('ffmpeg')).toEqual(entry)
    expect(said).toEqual(['could not save the remembered tool versions, tools still work: EPERM: operation not permitted'])
  })

  test('a file that cannot be opened or read counts as nothing remembered', () => {
    const said: string[] = []
    expect(toolMemory(denied, (m) => said.push(m)).get('ffmpeg')).toBeUndefined()
    expect(toolMemory(() => ({ get: denied, set: () => {} }), (m) => said.push(m)).get('ffmpeg')).toBeUndefined()
    expect(said).toHaveLength(2)
  })

  test('a file that works is opened once, used for both, and nothing is reported', () => {
    const saved = new Map<string, CachedTool>([['deno', entry]])
    let opened = 0
    const said: string[] = []
    const memory = toolMemory(() => (opened++, { get: (n) => saved.get(n), set: (n, e) => void saved.set(n, e) }), (m) => said.push(m))
    expect(memory.get('deno')).toEqual(entry)
    memory.set('ffmpeg', entry)
    expect(saved.get('ffmpeg')).toEqual(entry)
    expect(opened).toBe(1)
    expect(said).toEqual([])
  })
})
