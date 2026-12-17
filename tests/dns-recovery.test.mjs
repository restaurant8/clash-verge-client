import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('only an explicit empty DNS mapping clears the last working policy', async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      const source = {
        '@/utils/tauri': 'export const isTauriRuntime = () => true',
        '@tauri-apps/api/core': 'export const invoke = async () => true',
      }[name]
      if (!source) return next(name, context)
      return {
        url: 'data:text/javascript,' + encodeURIComponent(source),
        shortCircuit: true,
      }
    },
  })
  try {
    const { parseNameserverPolicy: parse, pushNameserverPolicy: push } =
      await import('../src/services/xboard/dns-policy.ts')
    for (const raw of [
      undefined,
      '',
      ' {broken',
      'bad',
      ';;',
      'a=b;bad',
      '{"example.org":[]}',
      { a: 1 },
      [],
    ]) {
      assert.equal(parse(raw), null)
    }
    assert.equal(await push(''), false)
    assert.equal(await push('{}'), true)
    assert.equal(Object.keys(parse('{}')).length, 0)
    assert.deepEqual(parse('a=1.1.1.1,8.8.8.8;b=abc').a, ['1.1.1.1', '8.8.8.8'])
    assert.equal(
      parse('{"b":"https://dns.example.org/query"}').b,
      'https://dns.example.org/query',
    )
  } finally {
    hooks.deregister()
  }
})

// No system network utility is present on PATH, even if a mock fails.
test('macOS DNS restoration follows the saved service and keeps failed snapshots', {
  skip: process.platform === 'win32',
}, (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'muacloud-dns-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const name of ['awk', 'head', 'tail', 'mv', 'mktemp', 'rm', 'dirname']) {
    const command = ['/bin/', '/usr/bin/']
      .map((dir) => dir + name)
      .find(existsSync)
    symlinkSync(command, join(cwd, name))
  }
  const mock = (name, script) =>
    writeFileSync(join(cwd, name), '#!/bin/bash\nset -eu\n' + script, {
      mode: 0o700,
    })
  mock(
    'scutil',
    `
    read -r query
    case $query in
      *Global/IPv4) echo "PrimaryService : $ACTIVE" ;;
      *Service/wifi-id) echo 'UserDefinedName : Home Wi-Fi' ;;
      *Service/eth-id) echo 'UserDefinedName : Ethernet' ;;
      *) exit 1 ;;
    esac
  `,
  )
  mock(
    'networksetup',
    `
    case "$1" in
      -getdnsservers)
        if [[ -s "$2" ]]; then head "$2"; else echo "There aren't any DNS Servers set on $2.";fi
        ;;
      -setdnsservers)
        if [[ $MODE == reject ]]; then exit 7;fi
        if [[ $MODE == ignored ]]; then exit 0;fi
        service=$2
        shift 2
        if [[ $1 == empty ]]; then : > "$service";else printf '%s\\n' "$@" > "$service";fi
        ;;
      *) exit 1 ;;
    esac
  `,
  )
  const run = (set, active, mode = '') => {
    const path = fileURLToPath(
      new URL(
        set ? '../scripts/set_dns.sh' : '../scripts/unset_dns.sh',
        import.meta.url,
      ),
    )
    const result = spawnSync(
      '/bin/bash',
      [path, ...(set ? ['114.114.114.114'] : [])],
      { cwd, env: { PATH: cwd, ACTIVE: active, MODE: mode }, encoding: 'utf8' },
    )
    assert.ifError(result.error)
    return result.status
  }
  const record = join(cwd, 'original-dns.v2')
  const wifi = join(cwd, 'Home Wi-Fi')
  const ethernet = join(cwd, 'Ethernet')
  const initial = '1.1.1.1\n2001:db8::1\n'
  writeFileSync(wifi, initial)
  assert.equal(run(true, 'wifi-id'), 0)
  assert.equal(run(true, 'wifi-id'), 0)
  assert.equal(readFileSync(wifi, 'utf8'), '114.114.114.114\n')
  assert.equal(run(false, 'eth-id', 'reject'), 7)
  assert.ok(existsSync(record))
  assert.notEqual(run(false, 'eth-id', 'ignored'), 0)
  assert.ok(existsSync(record))
  assert.equal(run(false, 'eth-id'), 0)
  assert.equal(readFileSync(wifi, 'utf8'), initial)
  assert.ok(!existsSync(ethernet))
  assert.ok(!existsSync(record))
  assert.equal(run(true, 'eth-id'), 0)
  assert.equal(run(false, 'wifi-id'), 0)
  assert.equal(readFileSync(ethernet, 'utf8'), '')
  assert.notEqual(run(true, 'missing'), 0)
  assert.ok(!existsSync(record))
})
