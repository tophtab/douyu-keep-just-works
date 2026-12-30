<script setup lang="ts">
export type StatusStepState = 'pending' | 'ok' | 'warn'

export interface StatusStepItem {
  key: string
  label: string
  state: StatusStepState
}

defineProps<{
  label: string
  steps: StatusStepItem[]
}>()

const STATE_LABELS: Record<StatusStepState, string> = {
  pending: '未完成',
  ok: '已完成',
  warn: '需重试',
}
</script>

<template>
  <ol class="status-step-list" :aria-label="label">
    <li
      v-for="step in steps"
      :key="step.key"
      class="status-step-item"
      :class="`is-${step.state}`"
    >
      <svg class="status-step-icon" viewBox="0 0 16 16" aria-hidden="true">
        <template v-if="step.state === 'ok'">
          <path d="M3.2 8.4 6.5 11.7 12.8 4.6" />
        </template>
        <template v-else-if="step.state === 'warn'">
          <path d="M8 2.4 13.8 13H2.2L8 2.4Z" />
          <path d="M8 6.2v3.2" />
          <circle cx="8" cy="11.4" r="0.6" />
        </template>
        <template v-else>
          <circle cx="8" cy="8" r="5.2" />
        </template>
      </svg>
      <span>{{ step.label }}</span>
      <span class="sr-only">：{{ STATE_LABELS[step.state] }}</span>
    </li>
  </ol>
</template>
