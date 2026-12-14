// Extract embedded sourcemap sourcesContent from compiled-looking src files.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'fs'
import { join, resolve, relative, dirname } from 'path'

const root = resolve(import.meta.dir, '..')
const outRoot = join(root, '.orig-src')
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

let written = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const m = text.match(/\/\/# sourceMappingURL=data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)\s*$/)
  if (!m) continue
  try {
    const map = JSON.parse(Buffer.from(m[1]!, 'base64').toString('utf8'))
    const sources: string[] = map.sources ?? []
    const contents: (string | null)[] = map.sourcesContent ?? []
    sources.forEach((s, i) => {
      const content = contents[i]
      if (content == null) return
      const out = join(outRoot, relative(srcRoot, dirname(file)), s)
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, content)
      written++
    })
  } catch {
    // ignore malformed maps
  }
}
console.log(`extracted ${written} original sources to .orig-src`)
