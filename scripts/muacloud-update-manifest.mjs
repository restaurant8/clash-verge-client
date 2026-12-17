// Run on the release runner, after downloading each target to its own directory.
// No signing key or npm install is needed. Only inspect macOS archives after
// verifying both Minisign signatures against the public key compiled into Tauri.
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

// Buffer.from(..., 'base64') alone accepts truncated and non-Base64 input.
function decode(text) {
  const bytes = Buffer.from(text, 'base64')
  check(bytes.length && bytes.toString('base64') === text, 'Invalid Base64')
  return bytes
}

function unpack(encoded, count) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(decode(encoded))
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
  check(
    lines.length === count && lines[0].startsWith('untrusted comment: '),
    'Invalid Minisign format',
  )
  return lines
}

function getPublicKey(encoded) {
  const packet = decode(unpack(encoded, 2)[1])
  check(
    packet.length === 42 && /^E[dD]$/.test(packet.subarray(0, 2).toString()),
    'Invalid updater public key',
  )
  return {
    id: packet.subarray(2, 10),
    key: createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: packet.subarray(10).toString('base64url'),
      },
      format: 'jwk',
    }),
  }
}

function verifyArtifact(file, encoded, publicKey) {
  const [, signed, comment, global] = unpack(encoded, 4)
  const packet = decode(signed)
  const algorithm = packet.subarray(0, 2).toString()
  check(
    packet.length === 74 && /^E[dD]$/.test(algorithm),
    'Invalid Minisign signature',
  )
  check(packet.subarray(2, 10).equals(publicKey.id), 'Updater key ID mismatch')
  check(comment.startsWith('trusted comment: '), 'Missing trusted comment')
  const trusted = comment.slice('trusted comment: '.length)
  const signature = packet.subarray(10)
  const countersigned = Buffer.concat([signature, Buffer.from(trusted)])
  check(
    verify(null, countersigned, publicKey.key, decode(global)),
    'Invalid trusted comment signature',
  )
  // NSIS installers can use a 32-bit launcher even for a 64-bit application.
  // Check the original signed installer name, not the launcher's PE CPU type.
  if (file.endsWith('.exe')) {
    const originalName = trusted.match(/(?:^|\t)file:([^\t]+)/)?.[1]
    check(
      !originalName || originalName === basename(file),
      'Signed installer name mismatch',
    )
  }
  const data = readFileSync(file)
  const message =
    algorithm === 'ED' ? createHash('blake2b512').update(data).digest() : data
  check(
    verify(null, message, publicKey.key, signature),
    'Invalid updater signature',
  )
  if (file.endsWith('.exe'))
    check(data.subarray(0, 2).toString() === 'MZ', 'Invalid Windows installer')
}

// Tauri creates two identically named MuaCloud.app.tar.gz files. The directory
// selects the intended platform. Verify it against the signed payload as well.
function checkMacApp(file, arch, config) {
  const readMember = (name, maxBuffer) =>
    execFileSync(
      'tar',
      ['-xOzf', file, `${config.productName}.app/Contents/${name}`],
      { maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] },
    )
  const plist = readMember('Info.plist', 1024 * 1024).toString()
  const field = (key) =>
    new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1]
  check(
    field('CFBundleIdentifier') === config.identifier,
    'Wrong macOS bundle identifier',
  )
  check(
    field('CFBundleShortVersionString') === config.version,
    'Wrong macOS app version',
  )
  const executable = field('CFBundleExecutable')
  check(
    executable && /^[\w. -]+$/.test(executable),
    'Invalid CFBundleExecutable',
  )
  const binary = readMember(`MacOS/${executable}`, 512 * 1024 * 1024)
  const cpuType = arch === 'x64' ? 0x01000007 : 0x0100000c
  check(
    binary.length >= 8 &&
      binary.readUInt32LE(0) === 0xfeedfacf &&
      binary.readUInt32LE(4) === cpuType,
    `Wrong Mach-O architecture, expected ${arch}`,
  )
}

// Tauri distributes compressed UDIF disk images for manual installation.
// Their trailer identifies the format, not the trustworthiness of the image.
function checkDiskImage(file) {
  const marker = Buffer.alloc(4)
  const size = statSync(file).size
  const fd = openSync(file, 'r')
  try {
    if (size >= 512) readSync(fd, marker, 0, marker.length, size - 512)
    check(marker.toString() === 'koly', `Invalid disk image: ${basename(file)}`)
  } finally {
    closeSync(fd)
  }
}

function* walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    check(!entry.isSymbolicLink(), `Unexpected symbolic link: ${path}`)
    if (entry.isDirectory()) yield* walk(path)
    else if (entry.isFile()) yield path
  }
}

function classify(path, name, version) {
  const filename = basename(path)
  const directory = dirname(path).toLowerCase()
  const x64 = /(?:^|[^a-z0-9])(?:x86_64|x64|amd64)(?:$|[^a-z0-9])/.test(
    directory,
  )
  const arm = /(?:^|[^a-z0-9])(?:aarch64|arm64)(?:$|[^a-z0-9])/.test(directory)
  const windows = /windows|win32/.test(directory)
  const mac = /darwin|macos|apple/.test(directory)
  const badArch =
    /(?:^|[^a-z0-9])(?:i686|x86(?!_64)|universal|armv7)(?:$|[^a-z0-9])/.test(
      directory,
    )
  const invalid = `Unexpected product, version or architecture: ${path}`
  check(!badArch && !(arm && x64), invalid)
  const prefix = `${name}_${version}`
  if (filename.endsWith('.exe')) {
    check(!arm && !mac && filename === `${prefix}_x64-setup.exe`, invalid)
    return 'setup'
  }
  check(!windows, invalid)
  for (const arch of ['x64', 'aarch64']) {
    if ((arch === 'x64' && arm) || (arch === 'aarch64' && x64)) continue
    if (filename === `${prefix}_${arch}.dmg`) return `dmg-${arch}`
    const tags = arch === 'x64' ? ['x64', 'x86_64'] : ['aarch64', 'arm64']
    const appNames = tags.flatMap((tag) => [
      `${name}_${tag}`,
      `${prefix}_${tag}`,
    ])
    if (arm || x64) appNames.push(name, prefix)
    if (appNames.some((stem) => filename === `${stem}.app.tar.gz`))
      return `app-${arch}`
  }
  throw new Error(invalid)
}

// The distribution puller rejects larger assets. Check before publishing a
// release that can never be served through the existing puller.
const metadataLimit = 256 * 1024
const packageLimit = 350 * 1024 * 1024

function findBundles(input, config) {
  const files = new Map()
  const signatures = new Set()
  for (const path of walk(input)) {
    if (!/\.(?:exe|dmg|app\.tar\.gz)(?:\.sig)?$/i.test(path)) continue
    const size = statSync(path).size
    check(size, `Empty artifact: ${path}`)
    check(
      size < (path.endsWith('.sig') ? metadataLimit : packageLimit),
      `Release asset too large: ${path}`,
    )
    if (path.endsWith('.sig')) {
      signatures.add(path)
      continue
    }
    const id = classify(
      relative(input, path),
      config.productName,
      config.version,
    )
    check(!files.has(id), `Duplicate artifact for ${id}: ${path}`)
    files.set(id, path)
  }
  for (const id of [
    'setup',
    'dmg-x64',
    'dmg-aarch64',
    'app-x64',
    'app-aarch64',
  ]) {
    const file = files.get(id)
    check(file, `Missing artifact: ${id}`)
    const hasSignature = signatures.delete(`${file}.sig`)
    check(
      hasSignature || id.startsWith('dmg-'),
      `Missing signature: ${file}.sig`,
    )
  }
  check(!signatures.size, `Unmatched signature: ${[...signatures].join(', ')}`)
  return files
}

function distributionBase(value) {
  const base = new URL(value)
  check(
    ['https://dark-fo.rest', 'https://a.4iox.com'].includes(base.origin) &&
      base.protocol === 'https:' &&
      !base.username &&
      !base.password &&
      !/[?#\s\\]/.test(value),
    'Expected an allowed HTTPS base URL without credentials, query or fragment',
  )
  return base.href.replace(/\/+$/, '')
}

function generate({
  input,
  output,
  'base-url': baseUrl,
  'backup-base-url': backupUrl,
  'notes-file': notesFile,
}) {
  check(
    input && output && baseUrl,
    'Usage: node scripts/muacloud-update-manifest.mjs --input DIR --output DIR --base-url HTTPS_URL [--backup-base-url HTTPS_URL] [--notes-file FILE]',
  )
  const base = distributionBase(baseUrl)
  const backup = backupUrl === undefined ? null : distributionBase(backupUrl)
  if (backup) {
    check(
      new URL(base).hostname === 'dark-fo.rest' &&
        new URL(backup).hostname === 'a.4iox.com',
      'Primary and backup hosts must be dark-fo.rest and a.4iox.com respectively',
    )
  }
  const readProject = (file) =>
    readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const { version } = JSON.parse(readProject('package.json'))
  const config = JSON.parse(readProject('src-tauri/tauri.conf.json'))
  const rustVersion = readProject('src-tauri/Cargo.toml').match(
    /^version\s*=\s*"([^"]+)"/m,
  )?.[1]
  check(
    typeof version === 'string' &&
      /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/.test(
        version,
      ) &&
      version === config.version &&
      version === rustVersion,
    'Invalid or mismatched project versions',
  )
  check(
    config.productName === 'MuaCloud' && config.identifier,
    'Unexpected Tauri product',
  )
  const key = getPublicKey(config.plugins.updater.pubkey)
  const files = findBundles(resolve(input), config)
  const notes = notesFile
    ? readFileSync(notesFile, 'utf8').trim().replace(/\r\n/g, '\n')
    : ''
  const releaseUrl = `${base}/${version}`
  const target = join(output, version)
  check(
    !existsSync(target),
    `Refusing to overwrite an existing release: ${target}`,
  )
  mkdirSync(output, { recursive: true })
  const stage = mkdtempSync(join(output, '.staging-'))
  const packages = join(stage, version)
  const urls = new Map()
  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {},
  }
  const backupManifest = backup && { ...manifest, platforms: {} }
  try {
    mkdirSync(packages)
    for (const [id, source] of files) {
      const arch = id.split('-')[1]
      const filename = id.startsWith('app-')
        ? `${config.productName}_${version}_${arch}.app.tar.gz`
        : basename(source)
      const dest = join(packages, filename)
      copyFileSync(source, dest)
      const url = `${releaseUrl}/${filename}`
      urls.set(id, url)
      const dmg = id.startsWith('dmg-')
      if (dmg) {
        checkDiskImage(dest)
        if (!existsSync(`${source}.sig`)) continue
      }
      copyFileSync(`${source}.sig`, `${dest}.sig`)
      const signature = readFileSync(`${dest}.sig`, 'utf8').trim()
      check(
        signature.length <= 8192,
        `Signature too large for the updater: ${source}`,
      )
      try {
        verifyArtifact(dest, signature, key)
        if (id.startsWith('app-')) checkMacApp(dest, arch, config)
      } catch (error) {
        throw new Error(`${source}: ${error.message}`, { cause: error })
      }
      if (!dmg) {
        const platform =
          id === 'setup'
            ? 'windows-x86_64'
            : arch === 'x64'
              ? 'darwin-x86_64'
              : 'darwin-aarch64'
        manifest.platforms[platform] = { url, signature }
        if (backupManifest) {
          backupManifest.platforms[platform] = {
            url: `${backup}/${version}/${filename}`,
            signature,
          }
        }
      }
    }

    // Keep the Android/global version and forced-update policy untouched.
    // Older clients parse one line per key, with no backslash escapes.
    const env = [
      `windows_version=${version}`,
      `windows_download_url=${urls.get('setup')}`,
      `macos_version=${version}`,
      `macos_arm64_download_url=${urls.get('dmg-aarch64')}`,
      `macos_apple_silicon_download_url=${urls.get('dmg-aarch64')}`,
      `macos_intel_download_url=${urls.get('dmg-x64')}`,
    ]
    if (notes) {
      const brief = notes.replace(/\s+/g, ' ')
      env.push(`windows_update_notes=${brief}`, `macos_update_notes=${brief}`)
    }
    writeFileSync(join(stage, 'desktop-update.env'), `${env.join('\n')}\n`)
    const feeds = new Map()
    if (backupManifest) feeds.set('update-backup.json', backupManifest)
    feeds.set('update.json', manifest)
    for (const [name, feed] of feeds) {
      const json = `${JSON.stringify(feed, null, 2)}\n`
      check(
        Buffer.byteLength(json) < metadataLimit,
        `Release asset too large: ${name}`,
      )
      writeFileSync(join(stage, name), json)
    }
    // Publish the primary manifest last. A rejected input never replaces the live metadata.
    for (const file of [version, 'desktop-update.env', ...feeds.keys()]) {
      renameSync(join(stage, file), join(output, file))
    }
    console.log(
      `Verified ${version} for ${Object.keys(manifest.platforms).join(', ')}`,
    )
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

try {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      output: { type: 'string' },
      'base-url': { type: 'string' },
      'backup-base-url': { type: 'string' },
      'notes-file': { type: 'string' },
    },
  })
  generate(values)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
