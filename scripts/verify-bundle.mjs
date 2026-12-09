import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))

assert.equal(pkg.name, 'dsh-silkline', 'Package name must be dsh-silkline')
assert.equal(pkg.type, 'module', 'Package must be native ESM')
assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml', 'Must declare dsh.bundle.patch')
assert.equal(pkg.dsh?.client?.platform, 'web', 'Must declare dsh.client.platform = web')
assert.ok(pkg.exports?.['./client'], 'Must export ./client')
assert.ok(pkg.exports?.['./locale/*.json'], 'Must export ./locale/*.json')
assert.ok(pkg.exports?.['./icon'], 'Must export ./icon')
assert.ok(pkg.engines?.dsh, 'Must declare engines.dsh range')

for (const rel of pkg.files) {
  if (rel.includes('*')) continue
  const full = path.join(rootDir, rel)
  assert.ok(fs.existsSync(full), `Declared published path missing: ${rel}`)
}

for (const loc of ['en', 'zh']) {
  const locFile = path.join(rootDir, 'locale', `${loc}.json`)
  assert.ok(fs.existsSync(locFile), `Missing locale file: locale/${loc}.json`)
  const parsed = JSON.parse(fs.readFileSync(locFile, 'utf8'))
  assert.ok(parsed.meta?.title && parsed.meta?.description, `locale/${loc}.json must define meta.title & meta.description`)
  if (parsed.meta?.detail) {
    const detailPath = path.join(rootDir, parsed.meta.detail)
    assert.ok(fs.existsSync(detailPath), `Declared meta.detail missing: ${parsed.meta.detail}`)
    const detailText = fs.readFileSync(detailPath, 'utf8')
    assert.ok(!/<script|<iframe/i.test(detailText), 'DETAIL.md must not embed raw script/iframe tags')
  }
}

const iconSvg = fs.readFileSync(path.join(rootDir, 'icon.svg'), 'utf8')
assert.match(iconSvg, /<svg[^>]+viewBox="0 0 36 36"/, 'icon.svg must use 36x36 viewBox')
assert.ok(!/<script|<style|<text/i.test(iconSvg), 'icon.svg must omit script/style/text')

const patchText = fs.readFileSync(path.join(rootDir, 'cordis.patch.yml'), 'utf8')
assert.match(patchText, /id:\s*dsh-silkline/, 'cordis.patch.yml must insert dsh-silkline row')
assert.match(patchText, /name:\s*dsh-silkline/, 'cordis.patch.yml must reference package by name')

const tagIdx = process.argv.indexOf('--tag')
if (tagIdx !== -1 && process.argv[tagIdx + 1]) {
  const tag = process.argv[tagIdx + 1].replace(/^refs\/tags\//, '')
  assert.equal(tag, `v${pkg.version}`, `Tag ${tag} does not match package.json version v${pkg.version}`)
}

const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8')
assert.ok(readme.includes(`\`v${pkg.version}\``), `README.md missing v${pkg.version} version marker`)

const cff = fs.readFileSync(path.join(rootDir, 'CITATION.cff'), 'utf8')
assert.match(cff, new RegExp(`version:\\s*"${pkg.version.replace(/\./g, '\\.')}"`), `CITATION.cff missing version ${pkg.version}`)

const changelog = fs.readFileSync(path.join(rootDir, 'CHANGELOG.md'), 'utf8')
assert.ok(changelog.includes(`## ${pkg.version}`), `CHANGELOG.md missing heading "## ${pkg.version}"`)

for (const uiFile of ['packages/core/dist/client.js', 'packages/mobile-web/dist/app.js', 'packages/mobile-web/dist/index.html']) {
  const txt = fs.readFileSync(path.join(rootDir, uiFile), 'utf8')
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF✅❌⚠️💭🪁]/u.test(txt), `${uiFile} still contains emoji symbols`)
}


for (const subPkgRel of ['packages/core/package.json', 'packages/channel-im/package.json', 'packages/mobile-web/package.json']) {
  const subPkg = JSON.parse(fs.readFileSync(path.join(rootDir, subPkgRel), 'utf8'))
  assert.equal(subPkg.version, pkg.version, `${subPkgRel} version ${subPkg.version} must match root ${pkg.version}`)
}

console.log(`[verify-bundle] OK — ${pkg.name}@${pkg.version} bundle, version sync, and clean UI symbols verified.`)
