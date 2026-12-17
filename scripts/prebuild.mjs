import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'

import AdmZip from 'adm-zip'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { extract } from 'tar'

import { log_debug, log_error, log_success } from './utils.mjs'

// Check upstream versions on every run. Only reuse verified local binaries.
// Pass --force or -f to bypass all file caches.
const cwd = process.cwd()
const TEMP_DIR = path.join(cwd, 'node_modules/.verge')
const FORCE = process.argv.includes('--force') || process.argv.includes('-f')
const HASH_CACHE_FILE = path.join(TEMP_DIR, '.hash_cache.json')

const PLATFORM_MAP = {
  'x86_64-pc-windows-msvc': 'win32',
  'i686-pc-windows-msvc': 'win32',
  'aarch64-pc-windows-msvc': 'win32',
  'x86_64-apple-darwin': 'darwin',
  'aarch64-apple-darwin': 'darwin',
  'x86_64-unknown-linux-gnu': 'linux',
  'i686-unknown-linux-gnu': 'linux',
  'aarch64-unknown-linux-gnu': 'linux',
  'armv7-unknown-linux-gnueabihf': 'linux',
  'riscv64gc-unknown-linux-gnu': 'linux',
  'loongarch64-unknown-linux-gnu': 'linux',
}
const ARCH_MAP = {
  'x86_64-pc-windows-msvc': 'x64',
  'i686-pc-windows-msvc': 'ia32',
  'aarch64-pc-windows-msvc': 'arm64',
  'x86_64-apple-darwin': 'x64',
  'aarch64-apple-darwin': 'arm64',
  'x86_64-unknown-linux-gnu': 'x64',
  'i686-unknown-linux-gnu': 'ia32',
  'aarch64-unknown-linux-gnu': 'arm64',
  'armv7-unknown-linux-gnueabihf': 'arm',
  'riscv64gc-unknown-linux-gnu': 'riscv64',
  'loongarch64-unknown-linux-gnu': 'loong64',
}

const target =
  process.argv.slice(2).find((arg) => arg !== '--force' && arg !== '-f') ||
  process.env.CARGO_BUILD_TARGET
const SIDECAR_HOST =
  target ||
  execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(
    /^host:\s*(\S+)/m,
  )?.[1]
const platform = PLATFORM_MAP[SIDECAR_HOST]
const arch = ARCH_MAP[SIDECAR_HOST]
if (!platform || !arch)
  throw new Error(`Unsupported Rust target: ${SIDECAR_HOST}`)

const RESOURCES_DIR = path.join(cwd, 'src-tauri', 'resources')
const SIDECAR_DIR = path.join(cwd, 'src-tauri', 'sidecar')
// Linux service binaries are bundled as externalBin sidecars (see tauri.linux.conf.json)
const SERVICE_DIR = platform === 'linux' ? SIDECAR_DIR : RESOURCES_DIR

// =======================
// Hash Cache & File Hash
// =======================
async function calculateFileHash(filePath) {
  try {
    const fileBuffer = await fsp.readFile(filePath)
    const hashSum = createHash('sha256')
    hashSum.update(fileBuffer)
    return hashSum.digest('hex')
  } catch {
    return null
  }
}
async function loadHashCache() {
  try {
    if (fs.existsSync(HASH_CACHE_FILE)) {
      const data = await fsp.readFile(HASH_CACHE_FILE, 'utf-8')
      return JSON.parse(data)
    }
  } catch (err) {
    log_debug('Failed to load hash cache:', err.message)
  }
  return {}
}
async function saveHashCache(cache) {
  try {
    await fsp.mkdir(TEMP_DIR, { recursive: true })
    await fsp.writeFile(HASH_CACHE_FILE, JSON.stringify(cache, null, 2))
    log_debug('Hash cache saved')
  } catch (err) {
    log_debug('Failed to save hash cache:', err.message)
  }
}
async function hasFileChanged(filePath, targetPath) {
  if (FORCE) return true
  if (!fs.existsSync(targetPath)) return true
  const hashCache = await loadHashCache()
  const sourceHash = await calculateFileHash(filePath)
  const targetHash = await calculateFileHash(targetPath)
  if (!sourceHash || !targetHash) return true
  const cacheKey = targetPath
  const cachedHash = hashCache[cacheKey]
  if (cachedHash === sourceHash && sourceHash === targetHash) {
    return false
  }
  return true
}
async function updateHashCache(targetPath) {
  const hashCache = await loadHashCache()
  const hash = await calculateFileHash(targetPath)
  if (hash) {
    hashCache[targetPath] = hash
    await saveHashCache(hashCache)
  }
}

// =======================
// Meta maps (stable & alpha)
// =======================
const META_ALPHA_VERSION_URL =
  'https://github.com/MetaCubeX/mihomo/releases/download/Prerelease-Alpha/version.txt'
const META_ALPHA_URL_PREFIX = `https://github.com/MetaCubeX/mihomo/releases/download/Prerelease-Alpha`

const META_VERSION_URL =
  'https://github.com/MetaCubeX/mihomo/releases/latest/download/version.txt'
const META_URL_PREFIX = `https://github.com/MetaCubeX/mihomo/releases/download`

const META_ALPHA_MAP = {
  'win32-x64': 'mihomo-windows-amd64-v2',
  'win32-ia32': 'mihomo-windows-386',
  'win32-arm64': 'mihomo-windows-arm64',
  'darwin-x64': 'mihomo-darwin-amd64-v1-go122',
  'darwin-arm64': 'mihomo-darwin-arm64-go122',
  'linux-x64': 'mihomo-linux-amd64-v2',
  'linux-ia32': 'mihomo-linux-386',
  'linux-arm64': 'mihomo-linux-arm64',
  'linux-arm': 'mihomo-linux-armv7',
  'linux-riscv64': 'mihomo-linux-riscv64',
  'linux-loong64': 'mihomo-linux-loong64',
}

const META_MAP = {
  'win32-x64': 'mihomo-windows-amd64-v2',
  'win32-ia32': 'mihomo-windows-386',
  'win32-arm64': 'mihomo-windows-arm64',
  'darwin-x64': 'mihomo-darwin-amd64-v2-go122',
  'darwin-arm64': 'mihomo-darwin-arm64-go122',
  'linux-x64': 'mihomo-linux-amd64-v2',
  'linux-ia32': 'mihomo-linux-386',
  'linux-arm64': 'mihomo-linux-arm64',
  'linux-arm': 'mihomo-linux-armv7',
  'linux-riscv64': 'mihomo-linux-riscv64',
  'linux-loong64': 'mihomo-linux-loong64',
}

// =======================
// Fetch latest versions
// =======================
function proxyOptions() {
  const options = {}
  const httpProxy =
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy
  if (httpProxy) options.agent = new HttpsProxyAgent(httpProxy)

  return options
}

async function latestVersion(url) {
  const response = await fetch(url, proxyOptions())
  if (!response.ok)
    throw new Error(`Failed to fetch ${url}: ${response.status}`)
  const version = (await response.text()).trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version)) {
    throw new Error(`Invalid version returned by ${url}`)
  }
  return version
}

// =======================
// Validate availability
// =======================
if (!META_MAP[`${platform}-${arch}`]) {
  throw new Error(`clash meta unsupported platform "${platform}-${arch}"`)
}
if (!META_ALPHA_MAP[`${platform}-${arch}`]) {
  throw new Error(`clash meta alpha unsupported platform "${platform}-${arch}"`)
}

// =======================
// Build meta objects
// =======================
function clashMetaAlpha(version) {
  const name = META_ALPHA_MAP[`${platform}-${arch}`]
  const isWin = platform === 'win32'
  const urlExt = isWin ? 'zip' : 'gz'
  return {
    name: 'muacloud-mihomo-alpha',
    version,
    targetFile: `muacloud-mihomo-alpha-${SIDECAR_HOST}${isWin ? '.exe' : ''}`,
    exeFile: `${name}${isWin ? '.exe' : ''}`,
    zipFile: `${name}-${version}.${urlExt}`,
    downloadURL: `${META_ALPHA_URL_PREFIX}/${name}-${version}.${urlExt}`,
  }
}

function clashMeta(version) {
  const name = META_MAP[`${platform}-${arch}`]
  const isWin = platform === 'win32'
  const urlExt = isWin ? 'zip' : 'gz'
  return {
    name: 'muacloud-mihomo',
    version,
    targetFile: `muacloud-mihomo-${SIDECAR_HOST}${isWin ? '.exe' : ''}`,
    exeFile: `${name}${isWin ? '.exe' : ''}`,
    zipFile: `${name}-${version}.${urlExt}`,
    downloadURL: `${META_URL_PREFIX}/${version}/${name}-${version}.${urlExt}`,
  }
}

// =======================
// download helper (增强：status + magic bytes)
// =======================
async function downloadFile(url, outPath) {
  const response = await fetch(url, {
    ...proxyOptions(),
    method: 'GET',
    headers: { 'Content-Type': 'application/octet-stream' },
  })
  if (response.status !== 200) {
    throw new Error(`Failed to download ${url}: status ${response.status}`)
  }
  const buf = Buffer.from(await response.arrayBuffer())
  const length = response.headers.get('content-length')
  if (
    !buf.length ||
    (length !== null &&
      !response.headers.has('content-encoding') &&
      Number(length) !== buf.length)
  ) {
    throw new Error(`Empty or incomplete download: ${url}`)
  }
  await fsp.mkdir(path.dirname(outPath), { recursive: true })

  // 简单 magic 字节检查
  if (url.endsWith('.gz') || url.endsWith('.tgz')) {
    if (!(buf[0] === 0x1f && buf[1] === 0x8b)) {
      throw new Error(
        `Downloaded file for ${url} is not a valid gzip (magic mismatch).`,
      )
    }
  } else if (url.endsWith('.zip')) {
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
      throw new Error(
        `Downloaded file for ${url} is not a valid zip (magic mismatch).`,
      )
    }
  }

  await fsp.writeFile(outPath, buf)
  log_success(`download finished: ${url}`)
}

// =======================
// resolveSidecar (支持 zip / tgz / gz)
// =======================
async function resolveSidecar(binInfo) {
  const { name, version, targetFile, zipFile, exeFile, downloadURL } = binInfo
  const sidecarPath = path.join(SIDECAR_DIR, targetFile)
  const stamp = path.join(TEMP_DIR, `${targetFile}.json`)
  await fsp.mkdir(SIDECAR_DIR, { recursive: true })
  await fsp.mkdir(TEMP_DIR, { recursive: true })

  if (!FORCE) {
    const cache = await fsp
      .readFile(stamp, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    if (
      cache?.target === SIDECAR_HOST &&
      cache.version === version &&
      cache.url === downloadURL &&
      cache.sha256 &&
      cache.sha256 === (await calculateFileHash(sidecarPath))
    ) {
      if (platform !== 'win32') await fsp.chmod(sidecarPath, 0o755)
      log_success(`Verified ${name} ${version} (${SIDECAR_HOST})`)
      return
    }
  }

  // Stage the download next to its destination. Never reuse an interrupted
  // download or replace a working binary until extraction has succeeded.
  const tempDir = await fsp.mkdtemp(path.join(SIDECAR_DIR, '.prebuild-'))
  const archive = path.join(tempDir, zipFile)
  let binary = path.join(tempDir, exeFile)
  try {
    await downloadFile(downloadURL, archive)
    if (zipFile.endsWith('.zip') || zipFile.endsWith('.tgz')) {
      if (zipFile.endsWith('.zip'))
        new AdmZip(archive).extractAllTo(tempDir, true)
      else await extract({ cwd: tempDir, file: archive })
      if (!fs.existsSync(binary)) {
        const candidates = (await fsp.readdir(tempDir)).filter((entry) =>
          platform === 'win32' ? entry.endsWith('.exe') : !entry.includes('.'),
        )
        if (candidates.length !== 1)
          throw new Error(`Expected a single binary for ${name}`)
        binary = path.join(tempDir, candidates[0])
      }
    } else {
      await pipeline(
        fs.createReadStream(archive),
        zlib.createGunzip(),
        fs.createWriteStream(binary),
      )
    }
    const stat = await fsp.lstat(binary)
    if (!stat.isFile() || !stat.size)
      throw new Error(`Invalid binary for ${name}`)
    const sha256 = await calculateFileHash(binary)
    if (!sha256) throw new Error(`Could not hash ${name}`)
    if (platform !== 'win32') await fsp.chmod(binary, 0o755)
    await fsp.rename(binary, sidecarPath)
    await fsp.writeFile(
      stamp,
      JSON.stringify({
        target: SIDECAR_HOST,
        version,
        url: downloadURL,
        sha256,
      }),
    )
    log_success(
      `Installed ${name} ${version} (${SIDECAR_HOST}) SHA-256 ${sha256}`,
    )
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true })
  }
}

// GeoIPList and GeoSiteList are repeated field #1 messages. Check that all
// records fit in the downloaded buffer, including the final one.
function isGeoList(data) {
  let offset = 0
  while (offset < data.length) {
    if (data[offset++] !== 0x0a) return false
    let size = 0
    for (let shift = 0; ; shift += 7) {
      if (shift > 28 || offset >= data.length) return false
      const byte = data[offset++]
      size += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) break
    }
    if (!size || size > data.length - offset) return false
    offset += size
  }
  return offset > 0
}

function validResource(file, data) {
  if (file === 'Country.mmdb') {
    const marker = Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1')
    const index = data.lastIndexOf(marker)
    return (
      index > 0 &&
      index >= data.length - 128 * 1024 &&
      index + marker.length < data.length
    )
  }
  if (file === 'enableLoopback.exe') {
    if (data.length < 64 || data.toString('ascii', 0, 2) !== 'MZ') return false
    const pe = data.readUInt32LE(0x3c)
    return pe >= 64 && pe + 4 <= data.length && data.readUInt32LE(pe) === 0x4550
  }
  if (file === 'geosite.dat' || file === 'geoip.dat') return isGeoList(data)
  throw new Error(`Unsupported resource: ${file}`)
}

async function downloadResource(url, target) {
  const file = path.basename(target)
  if (!FORCE) {
    const cached = (await loadHashCache())[target]
    if (cached) {
      const data = await fsp.readFile(target).catch(() => null)
      if (
        data &&
        validResource(file, data) &&
        createHash('sha256').update(data).digest('hex') === cached
      ) {
        log_success(`Verified cached resource: ${file}`)
        return
      }
    }
  }
  // A failed refresh must leave both the previous file and its hash untouched.
  // Stage on the same filesystem so the final rename is atomic.
  const stage = await fsp.mkdtemp(path.join(path.dirname(target), '.resource-'))
  try {
    const candidate = path.join(stage, file)
    await downloadFile(url, candidate)
    if (!validResource(file, await fsp.readFile(candidate))) {
      throw new Error(`Invalid resource: ${file}`)
    }
    await fsp.rename(candidate, target)
    await updateHashCache(target)
  } finally {
    await fsp.rm(stage, { recursive: true, force: true })
  }
}

async function resolveResource(binInfo) {
  const { file, downloadURL, localPath, dir } = binInfo
  const baseDir = dir ?? RESOURCES_DIR
  const targetPath = path.join(baseDir, file)

  if (!FORCE && fs.existsSync(targetPath) && !downloadURL && !localPath) {
    log_success(`"${file}" already exists, skipping`)
    return
  }

  if (downloadURL) {
    await fsp.mkdir(baseDir, { recursive: true })
    await downloadResource(downloadURL, targetPath)
  }

  if (localPath) {
    if (!(await hasFileChanged(localPath, targetPath))) {
      return
    }
    await fsp.mkdir(baseDir, { recursive: true })
    await fsp.copyFile(localPath, targetPath)
    await updateHashCache(targetPath)
    log_success(`Copied file: ${file}`)
  }

  log_success(`${file} finished`)
}

// SimpleSC.dll (win plugin)
const resolvePlugin = async () => {
  const url =
    'https://nsis.sourceforge.io/mediawiki/images/e/ef/NSIS_Simple_Service_Plugin_Unicode_1.30.zip'
  const tempDir = path.join(TEMP_DIR, 'SimpleSC')
  const tempZip = path.join(
    tempDir,
    'NSIS_Simple_Service_Plugin_Unicode_1.30.zip',
  )
  const tempDll = path.join(tempDir, 'SimpleSC.dll')
  const pluginDir = path.join(process.env.APPDATA || '', 'Local/NSIS')
  const pluginPath = path.join(pluginDir, 'SimpleSC.dll')
  await fsp.mkdir(pluginDir, { recursive: true })
  await fsp.mkdir(tempDir, { recursive: true })
  if (!FORCE && fs.existsSync(pluginPath)) return
  try {
    if (!fs.existsSync(tempZip)) {
      await downloadFile(url, tempZip)
    }
    const zip = new AdmZip(tempZip)
    for (const entry of zip.getEntries()) {
      log_debug('"SimpleSC" entry', entry.entryName)
    }
    zip.extractAllTo(tempDir, true)
    if (fs.existsSync(tempDll)) {
      await fsp.cp(tempDll, pluginPath, { recursive: true, force: true })
      log_success(`unzip finished: "SimpleSC"`)
    } else {
      // 如果 dll 名称不同，尝试找到 dll
      const files = await fsp.readdir(tempDir)
      const dll = files.find((f) => f.toLowerCase().endsWith('.dll'))
      if (dll) {
        await fsp.cp(path.join(tempDir, dll), pluginPath, {
          recursive: true,
          force: true,
        })
        log_success(`unzip finished: "SimpleSC" (found ${dll})`)
      } else {
        throw new Error('SimpleSC.dll not found in zip')
      }
    }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true })
  }
}

// =======================
// Other resource resolvers (service, mmdb, geosite, geoip, enableLoopback)
// =======================
const SERVICE_BINARIES = [
  'muacloud-service',
  'muacloud-service-install',
  'muacloud-service-uninstall',
]

function serviceFileInfo(name) {
  const ext = platform === 'win32' ? '.exe' : ''
  const suffix = platform === 'linux' ? `-${SIDECAR_HOST}` : ''
  return {
    sourceFile: `${name}${ext}`,
    targetFile: `${name}${suffix}${ext}`,
  }
}

async function resolveServiceBundle() {
  const files = SERVICE_BINARIES.map((name) => {
    const info = serviceFileInfo(name)
    return {
      ...info,
      targetPath: path.join(SERVICE_DIR, info.targetFile),
    }
  })

  // Always ask Cargo to check the workspace, lockfile, features and target.
  // The reported executable paths work with custom target directories too.
  const report = execFileSync(
    'cargo',
    [
      'build',
      '--locked',
      '-p',
      'clash_verge_service_ipc',
      '--features',
      'standalone',
      '--bins',
      '--release',
      '--message-format=json-render-diagnostics',
      ...(target ? ['--target', SIDECAR_HOST] : []),
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 32 * 1024 * 1024,
    },
  )
  const artifacts = new Map()
  for (const line of report.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue
    const item = JSON.parse(line)
    if (
      item.reason === 'compiler-artifact' &&
      item.target?.kind?.includes('bin') &&
      item.executable
    ) {
      artifacts.set(item.target.name, item.executable)
    }
  }
  await fsp.mkdir(SERVICE_DIR, { recursive: true })
  for (const { sourceFile, targetFile, targetPath } of files) {
    const builtFile = artifacts.get(path.parse(sourceFile).name)
    if (
      !builtFile ||
      path.basename(builtFile) !== sourceFile ||
      !(await fsp.stat(builtFile)).size
    ) {
      throw new Error(
        `Expected service binary ${sourceFile} missing from Cargo build`,
      )
    }
    const sha256 = await calculateFileHash(builtFile)
    if (!sha256) throw new Error(`Could not hash ${sourceFile}`)
    if (FORCE || sha256 !== (await calculateFileHash(targetPath))) {
      await fsp.copyFile(builtFile, targetPath)
      if (sha256 !== (await calculateFileHash(targetPath)))
        throw new Error(`Copy failed for ${targetFile}`)
    }
    if (platform !== 'win32') await fsp.chmod(targetPath, 0o755)
    log_success(`Verified ${targetFile} (${SIDECAR_HOST}) SHA-256 ${sha256}`)
  }

  log_success('muacloud service bundle finished')
}

const resolveMmdb = () =>
  resolveResource({
    file: 'Country.mmdb',
    downloadURL: `https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb`,
  })
const resolveGeosite = () =>
  resolveResource({
    file: 'geosite.dat',
    downloadURL: `https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat`,
  })
const resolveGeoIP = () =>
  resolveResource({
    file: 'geoip.dat',
    downloadURL: `https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.dat`,
  })
const resolveEnableLoopback = () =>
  resolveResource({
    file: 'enableLoopback.exe',
    downloadURL: `https://github.com/Kuingsmile/uwp-tool/releases/download/latest/enableLoopback.exe`,
  })

const resolveSetDnsScript = () =>
  resolveResource({
    file: 'set_dns.sh',
    localPath: path.join(cwd, 'scripts/set_dns.sh'),
  })
const resolveUnSetDnsScript = () =>
  resolveResource({
    file: 'unset_dns.sh',
    localPath: path.join(cwd, 'scripts/unset_dns.sh'),
  })

// =======================
// Tasks
// =======================
const tasks = [
  {
    name: 'muacloud-mihomo-alpha',
    func: async () => {
      const version = await latestVersion(META_ALPHA_VERSION_URL)
      await resolveSidecar(clashMetaAlpha(version))
    },
    retry: 5,
  },
  {
    name: 'muacloud-mihomo',
    func: async () => {
      const version = await latestVersion(META_VERSION_URL)
      await resolveSidecar(clashMeta(version))
    },
    retry: 5,
  },
  { name: 'plugin', func: resolvePlugin, retry: 5, winOnly: true },
  { name: 'service', func: resolveServiceBundle, retry: 5 },
  { name: 'mmdb', func: resolveMmdb, retry: 5 },
  { name: 'geosite', func: resolveGeosite, retry: 5 },
  { name: 'geoip', func: resolveGeoIP, retry: 5 },
  {
    name: 'enableLoopback',
    func: resolveEnableLoopback,
    retry: 5,
    winOnly: true,
  },
  {
    name: 'set_dns_script',
    func: resolveSetDnsScript,
    retry: 5,
    macosOnly: true,
  },
  {
    name: 'unset_dns_script',
    func: resolveUnSetDnsScript,
    retry: 5,
    macosOnly: true,
  },
]

async function runTask() {
  const task = tasks.shift()
  if (!task) return
  if (task.winOnly && platform !== 'win32') return runTask()
  if (task.macosOnly && platform !== 'darwin') return runTask()
  if (task.linuxOnly && platform !== 'linux') return runTask()

  for (let i = 0; i < task.retry; i++) {
    try {
      await task.func()
      break
    } catch (err) {
      log_error(`task::${task.name} try ${i} ==`, err.message)
      if (i === task.retry - 1) throw err
    }
  }
  return runTask()
}

await runTask()
