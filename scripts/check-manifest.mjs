// Dependency-free release check: manifest targets, locale metadata, icons,
// awesome entry, bundle patch, docs presence, and syntax. Run by `npm run
// check` and by CI; it never imports the plugin or loads it into a DSH process.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (name) => join(root, name)
const fail = (message) => { throw new Error(message) }
const expand = (pattern) => {
  if (!pattern.includes('*')) return existsSync(at(pattern)) ? [pattern] : []
  const dir = dirname(pattern)
  const base = pattern.slice(pattern.lastIndexOf('/') + 1)
  if (!existsSync(at(dir))) return []
  const matcher = new RegExp('^' + base.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
  return readdirSync(at(dir)).filter((name) => matcher.test(name)).map((name) => (dir === '.' ? name : dir + '/' + name))
}
const mustExist = (pattern, label) => {
  if (expand(pattern).length === 0) fail(label + ' has no match for ' + pattern)
}

const pkg = JSON.parse(readFileSync(at('package.json'), 'utf8'))
if (typeof pkg.name !== 'string' || !/^dsh-[a-z0-9-]+$/.test(pkg.name)) fail('package.json name must be a dsh-* package')
if (pkg.private === true) fail('package.json must not be private for npm publishing')
if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pkg.version)) fail('package.json version is not semver')
if (pkg.type !== 'module') fail('package.json type must be module')
if (pkg.main !== 'index.js') fail('package.json main must be index.js')
if (typeof pkg.description !== 'string' || pkg.description.trim() === '') fail('package.json description is missing')
if (pkg.license !== 'MIT') fail('package.json license must be MIT')
if (!pkg.repository?.url?.includes(pkg.name)) fail('package.json repository URL does not point at this package')
if (typeof pkg.engines?.node !== 'string' || pkg.engines.node.trim() === '') fail('package.json engines.node is missing')
if (typeof pkg.engines?.dsh !== 'string' || pkg.engines.dsh.trim() === '') fail('package.json engines.dsh is missing')

const index = readFileSync(at('index.js'), 'utf8')
if (!/export\s+const\s+name\s*=/.test(index)) fail('index.js does not export a plugin name')
if (!/export\s+const\s+inject\s*=/.test(index)) fail('index.js does not export inject')
if (!/export\s+function\s+apply\s*\(/.test(index)) fail('index.js does not export apply()')

const packagePath = (value) => typeof value === 'string' && value.length > 0
  && !value.startsWith('/') && !value.split(/[\\/]/).includes('..')
const shippedPattern = (pattern) => (pkg.files || []).some((entry) => {
  const target = String(pattern).replace(/^\.\//, '')
  const normalized = String(entry).replace(/^\.\//, '').replace(/\/$/, '')
  if (normalized === target) return true
  if (!normalized.includes('*')) return target.startsWith(normalized + '/')
  const regex = new RegExp('^' + normalized
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*') + '$')
  return regex.test(target)
})
for (const [key, target] of Object.entries(pkg.exports || {})) {
  if (!packagePath(target)) fail('exports[' + key + '] must stay inside the package')
  mustExist(target, 'exports[' + key + ']')
}
for (const entry of pkg.files || []) {
  if (!packagePath(entry) && entry !== 'lib') fail('files entry must stay inside the package: ' + String(entry))
  mustExist(entry, 'files entry')
}
for (const entry of [
  'index.js',
  'cordis.patch.yml',
  'README.md',
  'LICENSE',
  'icon.svg',
  'assets/icon-180.png',
  'docs/README.md',
]) {
  mustExist(entry, 'runtime file')
  if (!shippedPattern(entry)) fail(entry + ' is not covered by package.json files')
}
for (const entry of ['lib', 'locale', 'docs']) {
  if (!(pkg.files || []).some((item) => item === entry || item.startsWith(entry + '/'))) {
    fail(entry + ' is not covered by package.json files')
  }
}

const dsh = pkg.dsh || {}
if (!dsh.bundle || typeof dsh.bundle.patch !== 'string') fail('dsh.bundle.patch is missing')
mustExist(dsh.bundle.patch, 'dsh.bundle.patch')
const patch = readFileSync(at(dsh.bundle.patch), 'utf8')
if (!patch.includes('name: ' + pkg.name)) fail(dsh.bundle.patch + ' does not insert ' + pkg.name)
if (dsh.client !== undefined) fail('this Host-only plugin must not declare dsh.client')
if (existsSync(at('client.js'))) fail('this Host-only plugin must not ship client.js')

// Host-only, dependency-free runtime: official harness packages must never be
// hard dependencies or imported directly, because that pins the host and breaks
// every profile it is installed into.
if (Object.keys(pkg.dependencies || {}).length > 0) fail('package.json dependencies must stay empty')
for (const name of Object.keys(pkg.peerDependencies || {})) {
  if (!name.startsWith('@deepseek-ai/')) continue
  if (typeof pkg.peerDependencies[name] !== 'string' || pkg.peerDependencies[name].length === 0) {
    fail('peerDependencies.' + name + ' must declare a version range')
  }
  if (pkg.peerDependenciesMeta?.[name]?.optional !== true) {
    fail('peerDependenciesMeta.' + name + '.optional must be true')
  }
}

let referenceDetail = null
for (const locale of ['en', 'zh']) {
  const file = 'locale/' + locale + '.json'
  mustExist(file, 'manifest locale')
  const document = JSON.parse(readFileSync(at(file), 'utf8'))
  if (!document.meta || typeof document.meta.title !== 'string' || document.meta.title.length === 0) fail(file + ' has no meta.title')
  if (typeof document.meta.description !== 'string' || document.meta.description.length === 0) fail(file + ' has no meta.description')
  if (document.meta.detail !== undefined) {
    if (typeof document.meta.detail !== 'string' || !document.meta.detail.trim().endsWith('.md')) fail(file + ' meta.detail must name a markdown file')
    if (document.meta.detail.startsWith('/') || document.meta.detail.split('/').includes('..')) fail(file + ' meta.detail must stay inside the package')
    mustExist(document.meta.detail, file + ' meta.detail')
  }
  if (!referenceDetail) referenceDetail = document.meta.detail ?? null
  else if ((document.meta.detail ?? null) !== referenceDetail) fail('locale meta.detail differs between en.json and zh.json')
}

const icon = pkg.icon || pkg.exports?.['./icon']
if (typeof icon !== 'string') fail('package.json has no icon')
if (!packagePath(icon)) fail('package.json icon must stay inside the package')
mustExist(icon, 'icon')
if (!shippedPattern(icon)) fail(icon + ' is not covered by package.json files')
const iconText = readFileSync(at(icon), 'utf8').trim()
if (icon.endsWith('.svg')) {
  if (!iconText.startsWith('<svg') && !iconText.startsWith('<?xml')) fail(icon + ' is not SVG')
  if (statSync(at(icon)).size > 256 * 1024) fail(icon + ' exceeds 256 KiB')
}

// Storefront tile: a GitHub-hosted raster image, because the listing refuses
// vectors. assets/icon-180.png is the file the awesome entry points at and it
// ships in the package.
const rasterIcon = 'assets/icon-180.png'
mustExist(rasterIcon, 'storefront icon')
if (!(pkg.files || []).includes(rasterIcon)) fail(rasterIcon + ' is not in package.json files')
const raster = readFileSync(at(rasterIcon))
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
if (raster.length < 24 || !raster.subarray(0, 8).equals(pngSignature)) fail(rasterIcon + ' is not a PNG')
if (raster.subarray(12, 16).toString('ascii') !== 'IHDR') fail(rasterIcon + ' has no IHDR chunk')
if (raster.length > 256 * 1024) fail(rasterIcon + ' exceeds 256 KiB')
const tileWidth = raster.readUInt32BE(16)
const tileHeight = raster.readUInt32BE(20)
if (tileWidth !== tileHeight) fail(rasterIcon + ' must be square (got ' + tileWidth + 'x' + tileHeight + ')')
if (tileWidth < 96 || tileWidth > 1024) fail(rasterIcon + ' should be 96-1024 px (got ' + tileWidth + ')')

const contrib = 'contrib/awesome-dsh-plugin/HanEightTurtle__' + pkg.name + '.yml'
if (!existsSync(at(contrib))) fail('missing awesome-dsh-plugin entry ' + contrib)
const contribText = readFileSync(at(contrib), 'utf8')
if (!contribText.includes('name: HanEightTurtle/' + pkg.name)) fail(contrib + ' does not name HanEightTurtle/' + pkg.name)
if (!contribText.includes('url: https://github.com/HanEightTurtle/' + pkg.name)) fail(contrib + ' url does not match the repository')
if (!contribText.includes('icon: https://raw.githubusercontent.com/HanEightTurtle/' + pkg.name + '/main/' + rasterIcon)) {
  fail(contrib + ' does not point at the GitHub-hosted raster icon')
}

for (const file of ['index.js', 'lib/align.js', ...expand('lib/*.js'), ...expand('scripts/*.mjs'), ...expand('test/*.mjs')]) {
  execFileSync(process.execPath, ['--check', at(file)], { stdio: 'pipe' })
}
for (const file of ['index.js', ...expand('lib/*.js')]) {
  const text = readFileSync(at(file), 'utf8')
  if (text.includes('@deepseek-ai/')) fail(file + ' imports a host package directly; use ctx services only')
}
if (statSync(at('README.md')).size < 200) fail('README.md is unexpectedly short')
for (const doc of ['docs/README.md', 'docs/project.md', 'docs/architecture.md', 'docs/modules/compaction-cache.md', 'docs/code/implementation.md']) {
  mustExist(doc, 'documentation file')
}

console.log(pkg.name + ' manifest check passed')
