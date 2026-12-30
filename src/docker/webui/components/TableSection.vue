<script setup lang="ts">
defineProps<{
  emptyText: string
  label: string
  labelledBy?: string
  showTable: boolean
}>()
</script>

<template>
  <div class="section-block">
    <div v-if="!showTable" class="empty">
      {{ emptyText }}
    </div>
    <div
      v-else
      class="table-shell"
      tabindex="0"
      role="region"
      :aria-label="labelledBy ? undefined : label"
      :aria-labelledby="labelledBy"
    >
      <slot />
    </div>
  </div>
</template>
