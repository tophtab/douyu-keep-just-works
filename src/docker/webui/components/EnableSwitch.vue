<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  inputId: string
  label: string
  modelValue: boolean
  name: string
  note?: string
  title?: string
}>()

const emit = defineEmits<{
  change: []
  'update:modelValue': [value: boolean]
}>()

const noteId = computed(() => (props.note ? `${props.inputId}-note` : undefined))
</script>

<template>
  <div class="field-block">
    <div :class="{ 'switch-field': Boolean(title || note) }">
      <div v-if="title || note" class="switch-copy">
        <div v-if="title" class="switch-title">
          {{ title }}
        </div>
        <div v-if="note" :id="noteId" class="switch-note">
          {{ note }}
        </div>
      </div>
      <label class="switch-control">
        <input
          :id="inputId"
          :checked="modelValue"
          class="switch-input"
          type="checkbox"
          role="switch"
          :name="name"
          :aria-label="label"
          :aria-describedby="noteId"
          @change="(event) => {
            emit('update:modelValue', (event.target as HTMLInputElement).checked)
            emit('change')
          }"
        >
        <span class="switch-slider" />
      </label>
    </div>
  </div>
</template>
