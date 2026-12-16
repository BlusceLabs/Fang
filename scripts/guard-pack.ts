#!/usr/bin/env bun
/**
 * Guard for `bun pm pack` / `npm pack`, wired as the `prepack` lifecycle hook
 * in package.json.
 *
 * This checkout is the CLI source only and the root package is private: a
 * tarball made here has no bundled runtime assets (compiled binary, web
 * bundle, docs) and no signing, so it must not be mistaken for a release
 * artifact. Development runs from source instead; release artifacts are built
 * by the release pipeline from the full monorepo.
 *
 * The release pipeline sets FANG_RELEASE_BUILD=1 when it legitimately packs
 * this package. Anything else gets the error below.
 */

if (process.env.FANG_RELEASE_BUILD !== '1') {
  console.error(
    [
      'Packing Fang from this checkout is not supported.',
      'Fang is distributed through its release pipeline (npm packages,',
      'installers and archives), not from the CLI-only source checkout.',
      '',
      'If you are developing, run from source instead:',
      '  bun run dev',
      '',
      'If the release pipeline is packing this package, it should set',
      'FANG_RELEASE_BUILD=1. If you hit this there, file a bug.',
    ].join('\n'),
  )
  process.exit(1)
}
