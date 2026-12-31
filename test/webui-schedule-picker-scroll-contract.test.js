const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { repoRoot } = require('./helpers/typescript-module-loader')

test('SchedulePicker.vue scopes global pointerdown, resize, and passive capture scroll listeners to open state', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src/docker/webui/components/SchedulePicker.vue'),
    'utf8',
  )

  // 1. updatePosition guards on open.value before reading layout
  assert.match(
    source,
    /function\s+updatePosition\(\):\s*void\s*\{[\s\S]*?if\s*\(!open\.value\s*\|\|\s*!anchor\)\s*\{\s*return\s*\}/,
    'updatePosition must guard on !open.value before calling getBoundingClientRect()',
  )

  // 2. Scroll listener uses both capture: true and passive: true
  assert.match(
    source,
    /SCROLL_LISTENER_OPTIONS:\s*AddEventListenerOptions\s*=\s*\{\s*capture:\s*true,\s*passive:\s*true\s*\}/,
    'scroll listener options must specify { capture: true, passive: true }',
  )
  assert.match(
    source,
    /window\.addEventListener\('scroll',\s*updatePosition,\s*SCROLL_LISTENER_OPTIONS\)/,
    'window scroll listener must be registered with SCROLL_LISTENER_OPTIONS',
  )
  assert.match(
    source,
    /window\.removeEventListener\('scroll',\s*updatePosition,\s*SCROLL_LISTENER_OPTIONS\)/,
    'window scroll listener must be removed with matching SCROLL_LISTENER_OPTIONS',
  )

  // 3. No permanent onMounted global listener registration
  assert.doesNotMatch(
    source,
    /\bonMounted\b/,
    'SchedulePicker.vue should not permanently register global listeners in onMounted',
  )

  // 4. Listeners are attached/detached via watch(open, ...) and cleaned up onBeforeUnmount
  assert.match(
    source,
    /watch\(open,\s*\(isOpen\)\s*=>\s*\{[\s\S]*?attachPopoverListeners\(\)[\s\S]*?detachPopoverListeners\(\)/,
    'SchedulePicker.vue must attach/detach global listeners from watch(open, ...)',
  )
  assert.match(
    source,
    /onBeforeUnmount\(\(\)\s*=>\s*\{\s*detachPopoverListeners\(\)\s*\}\)/,
    'SchedulePicker.vue must detach global listeners in onBeforeUnmount',
  )
})
