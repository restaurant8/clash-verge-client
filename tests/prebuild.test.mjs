import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

import AdmZip from 'adm-zip'
import { load } from 'js-yaml'

const arm = 'aarch64-apple-darwin'
const intel = 'x86_64-apple-darwin'
const windows = 'x86_64-pc-windows-msvc'
const linux = 'x86_64-unknown-linux-gnu'
const names = [
  'muacloud-service',
  'muacloud-service-install',
  'muacloud-service-uninstall',
]

// Exercise the CLI in a disposable workspace. Replace every HTTP and compiler
// operation before importing the actual script, including the host lookup.
async function fixtureRuntime() {
  process.argv.splice(2, 1)
  const { VERSION, SOURCE, FAIL } = process.env
  globalThis.fetch = async (url) => {
    if (url.endsWith('version.txt')) return new Response(VERSION)
    if (url.endsWith('.gz') || url.endsWith('.zip')) {
      fs.appendFileSync('downloads', `${url}\n`)
      if (FAIL === 'download') return new Response('invalid')
      if (url.endsWith('.gz')) return new Response(gzipSync(url))
      const zip = new AdmZip()
      zip.addFile('mihomo.exe', Buffer.from(url))
      return new Response(zip.toBuffer())
    }
    fs.appendFileSync('resources', `${url}\n`)
    if (url.endsWith('country.mmdb')) {
      if (FAIL === 'gateway')
        return new Response('Bad Gateway', { status: 502 })
      if (FAIL === 'html') return new Response('<html>Unavailable</html>')
      if (FAIL === 'empty') return new Response('')
      if (FAIL === 'short')
        return new Response('short', { headers: { 'content-length': '900' } })
      return new Response(
        Buffer.from('fixture\xab\xcd\xefMaxMind.commetadata', 'latin1'),
      )
    }
    if (url.endsWith('.dat')) {
      return new Response(
        Buffer.from([10, FAIL === 'truncated' ? 20 : 4, 10, 2, 67, 78]),
      )
    }
    if (url.endsWith('.exe')) {
      const pe = Buffer.alloc(96)
      pe.write('MZ')
      pe.writeUInt32LE(64, 0x3c)
      if (FAIL !== 'invalid-pe') pe.write('PE', 64)
      return new Response(pe)
    }
    throw new Error(`Unexpected mock request: ${url}`)
  }
  childProcess.execFileSync = (command, args) => {
    if (command === 'rustc') return `host: ${arm}\n`
    assert.equal(command, 'cargo')
    assert.ok(args.includes('--message-format=json-render-diagnostics'))
    assert.ok(args.includes('--locked'))
    const target = args.includes('--target')
      ? args[args.indexOf('--target') + 1]
      : arm
    fs.appendFileSync('builds', `${target}\n`)
    fs.mkdirSync('custom target', { recursive: true })
    return names
      .slice(0, FAIL === 'artifact' ? 2 : 3)
      .map((name) => {
        const executable = path.resolve(
          'custom target',
          name + (target === windows ? '.exe' : ''),
        )
        fs.writeFileSync(executable, `${target}/${SOURCE}`)
        return JSON.stringify({
          reason: 'compiler-artifact',
          target: { kind: ['bin'], name },
          executable,
        })
      })
      .join('\n')
  }
  childProcess.execSync = () => {
    throw new Error('No shell commands expected')
  }
  syncBuiltinESMExports()
  await import('../scripts/prebuild.mjs')
}

function workspace(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'prebuild offline '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = (...parts) => path.join(root, ...parts)
  const read = (...parts) => fs.readFileSync(file(...parts), 'utf8')
  const count = (log) => read(log).trim().split('\n').length
  for (const stub of [
    'scripts/set_dns.sh',
    'scripts/unset_dns.sh',
    'Local/NSIS/SimpleSC.dll',
  ]) {
    fs.mkdirSync(path.dirname(file(stub)), { recursive: true })
    fs.writeFileSync(file(stub), 'fixture')
  }
  const run = (args = [], options = {}) => {
    const result = childProcess.spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--fixture', ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: { APPDATA: root, VERSION: 'v1', SOURCE: 'one', ...options },
      },
    )
    if (options.FAIL) assert.equal(result.status, 1, result.stderr)
    else assert.equal(result.status, 0, result.stderr)
    return result
  }
  const sidecar = (target) =>
    path.join(
      'src-tauri',
      'sidecar',
      `muacloud-mihomo-${target}${target === windows ? '.exe' : ''}`,
    )
  const verifyService = (target, source) => {
    for (const name of names) {
      const dir = target === linux ? 'sidecar' : 'resources'
      const suffix =
        target === linux ? `-${target}` : target === windows ? '.exe' : ''
      assert.equal(read('src-tauri', dir, name + suffix), `${target}/${source}`)
    }
  }
  return { read, count, run, file, sidecar, verifyService }
}

if (process.argv[2] === '--fixture') {
  await fixtureRuntime()
} else {
  test('prebuild reuses matching cache only, recompiles services and follows architecture changes', (t) => {
    const { read, count, run, sidecar, verifyService } = workspace(t)
    run()
    assert.equal(count('downloads'), 2)
    verifyService(arm, 'one')
    run([arm], { SOURCE: 'two' })
    assert.equal(count('downloads'), 2)
    assert.equal(count('builds'), 2)
    verifyService(arm, 'two')
    run([intel])
    assert.equal(count('downloads'), 4)
    assert.match(read(sidecar(intel)), /darwin-amd64/)
    verifyService(intel, 'one')
    run([arm])
    assert.equal(count('downloads'), 4)
    verifyService(arm, 'one')
    run([windows])
    assert.match(read(sidecar(windows)), /windows-amd64/)
    verifyService(windows, 'one')
    run([], { CARGO_BUILD_TARGET: linux })
    verifyService(linux, 'one')
  })

  test('version, content and stamp invalidate sidecar cache independently', (t) => {
    const { read, count, run, file, sidecar } = workspace(t)
    run([arm])
    run([arm], { VERSION: 'v2' })
    assert.equal(count('downloads'), 4)
    assert.match(read(sidecar(arm)), /v2/)
    fs.writeFileSync(file(sidecar(arm)), 'stale')
    run([arm], { VERSION: 'v2' })
    assert.equal(count('downloads'), 5)
    assert.match(read(sidecar(arm)), /v2/)
    const stamp = file(
      'node_modules/.verge',
      `${path.basename(sidecar(arm))}.json`,
    )
    fs.writeFileSync(stamp, 'invalid json')
    run([arm], { VERSION: 'v2' })
    assert.equal(count('downloads'), 6)
    run(['--force', arm], { VERSION: 'v2' })
    assert.equal(count('downloads'), 8)
  })

  test('download or compiler failure cannot silently ship a prior build', (t) => {
    const { read, run, sidecar } = workspace(t)
    run([intel])
    const previous = read(sidecar(intel))
    assert.match(
      run([intel], { VERSION: 'v3', FAIL: 'download' }).stderr,
      /not a valid gzip/,
    )
    assert.equal(read(sidecar(intel)), previous)
    assert.match(
      run([intel], { FAIL: 'artifact' }).stderr,
      /missing from Cargo build/,
    )
  })

  test('resource HTTP errors never become cache hits, including after an interrupted older build', (t) => {
    const { file, run, count } = workspace(t)
    const mmdb = file('src-tauri/resources/Country.mmdb')
    assert.match(run([arm], { FAIL: 'gateway' }).stderr, /status 502/)
    assert.equal(fs.existsSync(mmdb), false)
    assert.equal(count('resources'), 5)
    fs.writeFileSync(mmdb, 'Bad Gateway')
    run([arm])
    assert.ok(fs.readFileSync(mmdb).includes('MaxMind.com'))
    assert.equal(count('resources'), 8)
    const good = fs.readFileSync(mmdb)
    for (const failure of ['gateway', 'html', 'short', 'empty']) {
      run([arm, '--force'], { FAIL: failure })
      assert.deepEqual(fs.readFileSync(mmdb), good)
      assert.ok(
        !fs
          .readdirSync(path.dirname(mmdb))
          .some((name) => name.startsWith('.resource-')),
      )
    }
    const downloads = count('resources')
    run([arm])
    assert.equal(count('resources'), downloads)
    fs.writeFileSync(mmdb, 'Bad Gateway')
    run([arm])
    assert.equal(count('resources'), downloads + 1)
    assert.deepEqual(fs.readFileSync(mmdb), good)
  })

  test('resource validation rejects truncated geodata and malformed Windows executables', (t) => {
    const { file, run } = workspace(t)
    assert.match(
      run([arm], { FAIL: 'truncated' }).stderr,
      /Invalid resource: geosite.dat/,
    )
    assert.equal(fs.existsSync(file('src-tauri/resources/geosite.dat')), false)
    assert.match(
      run([windows], { FAIL: 'invalid-pe' }).stderr,
      /Invalid resource: enableLoopback.exe/,
    )
    assert.equal(
      fs.existsSync(file('src-tauri/resources/enableLoopback.exe')),
      false,
    )
    run([windows])
    assert.equal(
      fs.readFileSync(file('src-tauri/resources/enableLoopback.exe')).length,
      96,
    )
  })

  test('desktop workflow gates native Windows and Apple builds and publishes the backup feed', () => {
    const workflow = load(
      fs.readFileSync(
        new URL(
          '../.github/workflows/muacloud-release-desktop.yml',
          import.meta.url,
        ),
        'utf8',
      ),
    )
    const build = workflow.jobs['build-desktop']
    const gate = build.steps.find((step) =>
      step.run?.includes('cargo test --workspace'),
    )
    assert.ok(gate)
    assert.ok(
      build.steps.indexOf(gate) <
        build.steps.findIndex((step) => step.run?.includes('pnpm tauri build')),
    )
    for (const target of [arm, windows]) {
      assert.ok(
        build.strategy.matrix.include.some((item) => item.target === target),
      )
      assert.ok(gate.if.includes(`matrix.target == '${target}'`))
    }
    assert.equal(gate.shell, 'bash')
    assert.match(gate.run, /set -euo pipefail/)
    // On a clean runner generate_context! needs the actual frontend assets
    // before cargo compiles the tests, even with debug symbols disabled.
    assert.match(
      gate.run,
      /pnpm run web:build\s+test -s dist\/index\.html\s+cargo test --workspace/,
    )
    for (const task of ['test', 'clippy']) {
      const commands = gate.run
        .split('\n')
        .filter((line) => line.startsWith(`cargo ${task} `))
      assert.ok(commands.some((line) => line.includes('--workspace')))
      assert.ok(
        commands.some((line) =>
          line.includes('-p clash_verge_service_ipc --features standalone'),
        ),
      )
      for (const command of commands) {
        assert.ok(
          command.includes('--locked') &&
            command.includes('--target "$RUST_TARGET"'),
        )
      }
    }
    const publish = workflow.jobs.publish
    assert.ok(publish.needs.includes('build-desktop'))
    const generator = publish.steps.find((step) =>
      step.run?.includes('muacloud-update-manifest.mjs'),
    )
    assert.match(
      generator.run,
      /--backup-base-url https:\/\/a\.4iox\.com\/download/,
    )
    assert.match(generator.run, /sha256sum .*update.json update-backup.json/)
    const upload = publish.steps.find((step) =>
      step.run?.includes('gh release create'),
    )
    assert.ok(
      upload.run.includes(
        'distribution/update.json distribution/update-backup.json',
      ),
    )
  })
}
