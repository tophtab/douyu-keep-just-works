import { ref } from 'vue'

export type LivePoliteness = 'polite' | 'assertive'

export interface AnnounceOptions {
  deduplicate?: boolean
  durationMs?: number
  politeness?: LivePoliteness
}

const DEFAULT_DURATION_MS = 3200

const politeMessage = ref('')
const assertiveMessage = ref('')

interface ChannelState {
  clearTimer: ReturnType<typeof setTimeout> | null
  insertTimer: ReturnType<typeof setTimeout> | null
  lastDedupMessage: string
  message: typeof politeMessage
}

const channels: Record<LivePoliteness, ChannelState> = {
  polite: {
    clearTimer: null,
    insertTimer: null,
    lastDedupMessage: '',
    message: politeMessage,
  },
  assertive: {
    clearTimer: null,
    insertTimer: null,
    lastDedupMessage: '',
    message: assertiveMessage,
  },
}

function clearChannelTimers(channel: ChannelState): void {
  if (channel.insertTimer !== null) {
    clearTimeout(channel.insertTimer)
    channel.insertTimer = null
  }
  if (channel.clearTimer !== null) {
    clearTimeout(channel.clearTimer)
    channel.clearTimer = null
  }
}

function normalizeMessage(message: unknown): string {
  if (typeof message === 'string') {
    return message.trim()
  }
  if (message == null) {
    return ''
  }
  return String(message).trim()
}

export function announce(message: string, options: AnnounceOptions = {}): void {
  const normalized = normalizeMessage(message)
  if (!normalized) {
    return
  }

  const politeness: LivePoliteness = options.politeness === 'assertive' ? 'assertive' : 'polite'
  const durationMs = typeof options.durationMs === 'number' && options.durationMs >= 0
    ? options.durationMs
    : DEFAULT_DURATION_MS
  const channel = channels[politeness]

  if (options.deduplicate && channel.lastDedupMessage === normalized) {
    return
  }

  channel.lastDedupMessage = normalized
  clearChannelTimers(channel)

  // Clear first and re-insert on the next tick so repeated explicit actions are re-announced.
  channel.message.value = ''
  channel.insertTimer = setTimeout(() => {
    channel.message.value = normalized
    channel.insertTimer = null
  }, 0)

  channel.clearTimer = setTimeout(() => {
    channel.message.value = ''
    channel.clearTimer = null
  }, durationMs)
}

export function announcePolite(message: string, options: Omit<AnnounceOptions, 'politeness'> = {}): void {
  announce(message, { ...options, politeness: 'polite' })
}

export function announceAssertive(message: string, options: Omit<AnnounceOptions, 'politeness'> = {}): void {
  announce(message, { ...options, politeness: 'assertive' })
}

export function clearAnnouncements(): void {
  for (const politeness of ['polite', 'assertive'] as const) {
    const channel = channels[politeness]
    clearChannelTimers(channel)
    channel.message.value = ''
    channel.lastDedupMessage = ''
  }
}

export function useLiveAnnouncer() {
  return {
    announce,
    announceAssertive,
    announcePolite,
    assertiveMessage,
    clearAnnouncements,
    politeMessage,
  }
}
