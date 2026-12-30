<script setup lang="ts">
import { computed, useSlots } from 'vue'

const props = defineProps<{
  error?: string
  hint?: string
  inputId: string
  label: string
  status?: string
  statusTone?: string
}>()

const slots = useSlots()

const hintId = computed(() => (props.hint ? `${props.inputId}-hint` : undefined))
const hasStatus = computed(() => Boolean(props.status || slots.status))
const statusId = computed(() => (hasStatus.value ? `${props.inputId}-status` : undefined))
const errorId = computed(() => (props.error ? `${props.inputId}-error` : undefined))

const ariaDescribedby = computed(() => {
  const ids = [errorId.value, hintId.value, statusId.value].filter(Boolean)
  return ids.length ? ids.join(' ') : undefined
})

const ariaInvalid = computed<'true' | undefined>(() => (props.error ? 'true' : undefined))
</script>

<template>
  <div class="field-block">
    <label class="field-label" :for="inputId">{{ label }}</label>
    <slot :aria-describedby="ariaDescribedby" :aria-invalid="ariaInvalid" />
    <div v-if="hint" :id="hintId" class="helper">
      {{ hint }}
    </div>
    <div
      v-if="hasStatus"
      :id="statusId"
      class="helper"
      :class="statusTone"
      role="status"
      aria-live="polite"
    >
      <slot name="status">
        {{ status }}
      </slot>
    </div>
    <div v-if="error" :id="errorId" class="helper tone-danger" role="alert">
      {{ error }}
    </div>
  </div>
</template>
