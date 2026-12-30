<script setup lang="ts">
import { useLiveAnnouncer } from '../live-announcer'

const { assertiveMessage, politeMessage } = useLiveAnnouncer()
</script>

<template>
  <div id="live-announcer-polite" class="sr-only" role="status" aria-live="polite" aria-atomic="true">
    {{ politeMessage }}
  </div>
  <div id="live-announcer-assertive" class="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
    {{ assertiveMessage }}
  </div>
</template>
