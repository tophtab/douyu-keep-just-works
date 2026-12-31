const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

function createRef(value) {
  return { value }
}

function createAbortError() {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  return err
}

test('useCronPreview debounces rapid edits, aborts superseded fetches, clears empty input immediately, and keeps ensureCronPreview immediate', async () => {
  const calls = []
  const abortedSignals = []
  const disposeCallbacks = []
  let activeScope = true

  const { useCronPreview } = loadTypeScriptModule('src/docker/webui/composables/use-cron-preview.ts', {
    'vue': {
      computed: getter => ({ get value() {
        return getter()
      } }),
      getCurrentScope: () => (activeScope ? {} : undefined),
      onScopeDispose: (cb) => {
        disposeCallbacks.push(cb)
      },
      ref: createRef,
    },
    '../request': {
      requestJson: (url, options = {}) => {
        const record = { url, signal: options.signal, resolve: null, reject: null }
        calls.push(record)
        return new Promise((resolve, reject) => {
          record.resolve = resolve
          record.reject = reject
          if (options.signal) {
            options.signal.addEventListener('abort', () => {
              abortedSignals.push(url)
              reject(createAbortError())
            })
          }
        })
      },
    },
    '../task-shared': {
      getErrorMessage: error => (error instanceof Error ? error.message : String(error)),
    },
  })

  let rawValue = '0 0 9 * * *'
  const preview = useCronPreview(() => rawValue, 25)

  // 1. ensureCronPreview runs immediately without waiting for debounce
  const initialEnsure = preview.ensureCronPreview()
  assert.equal(calls.length, 1, 'ensureCronPreview must fire immediately')
  assert.equal(calls[0].url, '/api/cron-preview?value=0%200%209%20*%20*%20*')
  calls[0].resolve({ runs: ['2026-01-16 09:00:00'] })
  await initialEnsure
  assert.deepEqual(preview.cronPreview.value.runs, ['2026-01-16 09:00:00'])

  // 2. 15 rapid loadCronPreview calls collapse into a single debounced fetch
  const rapidPromises = []
  for (let i = 1; i <= 15; i += 1) {
    rawValue = `0 ${i} 9 * * *`
    rapidPromises.push(preview.loadCronPreview())
  }
  assert.equal(calls.length, 1, 'rapid typing must not fire fetch before debounce window elapses')

  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(calls.length, 2, '15 rapid edits must emit exactly 1 debounced fetch')
  assert.equal(calls[1].url, '/api/cron-preview?value=0%2015%209%20*%20*%20*')

  // 3. Superseding an in-flight request aborts the prior signal cleanly without setting cronPreview.error
  rawValue = '0 30 9 * * *'
  const nextLoad = preview.loadCronPreview()
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(calls.length, 3)
  assert.equal(calls[1].signal.aborted, true, 'superseded in-flight request must be aborted')
  assert.equal(preview.cronPreview.value.error, '', 'AbortError must never populate cronPreview.error')

  calls[2].resolve({ runs: ['2026-01-16 09:30:00'] })
  await Promise.all([...rapidPromises, nextLoad])
  assert.deepEqual(preview.cronPreview.value.runs, ['2026-01-16 09:30:00'])

  // 4. Clearing input to empty/whitespace cancels pending debounce, aborts in-flight fetch, and resets immediately
  rawValue = '0 45 9 * * *'
  void preview.loadCronPreview()
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(calls.length, 4)

  rawValue = '   '
  await preview.loadCronPreview()
  assert.equal(calls[3].signal.aborted, true, 'clearing input must abort in-flight request')
  assert.deepEqual(preview.cronPreview.value, { value: '', runs: [], error: '', loading: false })

  // 5. Scope disposal cleans up pending timers and active requests
  assert.equal(disposeCallbacks.length, 1)
  rawValue = '0 50 9 * * *'
  void preview.loadCronPreview()
  disposeCallbacks[0]()
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(calls.length, 4, 'disposed scope must cancel pending debounced fetch')

  // 6. Calling useCronPreview outside a Vue scope (module scope) does not register onScopeDispose
  activeScope = false
  useCronPreview(() => rawValue, 25)
  assert.equal(disposeCallbacks.length, 1)
})

test('PushSettingsPage.vue removes duplicate watch(cron) and keeps @input="loadCronPreview"', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src/docker/webui/components/PushSettingsPage.vue'),
    'utf8',
  )

  assert.doesNotMatch(
    source,
    /watch\(\s*cron\b/,
    'PushSettingsPage.vue must not watch(cron) directly alongside @input="loadCronPreview"',
  )
  assert.match(
    source,
    /onMounted\(\(\)\s*=>\s*\{\s*void\s+ensureCronPreview\(\)\s*\}\)/,
    'PushSettingsPage.vue must trigger initial ensureCronPreview in onMounted',
  )
  assert.match(
    source,
    /watch\(snapshot,\s*\(\)\s*=>\s*\{\s*void\s+ensureCronPreview\(\)\s*\}\)/,
    'PushSettingsPage.vue must sync ensureCronPreview when snapshot updates',
  )
  assert.match(
    source,
    /@input="loadCronPreview"/,
    'PushSettingsPage.vue must keep @input="loadCronPreview" on CronField',
  )
})
