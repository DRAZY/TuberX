import type { ToolStatus } from '../../shared/types'
import { potDir, resolveTool, TOOL_NAMES, type ToolName } from './paths'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import Store from 'electron-store'
import { run } from './run'
import { tm } from '../i18n'
import { engineLog } from './log'
import { cachedVersion, type CachedTool, type ToolFingerprint } from './toolCache'

type CheckedTool = Exclude<ToolName, 'pot-helper'>

const VERSION_ARGS: Record<CheckedTool, string[]> = {
  'yt-dlp': ['--version'],
  ffmpeg: ['-version'],
  aria2c: ['--version'],
  deno: ['--version'],
}

// Only remembered versions live here: a damaged file is dropped and every tool is simply checked again.
let store: Store<Partial<Record<CheckedTool, CachedTool>>> | null = null
function cache() {
  return (store ??= new Store<Partial<Record<CheckedTool, CachedTool>>>({ name: 'tool-versions', clearInvalidConfig: true }))
}

function fingerprint(path: string): ToolFingerprint | null {
  try {
    const s = statSync(path)
    return { path, size: s.size, mtimeMs: s.mtimeMs }
  } catch {
    return null
  }
}

function parseVersion(name: CheckedTool, out: string): string | undefined {
  const first = out.split(/\r?\n/)[0] ?? ''
  switch (name) {
    case 'yt-dlp':
      return first.trim() || undefined
    case 'ffmpeg':
      return first.match(/version\s+(\S+)/)?.[1]?.replace(/-https?:.*$/, '') // builder URL suffix is noise
    case 'aria2c':
      return first.match(/version\s+(\S+)/)?.[1]
    case 'deno':
      return first.match(/deno\s+(\S+)/)?.[1]
  }
}

// Starting a tool waits for this: main opens it after the window's first paint, so a check that has to run
// (first launch, or after an update replaced a tool) never competes with drawing the window.
let startupGate: Promise<void> = Promise.resolve()
export function holdToolStartsUntil(gate: Promise<void>): void {
  startupGate = gate
}

/**
 * A tool's health. Uses the remembered version when the file is unchanged since the last good check, so a
 * normal launch starts no tool at all; `fresh` always starts it.
 */
export async function checkTool(name: CheckedTool, fresh = false): Promise<ToolStatus> {
  const path = resolveTool(name)
  if (!path) return { name, path: '', ok: false, error: tm('tool.notFound') }
  const before = fingerprint(path)
  if (!fresh) {
    const version = cachedVersion(cache().get(name), before)
    if (version) return { name, path, version, ok: true }
  }
  await startupGate
  const started = Date.now()
  try {
    const { done } = run(path, VERSION_ARGS[name], { timeoutMs: name === 'yt-dlp' ? 90000 : 15000 })
    const res = await done
    const version = parseVersion(name, res.stdout || res.stderr)
    const ok = res.code === 0 && !!version
    engineLog('tools', `${name} ${version ?? '?'} checked in ${Date.now() - started} ms`)
    if (ok && before && version) cache().set(name, { ...before, version })
    return { name, path, version, ok, error: res.code === 0 ? undefined : tm('error.exitCode', { code: res.code ?? '?' }) }
  } catch (e) {
    engineLog('tools', `${name} check failed after ${Date.now() - started} ms: ${(e as Error).message}`)
    return { name, path, ok: false, error: (e as Error).message }
  }
}

let inFlight: Promise<ToolStatus[]> | null = null

/**
 * All tools, one at a time. Startup and the window's first render both ask; they share one pass. Checks that
 * do have to start a tool run in sequence, so each antivirus scan holds the app for one file, not four at once.
 */
export function checkAllTools(fresh = false): Promise<ToolStatus[]> {
  return (inFlight ??= (async () => {
    const tools: ToolStatus[] = []
    for (const name of TOOL_NAMES) tools.push(await checkTool(name, fresh))
    const pot = potDir()
    const ok = !!pot && existsSync(join(pot, 'plugins', 'bgutil-ytdlp-pot-provider.zip')) && existsSync(join(pot, 'server', 'node_modules', 'canvas'))
    tools.push({ name: 'pot-helper', path: pot ?? '', version: ok ? 'bgutil 1.3.2' : undefined, ok, error: ok ? undefined : tm('tool.notBundled') })
    return tools
  })().finally(() => (inFlight = null)))
}
