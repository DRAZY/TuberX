import { defineStore } from 'pinia'
import { t } from '@/lib/i18n'
import { ref } from 'vue'
import { updateProgressText } from '@/lib/update'
import type { MediaItem, ToastKind, UpdateStatus } from '@shared/types'

export type PanelName = 'none' | 'later' | 'history' | 'subs' | 'settings' | 'multilink' | 'playlist' | 'trim' | 'split' | 'rename'

export interface Toast {
  id: number
  kind: ToastKind
  message: string
  /** A button on the toast; a toast with an action stays until dismissed or acted on. */
  action?: { label: string; run: () => void }
  /** Only one toast per tag is on screen: a new one takes the place of the last. */
  tag?: string
  /** 0–100: the toast shows a progress bar and stays until the work ends or the user closes it. */
  progress?: number
}

export interface PlaylistPromptState {
  rowId: string
  media: MediaItem
}

const TOAST_MS = 4000

export const useUiStore = defineStore('ui', () => {
  const panel = ref<PanelName>('none')
  const toasts = ref<Toast[]>([])
  const playlistPrompt = ref<PlaylistPromptState | null>(null)
  const dragging = ref(false)

  let nextToastId = 1
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  /** Where the opened panel should scroll to, consumed once by the panel (the About link uses it). */
  const anchor = ref<string | null>(null)

  function open(name: PanelName, to?: string): void {
    panel.value = name
    anchor.value = to ?? null
  }

  function toggle(name: PanelName): void {
    panel.value = panel.value === name ? 'none' : name
  }

  function close(): void {
    if (panel.value === 'playlist') playlistPrompt.value = null
    panel.value = 'none'
  }

  function dismiss(id: number): void {
    const timer = timers.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.delete(id)
    }
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function toast(kind: ToastKind, message: string, action?: Toast['action'], tag?: string): void {
    if (!message) return
    if (tag) for (const old of toasts.value.filter((x) => x.tag === tag)) dismiss(old.id)
    const id = nextToastId++
    toasts.value.push({ id, kind, message, action, tag })
    if (!action) timers.set(id, setTimeout(() => dismiss(id), TOAST_MS))
  }

  let updateDownloading = false
  /**
   * An app update downloads in the background after its button is clicked: the update message becomes a progress
   * bar for as long as that takes. Closed by the user, it stays closed; Settings → About shows the same bar.
   */
  function showUpdateProgress(s: UpdateStatus): void {
    const bar = toasts.value.find((x) => x.tag === 'update' && x.progress !== undefined)
    if (s.state !== 'downloading') {
      updateDownloading = false
      if (bar) dismiss(bar.id)
      return
    }
    const progress = s.progress ?? 0
    const message = updateProgressText(progress)
    if (bar) Object.assign(bar, { progress, message })
    else if (!updateDownloading) {
      for (const old of toasts.value.filter((x) => x.tag === 'update')) dismiss(old.id)
      toasts.value.push({ id: nextToastId++, kind: 'info', message, tag: 'update', progress })
    }
    updateDownloading = true
  }

  /** Row whose finished file the trim view is editing. */
  const trimRowId = ref<string | null>(null)
  function openTrim(rowId: string): void {
    trimRowId.value = rowId
    panel.value = 'trim'
  }
  const splitRowId = ref<string | null>(null)
  function openSplit(rowId: string): void {
    splitRowId.value = rowId
    panel.value = 'split'
  }
  /** Rows the rename dialog works on: the clicked row plus the current selection when it is part of it. */
  const renameRowIds = ref<string[]>([])
  function openRename(rowIds: string[]): void {
    renameRowIds.value = rowIds
    panel.value = 'rename'
  }
  function closeTrim(): void {
    trimRowId.value = null
    if (panel.value === 'trim') panel.value = 'none'
  }

  function openPlaylist(rowId: string, media: MediaItem): void {
    playlistPrompt.value = { rowId, media }
    panel.value = 'playlist'
  }

  function closePlaylist(): void {
    playlistPrompt.value = null
    if (panel.value === 'playlist') panel.value = 'none'
  }

  function setDragging(value: boolean): void {
    dragging.value = value
  }

  /**
   * Main-process toasts land in the same stack as local ones.
   * Subscribes directly rather than via lib/ipc, which imports this store.
   */
  function bind(): () => void {
    if (typeof window === 'undefined' || !window.tuberx) return () => {}
    try {
      const offStatus = window.tuberx.on('update:status', showUpdateProgress)
      const offToast = window.tuberx.on('toast', (p) =>
        toast(p.kind, p.message, p.action === 'update' ? { label: t('update.download'), run: () => void window.tuberx.update.install() } : undefined, p.tag),
      )
      return () => {
        offStatus()
        offToast()
      }
    } catch {
      return () => {}
    }
  }

  return {
    anchor,
    trimRowId,
    openTrim,
    closeTrim,
    splitRowId,
    openSplit,
    renameRowIds,
    openRename,
    panel,
    toasts,
    showUpdateProgress,
    playlistPrompt,
    dragging,
    open,
    toggle,
    close,
    toast,
    dismiss,
    openPlaylist,
    closePlaylist,
    setDragging,
    bind,
  }
})
