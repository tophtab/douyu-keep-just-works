import type { ComputedRef, Ref } from 'vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export const MOBILE_BREAKPOINT_QUERY = '(max-width: 960px)'

export const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

type MaybeElementGetter = Ref<HTMLElement | null> | (() => HTMLElement | null)

export interface CloseFocusOptions {
  focusTarget?: HTMLElement | null | (() => HTMLElement | null)
  restoreFocus?: boolean
}

export interface UseModalFocusTrapOptions {
  container: MaybeElementGetter
  initialFocus?: () => HTMLElement | null
  isOpen: Ref<boolean>
  mediaQuery?: string
  onBreakpointDeactivate?: () => void
  onEscape?: () => void
  returnFocusTo?: () => HTMLElement | null
}

function resolveElement(source?: MaybeElementGetter | HTMLElement | null): HTMLElement | null {
  if (!source) {
    return null
  }
  if (typeof source === 'function') {
    return source()
  }
  if ('value' in source) {
    return source.value
  }
  return source
}

function isElementFocusable(element: HTMLElement): boolean {
  if (element.hasAttribute('disabled') || element.hasAttribute('hidden')) {
    return false
  }
  if (element.getAttribute('aria-hidden') === 'true') {
    return false
  }
  const tabIndexAttr = element.getAttribute('tabindex')
  if (tabIndexAttr === '-1' || (typeof element.tabIndex === 'number' && element.tabIndex < 0)) {
    return false
  }
  if (typeof element.closest === 'function' && element.closest('[hidden], [inert]')) {
    return false
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false
    }
  }
  return true
}

export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container || typeof container.querySelectorAll !== 'function') {
    return []
  }
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isElementFocusable)
}

export function trapTabKey(event: KeyboardEvent, container: HTMLElement | null): boolean {
  if (event.key !== 'Tab' || !container) {
    return false
  }

  const focusables = getFocusableElements(container)
  if (!focusables.length) {
    event.preventDefault()
    if (typeof container.focus === 'function') {
      container.focus()
    }
    return true
  }

  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const activeElement = typeof document !== 'undefined' ? document.activeElement : null
  const isInsideContainer = Boolean(activeElement && typeof container.contains === 'function' && container.contains(activeElement))

  if (event.shiftKey) {
    if (activeElement === first || !isInsideContainer) {
      event.preventDefault()
      last.focus()
      return true
    }
    return false
  }

  if (activeElement === last || !isInsideContainer) {
    event.preventDefault()
    first.focus()
    return true
  }

  return false
}

export function useMobileViewport(query = MOBILE_BREAKPOINT_QUERY): Ref<boolean> {
  const matches = ref(false)
  let mediaQueryList: MediaQueryList | null = null

  function handleMediaChange(event: MediaQueryListEvent): void {
    matches.value = event.matches
  }

  function syncMediaQuery(): void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      matches.value = false
      return
    }
    mediaQueryList = window.matchMedia(query)
    matches.value = mediaQueryList.matches
    if (typeof mediaQueryList.addEventListener === 'function') {
      mediaQueryList.addEventListener('change', handleMediaChange)
    } else if (typeof mediaQueryList.addListener === 'function') {
      mediaQueryList.addListener(handleMediaChange)
    }
  }

  function cleanupMediaQuery(): void {
    if (!mediaQueryList) {
      return
    }
    if (typeof mediaQueryList.removeEventListener === 'function') {
      mediaQueryList.removeEventListener('change', handleMediaChange)
    } else if (typeof mediaQueryList.removeListener === 'function') {
      mediaQueryList.removeListener(handleMediaChange)
    }
    mediaQueryList = null
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    matches.value = window.matchMedia(query).matches
  }

  onMounted(syncMediaQuery)
  onBeforeUnmount(cleanupMediaQuery)

  return matches
}

export function useModalFocusTrap(options: UseModalFocusTrapOptions): {
  isMobileViewport: Ref<boolean>
  isTrapActive: ComputedRef<boolean>
  prepareCloseFocus: (closeOptions?: CloseFocusOptions) => void
} {
  const isMobileViewport = options.mediaQuery
    ? useMobileViewport(options.mediaQuery)
    : ref(true)

  const isTrapActive = computed(() => isMobileViewport.value && options.isOpen.value)

  let previouslyFocused: HTMLElement | null = null
  let pendingCloseOptions: CloseFocusOptions | null = null
  let listening = false

  function prepareCloseFocus(closeOptions: CloseFocusOptions = {}): void {
    pendingCloseOptions = closeOptions
  }

  function focusInitialElement(): void {
    const container = resolveElement(options.container)
    const explicitTarget = options.initialFocus?.() ?? null
    if (explicitTarget && isElementFocusable(explicitTarget)) {
      explicitTarget.focus()
      return
    }

    const focusables = getFocusableElements(container)
    if (focusables.length > 0) {
      focusables[0].focus()
      return
    }

    if (container && typeof container.focus === 'function') {
      container.focus()
    }
  }

  function restoreFocusAfterClose(closeOptions: CloseFocusOptions | null): void {
    if (closeOptions?.restoreFocus === false) {
      return
    }

    const overrideTarget = resolveElement(closeOptions?.focusTarget)
    if (overrideTarget && typeof overrideTarget.focus === 'function') {
      overrideTarget.focus()
      return
    }

    const fallbackTarget = options.returnFocusTo?.() ?? previouslyFocused
    if (fallbackTarget && typeof fallbackTarget.focus === 'function') {
      fallbackTarget.focus()
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (!isTrapActive.value) {
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      options.onEscape?.()
      return
    }

    if (event.key === 'Tab') {
      trapTabKey(event, resolveElement(options.container))
    }
  }

  function attachKeydown(): void {
    if (listening || typeof window === 'undefined') {
      return
    }
    window.addEventListener('keydown', handleKeydown)
    listening = true
  }

  function detachKeydown(): void {
    if (!listening || typeof window === 'undefined') {
      return
    }
    window.removeEventListener('keydown', handleKeydown)
    listening = false
  }

  watch(isMobileViewport, (mobile) => {
    if (!mobile && options.isOpen.value) {
      pendingCloseOptions = { restoreFocus: false }
      options.onBreakpointDeactivate?.()
    }
  })

  watch(isTrapActive, async (active, wasActive) => {
    if (active && !wasActive) {
      previouslyFocused = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
      pendingCloseOptions = null
      attachKeydown()
      await nextTick()
      if (isTrapActive.value) {
        focusInitialElement()
      }
      return
    }

    if (!active && wasActive) {
      detachKeydown()
      const closeOptions = pendingCloseOptions ?? (isMobileViewport.value ? null : { restoreFocus: false })
      pendingCloseOptions = null
      await nextTick()
      if (!isTrapActive.value) {
        restoreFocusAfterClose(closeOptions)
      }
      previouslyFocused = null
    }
  })

  onBeforeUnmount(() => {
    detachKeydown()
    previouslyFocused = null
    pendingCloseOptions = null
  })

  return {
    isMobileViewport,
    isTrapActive,
    prepareCloseFocus,
  }
}
