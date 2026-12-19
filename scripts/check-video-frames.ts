#!/usr/bin/env bun
/**
 * Self-checks for video frame sampling (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Needs FFmpeg on PATH for the extraction cases; without it, only the
 * missing-tool error and the pure helpers are checked (and the run says so).
 *
 * Run: bun scripts/check-video-frames.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  isVideoExtension,
  MAX_VIDEO_FRAMES,
  sampleVideoFrames,
} from '../src/tools/FileReadTool/videoFrames.js'
import { FileReadTool } from '../src/tools/FileReadTool/FileReadTool.js'
import { getDefaultAppState } from '../src/state/AppStateStore.js'
import type { ToolUseContext } from '../src/Tool.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

async function errorMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
for (const extension of ['mp4', '.MP4', 'mov', 'webm', 'mkv', 'avi']) {
  check(`"${extension}" is video`, isVideoExtension(extension))
}
for (const extension of ['png', 'txt', 'pdf', 'mp3', '']) {
  check(`"${extension}" is not video`, !isVideoExtension(extension))
}

// ---------------------------------------------------------------------------
// With or without FFmpeg
// ---------------------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), 'fang-video-check-'))
try {
  const hasFfmpeg = Bun.which('ffmpeg') !== null
  const missing = join(sandbox, 'missing.mp4')

  if (!hasFfmpeg) {
    const message = await errorMessage(sampleVideoFrames(missing))
    check(
      'without FFmpeg the error names the tool and the fix',
      message.includes('FFmpeg') && message.includes('install'),
      message,
    )
    console.log('skip: frame extraction (FFmpeg not on PATH)')
  } else {
    const generator = Bun.spawn(
      [
        'ffmpeg', '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10',
        '-pix_fmt', 'yuv420p', join(sandbox, 'clip.mp4'),
      ],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
    )
    const generatorError = await new Response(generator.stderr).text()
    check('the fixture video was generated', (await generator.exited) === 0, generatorError.slice(0, 200))

    const clip = join(sandbox, 'clip.mp4')
    const sampled = await sampleVideoFrames(clip)
    check(
      'frames are sampled',
      sampled.frames.length > 0 && sampled.frames.length <= MAX_VIDEO_FRAMES,
      String(sampled.frames.length),
    )
    check(
      'every frame is a JPEG',
      sampled.frames.every(
        frame => frame[0] === 0xff && frame[1] === 0xd8 && frame[2] === 0xff,
      ),
    )
    check(
      'the duration is probed',
      sampled.durationSeconds !== null && Math.abs(sampled.durationSeconds - 2) < 0.5,
      String(sampled.durationSeconds),
    )
    check(
      'the note says what was sampled',
      sampled.note.includes(`${sampled.frames.length} frame`) && sampled.note.includes('no audio'),
      sampled.note,
    )

    const limited = await sampleVideoFrames(clip, { maxFrames: 3 })
    check('maxFrames bounds the sample', limited.frames.length <= 3, String(limited.frames.length))

    const tiny = await sampleVideoFrames(clip, { maxTotalBytes: 1 })
    check('a byte budget keeps at least one frame', tiny.frames.length === 1)

    const corrupt = join(sandbox, 'corrupt.mp4')
    writeFileSync(corrupt, 'not a video at all')
    const corruptError = await errorMessage(sampleVideoFrames(corrupt))
    check(
      'an undecodable file errors clearly',
      corruptError.includes('FFmpeg could not decode') || corruptError.includes('no decodable'),
      corruptError.slice(0, 200),
    )

    // The Read tool contract: a video is accepted and yields image blocks.
    const appState = getDefaultAppState()
    const context = {
      readFileState: new Map(),
      getAppState: () => appState,
      setAppState: () => {},
      abortController: new AbortController(),
    } as unknown as ToolUseContext
    const read = await FileReadTool.call({ file_path: clip, offset: 1, limit: 5 }, context)
    check(
      'Read accepts a video',
      read.data.type === 'video' && read.data.file.frameCount > 0,
      read.data.type,
    )
    const blocks = (read.newMessages ?? []).flatMap(message =>
      Array.isArray(message.message.content) ? message.message.content : [],
    ) as Array<{ type: string }>
    check(
      'frames ride as image blocks beside the note',
      blocks.some(block => block.type === 'image') &&
        blocks.some(block => block.type === 'text'),
      blocks.map(block => block.type).join(','),
    )
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
