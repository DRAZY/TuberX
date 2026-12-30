<script setup lang="ts">
import { computed } from 'vue'
import { updatePreparing } from '@/lib/update'

/** Progress of an app update. It pulses while there is no number to show: before the first bytes and while the finished file is checked and unpacked. */
const props = defineProps<{ percent: number }>()
const waiting = computed(() => props.percent <= 0 || updatePreparing(props.percent))
</script>

<template>
  <div
    class="h-1.5 w-full overflow-hidden rounded-full bg-tx-border"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="waiting ? undefined : percent"
  >
    <div
      class="h-full rounded-full bg-tx-accent transition-[width] duration-300"
      :class="waiting ? 'animate-pulse' : ''"
      :style="{ width: waiting ? '100%' : `${percent}%` }"
    />
  </div>
</template>
