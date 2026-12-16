#!/usr/bin/env node
/**
 * Build the MDX docs into static HTML.
 *
 * This is a lightweight renderer: MDX import/export statements are removed,
 * top-level JSX lines are dropped, and the remaining Markdown is rendered with
 * `marked` and wrapped in a styled HTML page (docs/assets/docs.css).
 *
 * Usage: node scripts/build-docs.mjs   (or: bun scripts/build-docs.mjs)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { marked } from 'marked'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const docsDir = join(root, 'docs')
const outDir = join(docsDir, 'dist')

/** Remove MDX-only syntax so the rest is plain Markdown. */
function mdxToMarkdown(source) {
  return source
    // import/export statements (possibly multi-line)
    .replace(/^(import|export)\b[\s\S]*?(?:\n(?!\S)|$)/gm, '')
    // self-closing JSX components like <Callout type="tip">text</Callout>
    .replace(/<([A-Z]\w*)([^>]*?)\/>/g, '')
    // opening/closing JSX component tags, keeping their children as text
    .replace(/<([A-Z]\w*)([^>]*?)>/g, (_m, name, attrs) => {
      const type = /type="([^"]+)"/.exec(attrs)?.[1]
      return type ? `\n<div class="callout callout-${type}">\n` : '\n'
    })
    .replace(/<\/[A-Z]\w*>/g, '\n</div>\n')
}

function page(title, html) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Fang docs</title>
<link rel="stylesheet" href="assets/docs.css">
</head>
<body>
<nav><a href="index.html">Fang docs</a></nav>
<article>
${html}
</article>
</body>
</html>
`
}

mkdirSync(join(outDir, 'assets'), { recursive: true })
copyFileSync(join(docsDir, 'assets', 'docs.css'), join(outDir, 'assets', 'docs.css'))

const files = readdirSync(docsDir).filter(f => f.endsWith('.mdx'))
for (const file of files) {
  const source = readFileSync(join(docsDir, file), 'utf8')
  const markdown = mdxToMarkdown(source)
  const html = marked.parse(markdown)
  const outName = basename(file, '.mdx') + '.html'
  writeFileSync(join(outDir, outName), page(basename(file, '.mdx'), html), 'utf8')
  console.log(`rendered docs/${file} -> docs/dist/${outName}`)
}
console.log(`done (${files.length} pages)`)
