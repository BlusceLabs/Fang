// Lists every missing relative-import target in src/ with the symbols imported from it.
import { readdirSync, readFileSync, existsSync, statSync } from 'fs'
import { dirname, join, resolve, relative } from 'path'

const root = resolve(import.meta.dir, '..')
const srcRoot = join(root, 'src')
const files: string[] = []
function walk(dir: string) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full)
    else if (/\.(ts|tsx)$/.test(entry)) files.push(full)
  }
}
walk(srcRoot)

function resolveTarget(baseDir: string, spec: string): string | null {
  const base = resolve(baseDir, spec)
  const candidates = [base, base.replace(/\.jsx?$/, '.ts'), base.replace(/\.jsx?$/, '.tsx'), join(base, 'index.ts'), join(base, 'index.tsx'), base.replace(/\.js$/, '.d.ts')]
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c
  return null
}

type Stmt = { kind: 'import' | 'export'; typeOnly: boolean; clause: string; spec: string }
function parseStatements(text: string): Stmt[] {
  const lines = text.split(/\r?\n/)
  const out: Stmt[] = []
  let acc: string | null = null
  const depth = (s: string) => (s.match(/\{/g)?.length ?? 0) - (s.match(/\}/g)?.length ?? 0)
  for (const line of lines) {
    const trimmed = line.trim()
    if (acc === null) {
      if (!/^import\s|^import\{|^export\s+(type\s+)?(\{|\*)/.test(trimmed)) continue
      acc = trimmed
    } else {
      acc += ' ' + trimmed
    }
    if (depth(acc) > 0) continue
    const from = acc.match(/^(import|export)\s+(type\s+)?([\s\S]*?)from\s+['"]([^'"]+)['"]\s*;?$/)
    if (from) {
      out.push({ kind: from[1] as 'import' | 'export', typeOnly: Boolean(from[2]), clause: from[3].trim(), spec: from[4] })
      acc = null
      continue
    }
    const sideEffect = acc.match(/^import\s+['"]([^'"]+)['"]\s*;?$/)
    if (sideEffect) {
      out.push({ kind: 'import', typeOnly: false, clause: '', spec: sideEffect[1] })
      acc = null
      continue
    }
    // local re-export such as `export type { Foo }` with no module specifier
    if (/^(import|export)\s+(type\s+)?\{[^}]*\}\s*;?$/.test(acc)) acc = null
  }
  return out
}

function clauseNames(clause: string): string[] {
  const names: string[] = []
  const namedMatch = clause.match(/\{([\s\S]*)\}/)
  const outside = clause.replace(/\{[\s\S]*\}/, ' ').replace(/,/g, ' ').trim()
  if (outside) {
    const tokens = outside.split(/\s+/)
    // `* as NS` needs no specific export; `Default` does.
    if (tokens[0] === '*') names.push('*')
    else if (tokens[0]) names.push(tokens[0])
  }
  if (namedMatch) {
    for (const piece of namedMatch[1].split(',')) {
      const name = piece.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]?.trim()
      if (name) names.push(name)
    }
  }
  return names
}

type Info = { path: string; value: Set<string>; typeOnly: Set<string>; importers: Set<string> }
const mods = new Map<string, Info>()
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  for (const stmt of parseStatements(text)) {
    const { spec } = stmt
    const isAliased = spec.startsWith('src/')
    if ((!spec.startsWith('.') && !isAliased) || spec.endsWith('.md')) continue
    const baseDir = isAliased ? root : dirname(file)
    if (resolveTarget(baseDir, spec)) continue
    const base = resolve(baseDir, spec)
    let expected = base
    if (spec.endsWith('.jsx')) expected = base.replace(/\.jsx$/, '.tsx')
    else if (spec.endsWith('.js')) expected = base.replace(/\.js$/, '.ts')
    if (!/\.(ts|tsx)$/.test(expected)) expected += '.ts'
    const rel = relative(root, expected).replace(/\\/g, '/')
    const info = mods.get(rel) ?? { path: rel, value: new Set(), typeOnly: new Set(), importers: new Set() }
    info.importers.add(relative(root, file).replace(/\\/g, '/'))
    const target = stmt.typeOnly ? info.typeOnly : info.value
    for (const name of clauseNames(stmt.clause)) target.add(name)
    mods.set(rel, info)
  }
}

const sorted = [...mods.values()].sort((a, b) => a.path.localeCompare(b.path))
console.log(`missing modules: ${sorted.length}`)
for (const info of sorted) {
  console.log(`\n${info.path}`)
  if (info.value.size) console.log(`  VALUE: ${[...info.value].join(', ')}`)
  if (info.typeOnly.size) console.log(`  TYPE:  ${[...info.typeOnly].join(', ')}`)
  console.log(`  from:  ${[...info.importers].join(', ')}`)
}
