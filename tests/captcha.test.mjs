import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(
  new URL('../src-tauri/src/utils/captcha.html', import.meta.url),
  'utf8',
).match(/<script>([\s\S]*?)<\/script>/)[1]

function sandbox() {
  const messages = []
  let bootstrap, ready, measure
  let bottom = 75
  const window = {
    parent: {
      postMessage(message, origin) {
        assert.equal(origin, 'https://desktop.invalid')
        messages.push(message)
      },
    },
    grecaptcha: {
      ready(fn) {
        ready = fn
      },
    },
    MutationObserver: class {
      constructor(fn) {
        measure = fn
      }
      observe() {}
    },
  }
  runInNewContext(script, {
    window,
    MutationObserver: window.MutationObserver,
    URLSearchParams,
    location: {
      hash: '#key=public&type=recaptcha&parent=https://desktop.invalid',
    },
    document: {
      createElement: () => ({}),
      head: {
        appendChild: (el) => {
          bootstrap = el
        },
      },
      body: {},
      querySelectorAll: () => [
        {
          getBoundingClientRect: () => ({
            width: 300,
            height: bottom,
            right: 300,
            bottom,
          }),
        },
      ],
    },
    getComputedStyle: () => ({ visibility: 'visible' }),
  })
  return {
    messages,
    bootstrap,
    load(render) {
      window.grecaptcha.render = render
      ready()
    },
    resize(value) {
      bottom = value
      measure()
    },
  }
}

test('v2 waits for the provider, then sizes the image challenge independently of the token', () => {
  const ctx = sandbox()
  ctx.bootstrap.onload()
  assert.deepEqual(ctx.messages, [])
  let solve
  ctx.load((id, config) => {
    assert.equal(id, 'challenge')
    solve = config.callback
  })
  assert.equal(ctx.messages[0].ready, true)
  assert.equal(ctx.messages.at(-1).height, 82)
  ctx.resize(520)
  assert.equal(ctx.messages.at(-1).height, 524)
  ctx.resize(1200)
  assert.equal(ctx.messages.at(-1).height, 800)
  ctx.resize(74)
  assert.equal(ctx.messages.at(-1).height, 82)
  solve('demo')
  assert.equal(ctx.messages.at(-1).token, 'demo')
  assert.equal(
    ctx.messages.some((m) => m.error),
    false,
  )
})
test('v2 surfaces a delayed render failure and allows a clean retry', () => {
  const ctx = sandbox()
  ctx.bootstrap.onload()
  ctx.load(() => {
    throw new Error('mock')
  })
  assert.equal(ctx.messages[0].error, true)
  const retry = sandbox()
  retry.bootstrap.onload()
  retry.load((_, config) => config.callback('retry'))
  assert.equal(retry.messages[0].token, 'retry')
})
