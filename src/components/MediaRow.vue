<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { QueueRow } from '@shared/types'
import { formatBytes, formatDuration, heightLabel, takesAudioLanguage } from '@shared/normalize'
import { formatEta } from '@/lib/paths'
import { bestVideoHeight, bestVideoOption, qualityBadge } from '@/lib/formats'
import Icon from '@/components/Icon.vue'
import Spinner from '@/components/Spinner.vue'
import FormatSelect from '@/components/FormatSelect.vue'
import { useQueueStore } from '@/stores/queue'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import { locale, t } from '@/lib/i18n'
import type { MessageKey } from '@shared/i18n'

const props = defineProps<{ row: QueueRow }>()

const queue = useQueueStore()
const ui = useUiStore()

const thumbBroken = ref(false)

const media = computed(() => props.row.media)
const selected = computed(() => queue.isSelected(props.row.id))
const settingsStore = useSettingsStore()
/** Settings → Window → Compact rows: the same row on one line, with the details in the title's tooltip. */
const compact = computed(() => settingsStore.settings.compactRows)
const isAudioOutput = computed(() => /\.(mp3|m4a|wav|m4r|srt|vtt)$/i.test(props.row.outputPath ?? ''))
const status = computed(() => props.row.status)

const formats = computed(() => media.value?.formats ?? [])

/**
 * A stored formatId can go stale when the extractor returns a different rung set
 * on a refetch. Fall back to the media's own default so the select never renders
 * blank; reconcileFormat() writes the fallback back once the user touches the row.
 */
const effectiveFormatId = computed(() => {
  const stored = props.row.formatId
  if (stored && formats.value.some((f) => f.id === stored)) return stored
  const fallback = media.value?.defaultFormatId
  if (fallback && formats.value.some((f) => f.id === fallback)) return fallback
  return formats.value[0]?.id ?? ''
})

const selectedFormat = computed(() => formats.value.find((f) => f.id === effectiveFormatId.value))
const sizeHint = computed(() => formatBytes(selectedFormat.value?.filesize))

/** The audio language picker: only for a video that has dubs, and only for an output that has audio. */
const languages = computed(() => media.value?.audioLanguages ?? [])
const showLanguages = computed(() => languages.value.length > 1 && !!selectedFormat.value && takesAudioLanguage(selectedFormat.value.kind))
/** "" is the site's default track. A dub that a refetch dropped falls back to it, as the engine does. */
const effectiveLanguage = computed(() => (languages.value.some((l) => l.code === props.row.audioLanguage && !l.original) ? props.row.audioLanguage! : ''))
const languageChoices = computed(() => {
  let names: Intl.DisplayNames | undefined
  try {
    names = new Intl.DisplayNames([locale.value], { type: 'language' })
  } catch {
    /* the extractor's English names below */
  }
  const named = (code: string, fallback: string) => {
    try {
      return names?.of(code) ?? fallback
    } catch {
      return fallback
    }
  }
  const original = languages.value.find((l) => l.original)
  return [
    { value: '', label: original ? t('row.audioOriginal', { language: named(original.code, original.name) }) : t('row.audioDefault') },
    ...languages.value
      .filter((l) => !l.original)
      .map((l) => ({ value: l.code, label: named(l.code, l.name) }))
      .sort((a, b) => a.label.localeCompare(b.label, locale.value)),
  ]
})

const languageLabel = computed(() => languageChoices.value.find((c) => c.value === effectiveLanguage.value)?.label ?? '')

/** The top rung the extractor offered; "best" carries no height of its own. */
const bestHeight = computed(() => bestVideoHeight(formats.value))
const badge = computed(() => qualityBadge(selectedFormat.value, bestHeight.value))

/** Only shown when the pick is a specific rung below the best available one. */
const upgradeHint = computed(() => {
  const opt = selectedFormat.value
  if (!opt || opt.kind !== 'video' || !opt.height) return ''
  const best = bestHeight.value
  if (!best || opt.height >= best) return ''
  return t('row.upTo', { height: heightLabel(best) })
})

const busy = computed(
  () => status.value === 'downloading' || status.value === 'converting' || status.value === 'queued',
)
const formatLocked = computed(() => busy.value || status.value === 'fetching')

const title = computed(() => media.value?.title ?? props.row.url)

const meta = computed(() => {
  const m = media.value
  if (!m) return props.row.url
  return [m.uploader, formatDuration(m.duration), m.extractor].filter(Boolean).join(' · ')
})

const progress = computed(() => props.row.progress)
const percent = computed(() => Math.max(0, Math.min(100, progress.value?.percent ?? 0)))

/** Post-processing passes, each a full rewrite of the file, named so a long one is not a mystery. */
const STAGE_KEY: Record<string, MessageKey> = {
  merge: 'stage.merge',
  convert: 'stage.convert',
  subs: 'stage.subs',
  tag: 'stage.tag',
  cover: 'stage.cover',
  move: 'stage.move',
}
const postProcessing = computed(() => !!progress.value && progress.value.stage !== 'download')

// Elapsed time in the current pass, and how long since the engine last reported anything: a transfer
// that has gone quiet says so instead of showing its last speed forever.
const stageSince = ref(0)
const lastReport = ref(0)
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | undefined
watch(
  () => [progress.value, props.row.retryAt] as const,
  ([p, retryAt], prev) => {
    now.value = Date.now()
    lastReport.value = now.value
    if (p?.stage !== prev?.[0]?.stage) stageSince.value = now.value
    if (ticker) clearInterval(ticker)
    ticker = undefined
    if (p || retryAt) ticker = setInterval(() => (now.value = Date.now()), 1000)
  },
  { immediate: true },
)
onUnmounted(() => ticker && clearInterval(ticker))
const quietFor = computed(() => Math.round((now.value - lastReport.value) / 1000))
/** Countdown to the automatic retry after a sign-in check; driven by the one-second ticker above. */
const retryCountdown = computed(() => {
  const at = props.row.retryAt
  if (!at || status.value !== 'failed') return ''
  const seconds = Math.max(0, Math.ceil((at - now.value) / 1000))
  return t('row.botRetry', { seconds, attempt: props.row.retryAttempt ?? 1, total: props.row.retryTotal ?? 1 })
})

const progressLine = computed(() => {
  const p = progress.value
  if (!p) return ''
  if (p.stage !== 'download') {
    const secs = Math.max(0, Math.round((now.value - stageSince.value) / 1000))
    const label = t(STAGE_KEY[p.stage] ?? 'stage.processing')
    return secs >= 3 ? `${label} · ${secs} s` : label
  }
  const size = p.totalBytes ? `${formatBytes(p.downloadedBytes ?? 0)} / ${formatBytes(p.totalBytes)}` : ''
  const via = p.downloader === 'aria2c' ? 'aria2' : ''
  const part = p.part && p.part.count > 1 ? t('row.file', { index: p.part.index, count: p.part.count }) : ''
  if (quietFor.value >= 8) return [t('row.noData', { n: quietFor.value }), size, part, via].filter(Boolean).join(' · ')
  const speed = p.speed ? `${formatBytes(p.speed)}/s` : ''
  const eta = formatEta(p.eta)
  return [speed, eta && t('row.left', { eta }), size, part, via].filter(Boolean).join(' · ')
})

const playlistCount = computed(() => media.value?.entries?.length ?? 0)

/** A playlist row has no format of its own; it is expanded into real rows. */
const isPlaylistRow = computed(() => !!media.value?.isPlaylist && playlistCount.value > 0)

function onRowClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  if (target?.closest('button, select, a, input, textarea, optgroup, option')) return
  if (e.ctrlKey || e.metaKey || e.shiftKey) queue.toggle(props.row.id)
  else queue.select(props.row.id)
}

/** Persist the fallback so main and the renderer agree once the user engages. */
function reconcileFormat(): void {
  const effective = effectiveFormatId.value
  if (!effective || props.row.formatId === effective) return
  void queue.setFormat(props.row.id, effective)
}

function chooseBest(): void {
  const best = bestVideoOption(formats.value)
  if (best) void queue.setFormat(props.row.id, best.id)
}

function openPlaylist(): void {
  if (media.value) ui.openPlaylist(props.row.id, media.value)
}
</script>

<template>
  <!--
    flex-wrap plus a fixed-width control column: below roughly 520px of row width
    the controls drop onto their own line instead of squeezing the title away.
  -->
  <li
    :data-row-id="row.id"
    class="group relative flex border-b border-tx-border px-4 transition-colors hover:bg-tx-row/60"
    :class="[compact ? 'items-center gap-x-2 py-1' : 'flex-wrap items-start gap-x-3 gap-y-2 py-2.5', selected ? 'bg-tx-row ring-1 ring-inset ring-tx-accent/60' : '']"
    @click="onRowClick"
    @dblclick="status === 'done' && row.outputPath ? queue.open(row.outputPath) : undefined"
  >
    <!-- Thumbnail with its quality badge -->
    <div
      class="relative flex shrink-0 items-center justify-center overflow-hidden rounded bg-tx-row"
      :class="compact ? 'h-6 w-[42px]' : 'h-[54px] w-24'"
    >
      <img
        v-if="media?.thumbnail && !thumbBroken"
        :src="media.thumbnail"
        alt=""
        class="h-full w-full object-cover"
        @error="thumbBroken = true"
      />
      <Icon v-else name="play" :size="compact ? 12 : 20" class="text-tx-muted/60" />

      <span
        v-if="badge && !isPlaylistRow && !compact"
        class="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 py-px text-[9px] font-semibold leading-tight text-white"
      >
        {{ badge }}
      </span>
    </div>

    <!-- Title, meta, error and pills take whatever width is left -->
    <div class="flex-1" :class="compact ? 'min-w-[72px] basis-[140px]' : 'min-w-0 basis-[150px]'">
      <p class="text-[13px] leading-snug text-tx-text" :class="compact ? 'truncate' : 'tx-clamp-2'" :title="compact ? `${title}\n${meta}` : title">{{ title }}</p>
      <p v-if="!compact" class="mt-0.5 truncate text-[11px] text-tx-muted">{{ meta }}</p>

      <p
        v-if="status === 'failed'"
        class="text-[11px] leading-snug"
        :class="[compact ? 'truncate' : 'mt-0.5 line-clamp-3 break-words', retryCountdown ? 'text-amber-400' : 'text-red-400']"
        :title="row.error ?? t('row.downloadFailed')"
      >
        {{ retryCountdown || row.error || t('row.downloadFailed') }}
      </p>

      <div v-if="media && !compact" class="mt-1 flex flex-wrap items-center gap-1.5">
        <button
          v-if="media.playlistUrl || (media.isPlaylist && playlistCount)"
          type="button"
          class="flex items-center gap-1 rounded-full border border-tx-border px-1.5 py-px text-[10px] text-tx-muted hover:border-tx-accent hover:text-tx-text"
          :title="media.isPlaylist ? t('row.pickVideosTitle') : t('row.partOfPlaylist')"
          @click="openPlaylist"
        >
          <Icon name="playlist" :size="10" />
          {{ media.isPlaylist ? t('row.playlistCount', { n: playlistCount }) : t('row.partOfPlaylist') }}
        </button>

        <span
          v-if="media.requiresLogin"
          class="flex items-center gap-1 rounded-full border border-amber-500/40 px-1.5 py-px text-[10px] text-amber-400"
          :title="t('row.loginRequiredTitle')"
        >
          <Icon name="lock" :size="10" />
          {{ t('row.loginRequired') }}
        </span>
      </div>
    </div>

    <!-- Compact: the pills above, as icons -->
    <button
      v-if="compact && media?.playlistUrl && !isPlaylistRow"
      type="button"
      class="shrink-0 text-tx-muted hover:text-tx-text"
      :title="t('row.partOfPlaylist')"
      :aria-label="t('row.partOfPlaylist')"
      @click="openPlaylist"
    >
      <Icon name="playlist" :size="12" />
    </button>
    <span v-if="compact && media?.requiresLogin" class="shrink-0 text-amber-400" :title="t('row.loginRequiredTitle')">
      <Icon name="lock" :size="12" />
    </span>

    <!-- Fixed control column: format on top, action underneath. Compact puts them side by side,
         remove last; its pickers are as wide as their text; in a narrow window the language gives way before the format. -->
    <div class="ml-auto flex" :class="compact ? 'min-w-0 items-center gap-1.5' : 'w-[230px] shrink-0 flex-col items-end gap-1'">
      <div :class="compact ? 'contents' : 'flex w-full items-center justify-end gap-1.5'">
        <button v-if="isPlaylistRow" type="button" class="tx-btn-accent" @click="openPlaylist">
          {{ t('row.pickVideos') }}
        </button>
        <FormatSelect
          v-else
          :class="compact ? 'tx-compact-select !h-6 !max-w-[250px]' : ''"
          :short="compact"
          :formats="formats"
          :model-value="effectiveFormatId"
          :disabled="formatLocked"
          :duration="media?.duration"
          :mp3-bitrate="settingsStore.settings.mp3Bitrate"
          @focus="reconcileFormat"
          @update:model-value="queue.setFormat(row.id, $event)"
        />
        <button
          type="button"
          class="shrink-0 text-tx-muted opacity-0 transition-opacity hover:text-tx-text group-hover:opacity-100"
          :class="compact ? 'order-last' : ''"
          :title="t('row.removeFromList')"
          :aria-label="t('row.removeFromList')"
          @click="queue.remove([row.id])"
        >
          <Icon name="close" :size="14" />
        </button>
      </div>

      <select
        v-if="!isPlaylistRow && showLanguages && (!compact || !busy)"
        data-testid="audio-language"
        :class="compact ? 'tx-compact-select !shrink-[30]' : 'mr-5 h-7 max-w-[190px]'"
        class="rounded border border-tx-border bg-tx-bg px-2 text-xs text-tx-text outline-none transition-colors hover:border-tx-accent focus:border-tx-accent disabled:cursor-not-allowed disabled:opacity-50"
        :value="effectiveLanguage"
        :disabled="formatLocked"
        :title="compact ? `${t('row.audioLanguage')}: ${languageLabel}` : t('row.audioLanguage')"
        :aria-label="t('row.audioLanguage')"
        @change="queue.setAudioLanguage(row.id, ($event.target as HTMLSelectElement).value || null)"
      >
        <option v-for="c in languageChoices" :key="c.value" :value="c.value">{{ c.label }}</option>
      </select>

      <div
        v-if="!compact && !isPlaylistRow && (upgradeHint || sizeHint)"
        class="flex w-full items-center justify-end gap-2 pr-5 text-[10px] text-tx-muted"
      >
        <button
          v-if="upgradeHint"
          type="button"
          class="truncate hover:text-tx-text"
          :title="t('row.switchBest')"
          @click="chooseBest"
        >
          ↑ {{ upgradeHint }}
        </button>
        <span v-if="sizeHint">~{{ sizeHint }}</span>
      </div>

      <!-- State control -->
      <div
        v-if="!isPlaylistRow"
        class="flex items-center justify-end"
        :class="compact ? ['tx-compact-actions shrink-0 gap-1.5', progress && (busy || status === 'paused') ? 'w-[170px]' : ''] : 'min-h-[28px] w-full gap-2 pr-5'"
      >
        <template v-if="status === 'fetching'">
          <Spinner />
          <span class="text-[11px] text-tx-muted">{{ t('status.fetching') }}</span>
        </template>

        <template v-else-if="status === 'ready'">
          <button type="button" class="tx-btn-accent" @click="queue.start([row.id])">{{ t('row.download') }}</button>
        </template>

        <template v-else-if="status === 'queued'">
          <span class="text-[11px] text-tx-muted">{{ t('status.queued') }}</span>
          <button
            type="button"
            class="text-tx-muted hover:text-tx-text"
            :title="t('common.cancel')"
            :aria-label="t('common.cancel')"
            @click="queue.cancel(row.id)"
          >
            <Icon name="close" :size="14" />
          </button>
        </template>

        <template v-else-if="status === 'downloading' || status === 'converting'">
          <div class="min-w-0 flex-1">
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-tx-border">
              <div
                class="h-full rounded-full bg-tx-accent transition-[width] duration-200"
                :class="{ 'animate-pulse': postProcessing }"
                :style="{ width: `${percent}%` }"
              />
            </div>
            <div class="mt-1 flex items-start justify-between gap-2 text-[10px] leading-tight text-tx-muted">
              <span v-if="!postProcessing" class="shrink-0">{{ percent.toFixed(0) }}%</span>
              <span class="min-w-0 text-right" :class="compact ? 'truncate' : 'whitespace-normal break-words'" :title="progressLine">{{ progressLine }}</span>
            </div>
          </div>
          <button
            v-if="progress?.stage === 'download'"
            type="button"
            class="shrink-0 text-tx-muted hover:text-tx-text"
            :title="t('row.pauseTitle')"
            :aria-label="t('row.pause')"
            @click="queue.pause(row.id)"
          >
            <Icon name="pause" :size="14" />
          </button>
          <button
            type="button"
            class="shrink-0 text-tx-muted hover:text-red-400"
            :title="t('row.stopTitle')"
            :aria-label="t('row.stop')"
            @click="queue.cancel(row.id)"
          >
            <Icon name="stop" :size="14" />
          </button>
        </template>

        <template v-else-if="status === 'paused'">
          <div class="min-w-0 flex-1">
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-tx-border">
              <div class="h-full rounded-full bg-tx-accent/50" :style="{ width: `${percent}%` }" />
            </div>
            <div class="mt-1 text-[10px] text-tx-muted">{{ compact ? `${percent.toFixed(0)}%` : t('row.pausedAt', { percent: percent.toFixed(0) }) }}</div>
          </div>
          <button type="button" class="tx-btn-accent flex items-center gap-1" @click="queue.resume(row.id)">
            <Icon name="play" :size="12" /> {{ t('row.resume') }}
          </button>
          <button
            type="button"
            class="shrink-0 text-tx-muted hover:text-red-400"
            :title="t('row.stopDiscard')"
            :aria-label="t('row.stop')"
            @click="queue.cancel(row.id)"
          >
            <Icon name="stop" :size="14" />
          </button>
        </template>

        <template v-else-if="status === 'done'">
          <Icon name="check" :size="15" class="text-emerald-400" />
          <button
            type="button"
            class="tx-btn-ghost"
            :disabled="!row.outputPath"
            @click="queue.reveal(row.outputPath ?? '')"
          >
            {{ t('common.reveal') }}
          </button>
          <button
            v-if="row.outputPath && !isAudioOutput"
            type="button"
            class="shrink-0 text-tx-muted hover:text-tx-text"
            :title="t('row.trimTitle')"
            :aria-label="t('row.trim')"
            @click="ui.openTrim(row.id)"
          >
            <Icon name="scissors" :size="14" />
          </button>
          <button
            type="button"
            class="shrink-0 text-tx-muted hover:text-tx-text"
            :title="t('row.downloadAgainTitle')"
            :aria-label="t('row.downloadAgain')"
            @click="queue.start([row.id])"
          >
            <Icon name="redo" :size="14" />
          </button>
        </template>

        <template v-else-if="status === 'failed'">
          <button v-if="row.errorKind === 'botCheck'" type="button" class="tx-btn-ghost" @click="ui.open('settings', 'network')">
            {{ t('row.networkSettings') }}
          </button>
          <button type="button" class="tx-btn-ghost" @click="queue.retry(row.id)">{{ t('common.retry') }}</button>
        </template>

        <template v-else-if="status === 'cancelled'">
          <span class="text-[11px] text-tx-muted">{{ t('status.cancelled') }}</span>
          <button type="button" class="tx-btn-ghost" @click="queue.retry(row.id)">{{ t('common.retry') }}</button>
        </template>

        <template v-else-if="status === 'skipped'">
          <span class="text-[11px] text-tx-muted" :title="t('row.alreadyDownloadedTitle')">
            {{ t('row.alreadyDownloaded') }}
          </span>
        </template>
      </div>
    </div>
  </li>
</template>
