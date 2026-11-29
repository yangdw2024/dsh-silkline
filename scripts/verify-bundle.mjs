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

console.log('[verify-bundle] OK — dsh.bundle manifest, client exports, locales, icon, and Cordis patch layer verified.')
