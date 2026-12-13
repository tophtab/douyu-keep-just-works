const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const FANS_CAP = loadTypeScriptModule('src/core/fans-cap.ts')

test('parseBlstMessage reads rid/mafim/afim from the escaped list payload', () => {
  const message = 'type@=blst/wf@=2/list@=rid@AA=71415@ASbnn@AA=CSTG@ASfim@AA=14932050@ASafim@AA=1000@ASmafim@AA=1000000@ASpos@AA=16790@AS@Srid@AA=74751@ASbnn@AA=耀西@ASafim@AA=450000@ASmafim@AA=450000@ASmbl@AA=55'

  assert.deepEqual(JSON.parse(JSON.stringify(FANS_CAP.parseBlstMessage(message))), [
    { roomId: 71415, cap: 10000, today: 10 },
    { roomId: 74751, cap: 4500, today: 4500 },
  ])
})

test('parseBlstMessage skips items without rid and defaults missing or non-numeric caps', () => {
  const message = 'type@=blst/wf@=2/list@=rid@AA=123@ASmafim@AA=100@ASafim@AA=0@AS@Sbnn@AA=no-rid@ASmafim@AA=500@AS@Srid@AA=456@ASafim@AA=7@AS@Srid@AA=789@ASmafim@AA=abc'

  assert.deepEqual(JSON.parse(JSON.stringify(FANS_CAP.parseBlstMessage(message))), [
    { roomId: 123, cap: 1, today: 0 },
    { roomId: 456, cap: 0, today: 0.07 },
    { roomId: 789, cap: 0, today: 0 },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(FANS_CAP.parseBlstMessage('type@=blst/wf@=2'))), [])
})

class FakeWebSocket extends EventEmitter {
  constructor(url, options) {
    super()
    this.url = url
    this.options = options
    this.closed = false
    this.sent = []
    FakeWebSocket.instances.push(this)
    setImmediate(() => this.emit('open'))
  }

  send(frame) {
    this.sent.push(frame)
    setImmediate(() => this.emit('message', Buffer.from('type@=loginres/roomgroup@=1/\0')))
    setImmediate(() => this.emit('message', Buffer.from('type@=blst/wf@=2/list@=rid@AA=71415@ASmafim@AA=1200000@ASafim@AA=2500\0')))
  }

  close() {
    if (!this.closed) {
      this.closed = true
      this.emit('close')
    }
  }
}

function createWsMock() {
  FakeWebSocket.instances = []
  return { __esModule: true, default: FakeWebSocket }
}

test('fetchFanCapsViaWs reads blst and falls back across ports', async () => {
  createWsMock()
  const failing = []
  class FlakyWebSocket extends FakeWebSocket {
    constructor(url, options) {
      super(url, options)
      failing.push(this)
      if (url.includes(':6671')) {
        setImmediate(() => this.emit('error', new Error('connect ECONNREFUSED')))
      }
    }
  }
  const { fetchFanCapsViaWs } = loadTypeScriptModule('src/core/fans-cap.ts', {
    'ws': { __esModule: true, default: FlakyWebSocket },
  })

  const entries = await fetchFanCapsViaWs({ cookie: 'acf_uid=1; dy_did=babc123', roomId: 71415 })
  assert.deepEqual(JSON.parse(JSON.stringify(entries)), [{ roomId: 71415, cap: 12000, today: 25 }])
  assert.deepEqual(failing.map(instance => instance.url), [
    'wss://wsproxy.douyu.com:6671/',
    'wss://wsproxy.douyu.com:6674/',
  ])
  assert.equal(failing[1].closed, true)
})

test('fetchFanCapsViaWs stops switching ports when the login state is invalid', async () => {
  class RejectingWebSocket extends EventEmitter {
    static instances = []
    constructor(url, options) {
      super()
      this.url = url
      this.options = options
      RejectingWebSocket.instances.push(this)
      setImmediate(() => this.emit('open'))
    }

    send() {
      setImmediate(() => this.emit('message', Buffer.from('type@=loginres/error@=51/\0')))
    }

    close() {
      this.emit('close')
    }
  }

  const { fetchFanCapsViaWs, FansCapAuthError } = loadTypeScriptModule('src/core/fans-cap.ts', {
    'ws': { __esModule: true, default: RejectingWebSocket },
  })

  await assert.rejects(
    () => fetchFanCapsViaWs({ cookie: 'acf_uid=1', roomId: 71415 }),
    error => error instanceof Error && error instanceof FansCapAuthError && /error 51/.test(error.message),
  )
  assert.equal(RejectingWebSocket.instances.length, 1)
})

test('fetchFanCapsViaWs treats a standalone error frame as a login failure without retrying ports', async () => {
  class ErrorFrameWebSocket extends EventEmitter {
    static instances = []
    constructor(url, options) {
      super()
      this.url = url
      this.options = options
      this.closed = false
      ErrorFrameWebSocket.instances.push(this)
      setImmediate(() => this.emit('open'))
    }

    send() {
      setImmediate(() => this.emit('message', Buffer.from('type@=error/code@=51/\0')))
    }

    close() {
      if (!this.closed) {
        this.closed = true
        this.emit('close')
      }
    }
  }

  const { fetchFanCapsViaWs, FansCapAuthError } = loadTypeScriptModule('src/core/fans-cap.ts', {
    'ws': { __esModule: true, default: ErrorFrameWebSocket },
  })

  await assert.rejects(
    () => fetchFanCapsViaWs({ cookie: 'acf_username=u; acf_ltkid=1; acf_biz=1; acf_stk=s; acf_ct=0', roomId: 71415 }),
    error => error instanceof Error && error instanceof FansCapAuthError && /error 51/.test(error.message),
  )
  assert.equal(ErrorFrameWebSocket.instances.length, 1)
})
