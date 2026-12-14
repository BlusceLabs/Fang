// Scan src/ for relative imports whose target file is missing.
// Classifies each as value (runtime-critical) or type-only (erased by Bun).
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'fs'
import { dirname, join, resolve } from 'path'

const root = resolve(import.meta.dir, '..', 'src')
const files: string[] = []
function walk(dir: string) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full)
    else if (/\.(ts|tsx)$/.test(entry)) files.push(full)
  }
}
walk(root)

function resolves(fromFile: string, spec: string): boolean {
  const base = resolve(dirname(fromFile), spec)
  const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), join(base, 'index.ts'), join(base, 'index.tsx'), base.replace(/\.js$/, '.d.ts')]
  return candidates.some(c => existsSync(c) && statSync(c).isFile())
}

// Matches import/export statements, including multi-line ones, and records
// whether the statement is type-only.
const stmtRe = /(?:^|\n)\s*(import|export)\s+(type\s+)?([\s\S]*?)from\s+'(\.[^']+)'/g
const results: { kind: 'value' | 'type'; spec: string; from: string }[] = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(stmtRe)) {
    const isType = Boolean(m[2])
    const spec = m[4]
    if (spec.endsWith('.md')) continue
    if (!resolves(file, spec)) {
      results.push({ kind: isType ? 'type' : 'value', spec, from: file.replace(/\\/g, '/').replace(/.*\/src\//, 'src/') })
    }
  }
}

const values = results.filter(r => r.kind === 'value')
writeFileSync(join(import.meta.dir, '..', 'missing-imports.txt'),
  values.map(r => `VALUE ${r.spec} <- ${r.from}`).join('\n') + `\n\n(type-only missing: ${results.length - values.length})`)
console.log(`value-missing: ${values.length}, type-missing: ${results.length - values.length}`)
