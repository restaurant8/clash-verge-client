// Run with Node 24: node --test tests/desktop-update.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compareVersions,
  resolveClientUpdate,
  resolveUpdateOffer,
} from '../src/services/xboard/update.ts'

const installed = '2.5.7'
const native = { version: '2.5.9', notes: '原生更新', portable: false }
const url = 'https://example.org/MuaCloud_2.5.9_x64-setup.exe'
const remote = (overrides = {}, platform = 'windows') =>
  resolveClientUpdate(
    {
      version: '2.5.9',
      update_notes: '旧配置',
      force_update: false,
      windows_download_url: url,
      ...overrides,
    },
    installed,
    platform,
  )

test('desktop versions compare release, prerelease and build separately', () => {
  assert.ok(compareVersions('2.10.0', '2.9.99') > 0)
  assert.equal(compareVersions('v2.5.9+macos', '2.5.9+windows'), 0)
  assert.equal(compareVersions('2.5', '2.5.0'), 0)
  assert.ok(compareVersions('2.5.9-rc.10', '2.5.9-rc.2') > 0)
  assert.ok(compareVersions('2.5.9-rc.1', '2.5.9') < 0)
  assert.ok(compareVersions('2.5.9-alpha-1', '2.5.9-alpha-2') < 0)
  for (const bad of ['2.5.9-01', 'version 2.5.9', '2.5.9.1', '', '2.5.9-']) {
    assert.equal(compareVersions(bad, installed), null)
  }
})

test('platform version and policy take precedence, invalid or stale config stays silent', () => {
  assert.equal(remote({ windows_version: '2.5.7', force_update: true }), null)
  assert.equal(remote({ version: 'bad data', force_update: true }), null)
  assert.equal(remote({}, 'linux'), null)
  assert.equal(
    remote({ windows_force_update: false, force_update: true }).forceUpdate,
    false,
  )
  assert.equal(
    remote({ version: 'v2.6.0', force_update: true }).forceUpdate,
    true,
  )
  assert.equal(remote({ windows_version: '2.5.7-beta.1' }), null)
})

test('manual links require HTTPS and never become an in-app download', () => {
  for (const candidate of [
    'https://user:pass@example.org/a',
    'http://example.org',
    'file:///tmp/setup.exe',
    'javascript:alert(1)',
    'https://',
  ]) {
    assert.deepEqual(remote({ windows_download_url: candidate }).downloads, [])
  }
  const legacy = remote({
    windows_download_url: 'file:///local',
    latest_client_url: url,
  })
  assert.equal(legacy.downloads[0].url, url)
  assert.equal(resolveUpdateOffer(null, legacy, installed).canInstall, false)
})

test('macOS labels follow the artifact filename, including reversed XBoard fields', () => {
  const arm = 'https://example.org/x64/MuaCloud_2.5.9_aarch64.dmg?download=x64'
  const intel = 'https://example.org/arm64/MuaCloud_2.5.9_x64.dmg'
  const mac = remote(
    { macos_arm64_download_url: intel, macos_intel_download_url: arm },
    'macos',
  )
  assert.deepEqual(mac.downloads, [
    { label: 'Apple 芯片（M 系列）', url: arm },
    { label: 'Intel 芯片', url: intel },
  ])
  assert.equal(
    remote({ macos_download_url: intel }, 'macos').downloads[0].label,
    'Intel 芯片',
  )
  assert.equal(
    remote(
      { macos_arm64_download_url: arm, macos_intel_download_url: arm },
      'macos',
    ).downloads.length,
    1,
  )
})

test('optional metadata cannot replace a native release or attach mismatched external links', () => {
  for (const version of ['2.5.8', '2.5.10']) {
    const offer = resolveUpdateOffer(native, remote({ version }), installed)
    assert.equal(offer.canInstall, true)
    assert.equal(offer.version, native.version)
    assert.equal(offer.notes, native.notes)
    assert.deepEqual(offer.downloads, [])
  }
  assert.equal(
    resolveUpdateOffer({ ...native, version: installed }, null, installed),
    null,
  )
  assert.equal(
    resolveUpdateOffer({ ...native, notes: '' }, null, installed).canInstall,
    true,
  )
})

test('mandatory floor accepts a newer native release, rejects an older native candidate', () => {
  const force = (version) => remote({ version, windows_force_update: true })
  for (const version of ['2.5.8', '2.5.9']) {
    const offer = resolveUpdateOffer(native, force(version), installed)
    assert.equal(offer.forceUpdate, true)
    assert.equal(offer.canInstall, true)
    assert.equal(offer.version, native.version)
  }
  const blocked = resolveUpdateOffer(native, force('2.5.10'), installed)
  assert.equal(blocked.forceUpdate, true)
  assert.equal(blocked.canInstall, false)
  assert.equal(blocked.version, '2.5.10')
  const noLink = remote({
    windows_force_update: true,
    windows_download_url: '',
  })
  assert.equal(noLink.forceUpdate, true)
  assert.deepEqual(noLink.downloads, [])
})

test('portable builds use matching manual downloads only', () => {
  const portable = { ...native, portable: true }
  const offer = resolveUpdateOffer(portable, remote(), installed)
  assert.equal(offer.canInstall, false)
  assert.equal(offer.downloads[0].url, url)
  assert.deepEqual(
    resolveUpdateOffer(portable, remote({ version: '2.5.8' }), installed)
      .downloads,
    [],
  )
})

test('native commands receive only the confirmed version and ordered progress channel', async (t) => {
  const { mockIPC, clearMocks } = await import('@tauri-apps/api/mocks')
  const { checkDesktopUpdate, installDesktopUpdate } = await import(
    '../src/services/update.ts'
  )
  const calls = []
  const progress = []
  const stages = ['downloading', 'verifying', 'installing']
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  mockIPC((cmd, args) => {
    calls.push(cmd)
    if (cmd === 'check_desktop_update') return native
    assert.equal(cmd, 'install_desktop_update')
    assert.deepEqual(Object.keys(args).sort(), ['onProgress', 'version'])
    assert.equal(args.version, native.version)
    stages.forEach((stage, index) => {
      window.__TAURI_INTERNALS__.runCallback(args.onProgress.id, {
        index,
        message: { stage, downloaded: 100, total: 100 },
      })
    })
    window.__TAURI_INTERNALS__.runCallback(args.onProgress.id, {
      index: stages.length,
      end: true,
    })
  })
  assert.deepEqual(await checkDesktopUpdate(), native)
  assert.deepEqual(calls, ['check_desktop_update'])
  await installDesktopUpdate(native.version, (event) =>
    progress.push(event.stage),
  )
  assert.deepEqual(calls, ['check_desktop_update', 'install_desktop_update'])
  assert.deepEqual(progress, stages)
  mockIPC((cmd) => {
    assert.equal(cmd, 'install_desktop_update')
    throw Error('下载或签名校验失败，未安装更新，请重试')
  })
  await assert.rejects(
    installDesktopUpdate(native.version, () => {}),
    /签名校验失败/,
  )
})
