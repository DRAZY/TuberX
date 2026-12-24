<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FormatOption } from '@shared/types'
import { formatBytes } from '@shared/normalize'
import { formatLabel, isAudio } from '@/lib/formats'
import { t } from '@/lib/i18n'

const props = withDefaults(
  defineProps<{
    formats: FormatOption[]
    modelValue?: string
    disabled?: boolean
    /** Media length in seconds: lets the picker estimate MP3 and WAV sizes yt-dlp cannot know. */
    duration?: number
    mp3Bitrate?: number
    /** Compact rows: the closed picker names the format only; the open list and the tooltip still show the size. */
    short?: boolean
  }>(),
  { modelValue: '', disabled: false, duration: 0, mp3Bitrate: 320, short: false },
)

const emit = defineEmits<{ 'update:modelValue': [string] }>()

const video = computed(() => props.formats.filter((f) => !isAudio(f.kind) && f.kind !== 'subs'))
const audio = computed(() => props.formats.filter((f) => isAudio(f.kind)))
const other = computed(() => props.formats.filter((f) => f.kind === 'subs'))

/** Sizes are estimates: stream sizes from the site for video and M4A, arithmetic for the converted kinds. */
function estimate(f: FormatOption): number | undefined {
  if (f.filesize) return f.filesize
  if (!props.duration) return undefined
  if (f.kind === 'mp3') return (props.duration * props.mp3Bitrate * 1000) / 8
  if (f.kind === 'wav') return props.duration * 44100 * 2 * 2
  if (f.kind === 'm4r') return (Math.min(40, props.duration) * 128000) / 8
  return undefined
}
function fullLabel(f: FormatOption): string {
  const size = formatBytes(estimate(f))
  return size ? `${formatLabel(f)} · ≈${size}` : formatLabel(f)
}
/**
 * A select shows its chosen option's text, so the size is left out of that one until the list opens. The
 * width is held meanwhile, or the longer text would shift the row under the pointer.
 */
const openWidth = ref('')
function onOpen(e: Event): void {
  if (props.short) openWidth.value = `${(e.currentTarget as HTMLElement).offsetWidth}px`
}
function optionLabel(f: FormatOption): string {
  return props.short && !openWidth.value && f.id === props.modelValue ? formatLabel(f) : fullLabel(f)
}
const hint = computed(() => {
  const action = props.disabled ? t('format.locked') : t('format.choose')
  const chosen = props.short && props.formats.find((f) => f.id === props.modelValue)
  return chosen ? `${fullLabel(chosen)}\n${action}` : action
})

function onChange(e: Event): void {
  openWidth.value = ''
  emit('update:modelValue', (e.target as HTMLSelectElement).value)
}
</script>

<template>
  <select
    class="h-7 max-w-[190px] rounded border border-tx-border bg-tx-bg px-2 text-xs text-tx-text outline-none transition-colors hover:border-tx-muted focus:border-tx-accent disabled:cursor-not-allowed disabled:opacity-40"
    :value="modelValue"
    :disabled="disabled || !formats.length"
    :title="hint"
    :style="{ width: openWidth }"
    @mousedown="onOpen"
    @keydown="onOpen"
    @blur="openWidth = ''"
    @change="onChange"
  >
    <option v-if="!formats.length" value="">—</option>
    <optgroup v-if="video.length" :label="t('format.video')">
      <option v-for="f in video" :key="f.id" :value="f.id">{{ optionLabel(f) }}</option>
    </optgroup>
    <optgroup v-if="audio.length" :label="t('format.audio')">
      <option v-for="f in audio" :key="f.id" :value="f.id">{{ optionLabel(f) }}</option>
    </optgroup>
    <optgroup v-if="other.length" :label="t('format.other')">
      <option v-for="f in other" :key="f.id" :value="f.id">{{ formatLabel(f) }}</option>
    </optgroup>
  </select>
</template>
