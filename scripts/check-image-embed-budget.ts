#!/usr/bin/env bun
/**
 * Self-checks for the image embed budget (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Settings are cached per process, so each configured case runs in its own
 * child process with its own sandboxed config directory.
 *
 * Run: bun scripts/check-image-embed-budget.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const caseName = process.argv[2]

async function runCase(name: string): Promise<void> {
  const sandbox = mkdtempSync(join(tmpdir(), 'fang-embed-budget-'))
  process.env.FANG_CONFIG_DIR = sandbox
  process.env.NODE_ENV = 'test'
  Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

  const image = join(sandbox, 'picture.png')
  writeFileSync(image, PNG)
  const broken = join(sandbox, 'broken.png')
  writeFileSync(broken, Buffer.from('not a png at all'))
  const settings =
    name === 'capped' ? { visionMaxCallsPerImage: 2 } : name === 'zero' ? { visionMaxCallsPerImage: 0 } : {}
  writeFileSync(join(sandbox, 'settings.json'), JSON.stringify(settings))

  let passed = 0
  let failed = 0
  function check(assertion: string, ok: boolean, detail = ''): void {
    if (ok) {
      passed++
      console.log(`PASS ${name}: ${assertion}${detail ? ` - ${detail}` : ''}`)
    } else {
      failed++
      console.log(`FAIL ${name}: ${assertion}${detail ? ` - ${detail}` : ''}`)
    }
  }
  async function errorOf(read: Promise<unknown>): Promise<string> {
    try {
      await read
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  try {
    const { readImageWithTokenBudget } = await import(
      '../src/tools/FileReadTool/FileReadTool.js'
    )
    const { resetEmbedBudget } = await import(
      '../src/tools/FileReadTool/imageEmbedBudget.js'
    )
    resetEmbedBudget()

    if (name === 'capped') {
      const first = await errorOf(readImageWithTokenBudget(image))
      const second = await errorOf(readImageWithTokenBudget(image))
      const third = await errorOf(readImageWithTokenBudget(image))
      check('reads under the cap succeed', first === '' && second === '', `${first}${second}`)
      check(
        'the read past the cap is refused',
        third.includes('already been loaded into context 2 time(s)'),
        third.slice(0, 120),
      )
      check('the refusal explains the cost', third.includes('re-sends the full image'))

      const alias = await errorOf(
        readImageWithTokenBudget(join(sandbox, 'sub', '..', 'picture.png')),
      )
      check(
        'another spelling of the same image is the same image',
        alias.includes('already been loaded'),
        alias.slice(0, 100),
      )

      resetEmbedBudget()
      const bad1 = await errorOf(readImageWithTokenBudget(broken))
      const bad2 = await errorOf(readImageWithTokenBudget(broken))
      check('a broken image fails both times', bad1 !== '' && bad2 !== '')
      check(
        'failures do not consume the budget',
        (await errorOf(readImageWithTokenBudget(image))) === '',
      )
    } else {
      let unlimited = true
      for (let round = 0; round < 6; round++) {
        if ((await errorOf(readImageWithTokenBudget(image))) !== '') unlimited = false
      }
      check(
        name === 'zero' ? '0 means unlimited' : 'the main agent is unlimited when unset',
        unlimited,
      )
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
  if (failed > 0) process.exit(1)
}

if (caseName) {
  await runCase(caseName)
} else {
  // Settings are cached once read, so each configured case gets its own process.
  let failures = 0
  for (const name of ['capped', 'unset', 'zero']) {
    const child = Bun.spawnSync([process.execPath, import.meta.path, name], {
      stdout: 'inherit',
      stderr: 'inherit',
      stdin: 'ignore',
    })
    if (child.exitCode !== 0) failures++
  }
  console.log(failures === 0 ? '\nall cases passed' : `\n${failures} case(s) failed`)
  if (failures > 0) process.exit(1)
}
