// Minimal release check: package boundaries, packed runtime files and syntax.
// It never imports the plugin or touches DSH profile state.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (name) => join(root, name)
const fail = (message) => { throw new Error(message) }
const read = (name) => readFileSync(at(name), 'utf8')

const pkg = JSON.parse(read('package.json'))
if (pkg.private === true) fail('package.json must not be private for npm publishing')
if (pkg.type !== 'module') fail('package.json type must be module')
if (pkg.main !== 'index.js') fail('package.json main must be index.js')

const dsh = pkg.dsh || {}
if (typeof dsh.bundle?.patch !== 'string' || !existsSync(at(dsh.bundle.patch))) {
  fail('dsh.bundle.patch must point to an existing file')
}
if (dsh.client !== undefined || existsSync(at('client.js'))) {
  fail('this Host-only plugin must not declare dsh.client or ship client.js')
}

if (Object.keys(pkg.dependencies || {}).length > 0) fail('package.json dependencies must stay empty')

for (const locale of ['locale/en.json', 'locale/zh.json']) {
  const data = JSON.parse(read(locale))
  if (typeof data?.meta?.title !== 'string' || typeof data?.meta?.description !== 'string') {
    fail(locale + ' must define meta.title and meta.description')
  }
}

for (const icon of ['icon.svg', 'assets/icon-180.png']) {
  if (!existsSync(at(icon))) fail('missing ' + icon)
}

if (!/^\s*name:\s*dsh-compaction-warm-cache\s*$/m.test(read(dsh.bundle.patch))) {
  fail('bundle patch must mount dsh-compaction-warm-cache')
}

const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' }))[0]
  .files.map((file) => file.path)
for (const file of [
  'index.js', 'cordis.patch.yml', 'README.md', 'LICENSE',
  'locale/en.json', 'locale/zh.json', 'icon.svg', 'assets/icon-180.png',
]) {
  if (!packed.includes(file)) fail('npm package is missing ' + file)
}

const runtime = read('index.js')
if (/\bfrom\s+['"]@deepseek-ai\/|\bimport\s*['"]@deepseek-ai\/|\brequire\s*\(\s*['"]@deepseek-ai\/|\bimport\s*\(\s*['"]@deepseek-ai\//.test(runtime)) {
  fail('index.js imports a host package directly; use ctx services only')
}
execFileSync(process.execPath, ['--check', at('index.js')], { stdio: 'pipe' })

console.log(pkg.name + ' manifest check passed')
