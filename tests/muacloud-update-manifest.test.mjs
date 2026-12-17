// Run offline with node --test tests/muacloud-update-manifest.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

const version = '2.5.7'
const baseUrl = 'https://dark-fo.rest/download'
const backupUrl = 'https://a.4iox.com/download'
const rootUrl = `${baseUrl}/${version}/`
const setupName = `MuaCloud_${version}_x64-setup.exe`
const dmgName = (arch) => `MuaCloud_${version}_${arch}.dmg`
const appName = (arch) => `MuaCloud_${version}_${arch}.app.tar.gz`
const read = (file) => readFileSync(file, 'utf8')
const b64 = (value) => Buffer.from(value).toString('base64')

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const id = randomBytes(8)
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  const packet = (algorithm, data) =>
    b64(Buffer.concat([Buffer.from(algorithm), id, data]))
  const pubkey = b64(
    `untrusted comment: minisign public key\n${packet('Ed', raw)}\n`,
  )
  function signFile(file, algorithm = 'ED', name = basename(file)) {
    const bytes = readFileSync(file)
    const message =
      algorithm === 'ED'
        ? createHash('blake2b512').update(bytes).digest()
        : bytes
    const signature = sign(null, message, privateKey)
    const comment = `timestamp:1732000000\tfile:${name}`
    const global = sign(
      null,
      Buffer.concat([signature, Buffer.from(comment)]),
      privateKey,
    )
    const lines = [
      'untrusted comment: signature from tauri secret key',
      packet(algorithm, signature),
      `trusted comment: ${comment}`,
      b64(global),
    ]
    writeFileSync(`${file}.sig`, `${b64(`${lines.join('\n')}\n`)}\n`)
  }
  return { pubkey, signFile }
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'muacloud-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const input = join(root, 'input')
  const output = join(root, 'output')
  const script = join(root, 'scripts', 'muacloud-update-manifest.mjs')
  const notes = join(root, 'notes.txt')
  function put(file, data) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const { pubkey, signFile } = keypair()
  mkdirSync(dirname(script))
  copyFileSync(
    new URL('../scripts/muacloud-update-manifest.mjs', import.meta.url),
    script,
  )
  put(join(root, 'package.json'), JSON.stringify({ version }))
  put(
    join(root, 'src-tauri', 'Cargo.toml'),
    `[package]\nversion = "${version}"`,
  )
  put(
    join(root, 'src-tauri', 'tauri.conf.json'),
    JSON.stringify({
      version,
      productName: 'MuaCloud',
      identifier: 'com.muacloud.client',
      plugins: { updater: { pubkey } },
    }),
  )
  put(notes, '优化体验\r\n修复问题\n')
  const setup = join(input, 'desktop-x86_64-pc-windows-msvc', 'nsis', setupName)
  put(setup, 'MZ windows installer')
  signFile(setup)

  const target = (arch) =>
    join(input, `${arch === 'x64' ? 'x86_64' : arch}-apple-darwin`)
  const app = (arch) => join(target(arch), 'macos', 'MuaCloud.app.tar.gz')
  const dmg = (arch) => join(target(arch), 'dmg', dmgName(arch))
  function makeMac(arch, appVersion = version) {
    const contents = join(root, 'MuaCloud.app', 'Contents')
    put(
      join(contents, 'Info.plist'),
      `<plist><dict>
      <key>CFBundleIdentifier</key><string>com.muacloud.client</string>
      <key>CFBundleShortVersionString</key><string>${appVersion}</string>
      <key>CFBundleExecutable</key><string>muacloud-client</string>
    </dict></plist>`,
    )
    const binary = Buffer.alloc(32)
    binary.writeUInt32LE(0xfeedfacf)
    binary.writeUInt32LE(arch === 'x64' ? 0x01000007 : 0x0100000c, 4)
    put(join(contents, 'MacOS', 'muacloud-client'), binary)
    mkdirSync(dirname(app(arch)), { recursive: true })
    execFileSync('tar', ['-czf', app(arch), '-C', root, 'MuaCloud.app'])
    signFile(app(arch), arch === 'x64' ? 'Ed' : 'ED')
    put(dmg(arch), Buffer.from(`koly${arch}`.padEnd(512, '\0')))
  }
  makeMac('x64')
  makeMac('aarch64')
  const run = (url = baseUrl, includeNotes = true, backup) =>
    spawnSync(
      process.execPath,
      [
        script,
        '--input',
        input,
        '--output',
        output,
        '--base-url',
        url,
        ...(includeNotes ? ['--notes-file', notes] : []),
        ...(backup ? ['--backup-base-url', backup] : []),
      ],
      { encoding: 'utf8' },
    )
  return { root, input, output, setup, app, dmg, signFile, makeMac, run }
}

test('archives both identically named macOS bundles and builds Tauri and legacy URLs', (t) => {
  const { run, setup, app, output, dmg } = fixture(t)
  const result = run(`${baseUrl}/`)
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(read(join(output, 'update.json')))
  assert.equal(data.version, version)
  assert.equal(existsSync(join(output, 'update-backup.json')), false)
  assert.ok(Number.isFinite(Date.parse(data.pub_date)))
  assert.equal(data.notes, '优化体验\n修复问题')
  const record = (name, source) => {
    const dest = join(output, version, name)
    assert.deepEqual(readFileSync(dest), readFileSync(source))
    const signature = read(`${source}.sig`).trim()
    assert.equal(read(`${dest}.sig`), read(`${source}.sig`))
    return { url: rootUrl + name, signature }
  }
  assert.deepEqual(data.platforms, {
    'windows-x86_64': record(setupName, setup),
    'darwin-x86_64': record(appName('x64'), app('x64')),
    'darwin-aarch64': record(appName('aarch64'), app('aarch64')),
  })
  for (const arch of ['x64', 'aarch64']) {
    assert.deepEqual(
      readFileSync(join(output, version, dmgName(arch))),
      readFileSync(dmg(arch)),
    )
  }
  const env = read(join(output, 'desktop-update.env')).trim().split('\n')
  assert.deepEqual(env, [
    `windows_version=${version}`,
    `windows_download_url=${rootUrl}${setupName}`,
    `macos_version=${version}`,
    `macos_arm64_download_url=${rootUrl}${dmgName('aarch64')}`,
    `macos_apple_silicon_download_url=${rootUrl}${dmgName('aarch64')}`,
    `macos_intel_download_url=${rootUrl}${dmgName('x64')}`,
    'windows_update_notes=优化体验 修复问题',
    'macos_update_notes=优化体验 修复问题',
  ])
  assert.match(run().stderr, /overwrite/)
})

test('backup feed points to a separate HTTPS host with the same payloads, signatures and release time', (t) => {
  const { run, output } = fixture(t)
  const result = run(baseUrl, true, `${backupUrl}/`)
  assert.equal(result.status, 0, result.stderr)
  const primary = JSON.parse(read(join(output, 'update.json')))
  const backup = JSON.parse(read(join(output, 'update-backup.json')))
  const expected = structuredClone(primary)
  for (const entry of Object.values(expected.platforms)) {
    assert.ok(entry.url.startsWith(rootUrl))
    entry.url = entry.url.replace(baseUrl, backupUrl)
    assert.ok(entry.url.startsWith(`${backupUrl}/${version}/`))
    const filename = basename(entry.url)
    assert.equal(
      read(join(output, version, `${filename}.sig`)).trim(),
      entry.signature,
    )
  }
  assert.deepEqual(backup, expected)
  assert.ok(!read(join(output, 'desktop-update.env')).includes('a.4iox.com'))
})

test('rejects duplicate hosts, credentials, insecure or unsupported backup origins', (t) => {
  const { run, output } = fixture(t)
  for (const backup of [
    baseUrl,
    'http://a.4iox.com/download',
    'https://a.4iox.com:8443/download',
    'https://a.4iox.com.invalid/download',
    'https://name@a.4iox.com/download',
    `${backupUrl}?x=1`,
  ]) {
    assert.notEqual(run(baseUrl, true, backup).status, 0)
  }
  assert.equal(existsSync(output), false)
})

test('oversized release notes cannot publish either feed', (t) => {
  const { run, root, output } = fixture(t)
  writeFileSync(join(root, 'notes.txt'), 'x'.repeat(256 * 1024))
  assert.match(run(baseUrl, true, backupUrl).stderr, /Release asset too large/)
  for (const name of [
    'update.json',
    'update-backup.json',
    'desktop-update.env',
    version,
  ]) {
    assert.equal(existsSync(join(output, name)), false)
  }
})

test('supports flat, versioned architecture names and no notes', (t) => {
  const { app, input, output, run } = fixture(t)
  for (const arch of ['x64', 'aarch64'])
    for (const suffix of ['', '.sig']) {
      renameSync(app(arch) + suffix, join(input, appName(arch) + suffix))
    }
  const result = run(baseUrl, false)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(read(join(output, 'update.json'))).notes, '')
})

for (const [name, change, expected] of [
  [
    'oversized installer',
    (f) => truncateSync(f.setup, 350 * 1024 * 1024),
    /Release asset too large/,
  ],
  [
    'oversized signature',
    (f) => truncateSync(`${f.setup}.sig`, 256 * 1024),
    /Release asset too large/,
  ],
  ['missing DMG', (f) => rmSync(f.dmg('x64')), /Missing artifact/],
  ['missing signature', (f) => rmSync(`${f.setup}.sig`), /Missing signature/],
  [
    'placeholder signature',
    (f) => writeFileSync(`${f.setup}.sig`, 'placeholder'),
    /Base64/,
  ],
  ['wrong signing key', (f) => keypair().signFile(f.setup), /key ID mismatch/],
  [
    'altered installer',
    (f) => appendFileSync(f.setup, '!'),
    /Invalid updater signature/,
  ],
  [
    'altered trusted comment',
    (f) => {
      const file = `${f.setup}.sig`
      const decoded = Buffer.from(read(file), 'base64').toString()
      writeFileSync(file, b64(decoded.replace('timestamp:', 'Timestamp:')))
    },
    /trusted comment signature/,
  ],
  [
    'renamed installer',
    (f) => f.signFile(f.setup, 'ED', 'MuaCloud_0.0.1_x64-setup.exe'),
    /Signed installer name/,
  ],
  [
    'duplicate',
    (f) => copyFileSync(f.setup, join(f.input, setupName)),
    /Duplicate/,
  ],
  [
    'wrong version',
    (f) => renameSync(f.setup, f.setup.replace(version, '0.0.1')),
    /version or architecture/,
  ],
  [
    'incorrect DMG target',
    (f) =>
      renameSync(f.dmg('x64'), join(dirname(f.dmg('x64')), dmgName('aarch64'))),
    /version or architecture/,
  ],
  [
    'placeholder DMG',
    (f) => writeFileSync(f.dmg('x64'), 'not an image'),
    /Invalid disk image/,
  ],
  [
    'wrong signed Mac app version',
    (f) => f.makeMac('x64', '0.0.1'),
    /macOS app version/,
  ],
  [
    'signed Mac package under wrong target',
    (f) => {
      for (const suffix of ['', '.sig'])
        copyFileSync(f.app('aarch64') + suffix, f.app('x64') + suffix)
    },
    /Mach-O architecture/,
  ],
  [
    'ambiguous Mac app',
    (f) => renameSync(f.app('x64'), join(f.input, 'MuaCloud.app.tar.gz')),
    /version or architecture/,
  ],
  [
    'inconsistent versions',
    (f) => writeFileSync(join(f.root, 'package.json'), '{"version":"0.0.1"}'),
    /mismatched project versions/,
  ],
]) {
  test(`rejects ${name} without replacing published files`, (t) => {
    const f = fixture(t)
    change(f)
    mkdirSync(f.output)
    const file = join(f.output, 'update.json')
    writeFileSync(file, 'previous')
    const secondary = join(f.output, 'update-backup.json')
    writeFileSync(secondary, 'previous fallback')
    const result = f.run(baseUrl, true, backupUrl)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, expected)
    assert.equal(read(file), 'previous')
    assert.equal(read(secondary), 'previous fallback')
    assert.ok(!existsSync(join(f.output, version)))
    assert.ok(!existsSync(join(f.output, 'desktop-update.env')))
  })
}

test('rejects non-HTTPS, credentials, queries and fragments', (t) => {
  const { run } = fixture(t)
  for (const base of [
    'http://example.org',
    'https://u:p@example.org',
    `${baseUrl}?token=x`,
    `${baseUrl}#frag`,
  ]) {
    assert.match(run(base).stderr, /HTTPS base URL/)
  }
})
