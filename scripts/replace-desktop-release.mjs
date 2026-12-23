// Only for a signed tag build with a Replace-Release commit trailer of the
// form <release ID>@sha256:<digest of the currently published SHA256SUMS>.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

const {
  PUBLIC_RELEASE_REPOSITORY: repo,
  VERSION: version,
  RELEASE_TAG: tag,
} = process.env
const expected = process.argv[2]
assert.match(expected, /^\d+@sha256:[a-f0-9]{64}$/)
assert.equal(tag, 'v' + version)
assert.equal(process.env.GITHUB_REF, 'refs/tags/' + tag)
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' })
const api = 'repos/' + repo + '/releases'
const getRelease = () => JSON.parse(gh('api', api + '/tags/' + tag))
const assetUrl = (id) => api + '/assets/' + id
const rename = (id, name) =>
  gh('api', '-X', 'PATCH', assetUrl(id), '-f', 'name=' + name)
const digest = (path) =>
  'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex')
const release = getRelease()
const original = new Map(release.assets.map((asset) => [asset.name, asset]))
assert.equal(release.tag_name, tag)
assert(!release.draft && !release.prerelease && !release.immutable)
assert.equal(
  release.id + '@' + original.get('SHA256SUMS')?.digest,
  expected,
  'Release changed. Refusing to overwrite.',
)
const bundles = join('distribution', version)
const paths = [
  ...readdirSync(bundles)
    .sort()
    .map((name) => join(bundles, name)),
  'distribution/desktop-update.env',
  'distribution/update.json',
  'distribution/SHA256SUMS',
]
const files = paths.map((path) => ({
  name: basename(path),
  path,
  digest: digest(path),
}))
assert.deepEqual(files.map((f) => f.name).sort(), [...original.keys()].sort())
assert.notEqual(files.at(-1).digest, original.get('SHA256SUMS').digest)
const stage = mkdtempSync('stage-')
const pending = stage + '-new-'
const previous = stage + '-old-'
const uploads = files.map(({ path, name }) => {
  const upload = join(stage, pending + name)
  linkSync(path, upload)
  return upload
})

// Keep the working downloads while all replacements upload. Only swap names
// after checking every digest. Update metadata last and undo failed swaps.
const undo = []
let committed = false
try {
  gh('release', 'upload', tag, '--repo', repo, ...uploads)
  const staged = getRelease()
  assert.equal(staged.id, release.id)
  const byName = new Map(staged.assets.map((asset) => [asset.name, asset]))
  for (const { name, digest } of files) {
    assert.equal(byName.get(name)?.id, original.get(name).id)
    assert.equal(byName.get(pending + name)?.state, 'uploaded')
    assert.equal(byName.get(pending + name)?.digest, digest)
  }
  for (const { name } of files) {
    const oldId = original.get(name).id
    const newId = byName.get(pending + name).id
    rename(oldId, previous + name)
    undo.push(() => rename(oldId, name))
    rename(newId, name)
    undo.push(() => rename(newId, pending + name))
  }
  const active = getRelease()
  for (const { name, digest } of files) {
    assert.equal(active.assets.find((a) => a.name === name)?.digest, digest)
  }
  gh(
    'release',
    'edit',
    tag,
    '--repo',
    repo,
    '--notes-file',
    'docs/desktop-release-notes.md',
  )
  committed = true
} finally {
  if (!committed) {
    for (const restore of undo.reverse()) restore()
  }
  const prefix = committed ? previous : pending
  for (const asset of getRelease().assets) {
    if (files.some(({ name }) => asset.name === prefix + name))
      gh('api', '-X', 'DELETE', assetUrl(asset.id))
  }
}
console.log(
  'Verified and replaced',
  files.length,
  'assets at',
  release.html_url,
)
