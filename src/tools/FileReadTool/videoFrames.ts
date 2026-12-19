/**
 * Video input for Read: sample JPEG frames with FFmpeg.
 *
 * A video is turned into a bounded set of still frames (uniformly sampled,
 * capped in count, size and dimensions) that the multimodal message path can
 * carry as image blocks. Audio is not extracted: Fang's content blocks have no
 * audio part.
 *
 * FFmpeg is an optional external tool. Without it, reading a video fails with
 * a message naming the install command instead of pretending to decode it.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** Video extensions Read accepts (lowercase, no dot). */
export const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mkv',
  'avi',
  'mpg',
  'mpeg',
  'ogv',
])

/** At most this many frames per video. */
export const MAX_VIDEO_FRAMES = 24
/** Total JPEG bytes across all frames. */
export const MAX_TOTAL_FRAME_BYTES = 12 * 1024 * 1024
/** Frames are scaled to fit this square. */
export const MAX_FRAME_DIMENSION = 768
const FFMPEG_TIMEOUT_MS = 60_000

export type SampledVideo = {
  /** JPEG bytes, in playback order. */
  frames: Buffer[]
  durationSeconds: number | null
  /** One line describing what was sampled, for the model and the transcript. */
  note: string
}

/** True for a video extension (with or without the leading dot, any case). */
export function isVideoExtension(extension: string): boolean {
  return VIDEO_EXTENSIONS.has(extension.replace(/^\./, '').toLowerCase())
}

function findTool(name: string): string | null {
  return Bun.which(name)
}

type ProcessResult = { code: number; stdout: Buffer; stderr: Buffer }

/**
 * Run a media tool with stdin closed and a hard timeout: a wedged decoder must
 * never hang the tool call. The child is killed on timeout and its streams are
 * still drained.
 */
async function runBounded(argv: string[], timeoutMs: number): Promise<ProcessResult> {
  const child = Bun.spawn(argv, {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      child.kill('SIGKILL')
    } catch {
      // Already exited.
    }
  }, timeoutMs)
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).arrayBuffer(),
      child.exited,
    ])
    if (timedOut) {
      throw new Error(`media tool timed out after ${timeoutMs / 1000}s: ${argv[0]}`)
    }
    return {
      code,
      stdout: Buffer.from(stdout),
      stderr: Buffer.from(stderr),
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Duration in seconds via ffprobe, or null when unknown. */
async function probeDuration(
  ffprobe: string,
  videoPath: string,
): Promise<number | null> {
  try {
    const { code, stdout } = await runBounded(
      [
        ffprobe,
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'json',
        videoPath,
      ],
      15_000,
    )
    if (code !== 0) return null
    const parsed = JSON.parse(stdout.toString('utf8')) as {
      format?: { duration?: string }
    }
    const duration = Number(parsed.format?.duration)
    return Number.isFinite(duration) && duration > 0 ? duration : null
  } catch {
    return null
  }
}

/**
 * Extract sampled frames from `videoPath`.
 *
 * Throws when FFmpeg is missing, times out, or produces no decodable frame;
 * the message names the cause and the fix.
 */
export async function sampleVideoFrames(
  videoPath: string,
  options: {
    maxFrames?: number
    maxTotalBytes?: number
    maxDimension?: number
    timeoutMs?: number
  } = {},
): Promise<SampledVideo> {
  const maxFrames = options.maxFrames ?? MAX_VIDEO_FRAMES
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_FRAME_BYTES
  const maxDimension = options.maxDimension ?? MAX_FRAME_DIMENSION
  const timeoutMs = options.timeoutMs ?? FFMPEG_TIMEOUT_MS

  const ffmpeg = findTool('ffmpeg')
  if (!ffmpeg) {
    throw new Error(
      'Reading video needs FFmpeg: install it (winget install Gyan.FFmpeg, brew install ffmpeg, ' +
        'or apt-get install ffmpeg) or use a video tool instead.',
    )
  }
  const ffprobe = findTool('ffprobe')
  const duration = ffprobe ? await probeDuration(ffprobe, videoPath) : null

  // Uniform samples at <= 1 fps; a very short clip gets a single frame below.
  const fps = duration === null ? 1 : Math.min(1, maxFrames / duration)
  const scale = `scale='min(${maxDimension},iw)':'min(${maxDimension},ih)':force_original_aspect_ratio=decrease`

  const workDir = mkdtempSync(join(tmpdir(), 'fang-video-'))
  try {
    const framePattern = join(workDir, 'frame_%03d.jpg')
    const attempts = [
      // Uniform sampling when the duration is known.
      ...(duration !== null && fps > 0
        ? [
            [
              '-vf',
              `fps=${fps.toFixed(6)},${scale}`,
              '-frames:v',
              String(maxFrames),
            ],
          ]
        : []),
      // Unknown duration, or a sub-second clip that fps sampling yields nothing for.
      ['-vf', scale, '-frames:v', String(maxFrames)],
      ['-vf', scale, '-frames:v', '1'],
    ]

    let frames: Buffer[] = []
    for (const extra of attempts) {
      const { code, stderr } = await runBounded(
        [
          ffmpeg,
          '-v',
          'error',
          '-y',
          '-i',
          videoPath,
          ...extra,
          '-f',
          'image2',
          framePattern,
        ],
        timeoutMs,
      )
      if (code !== 0) {
        const detail = stderr.toString('utf8').trim().slice(0, 300)
        throw new Error(`FFmpeg could not decode ${videoPath}: ${detail || `exit ${code}`}`)
      }
      frames = readFrames(workDir, maxTotalBytes)
      if (frames.length > 0) break
    }

    if (frames.length === 0) {
      throw new Error('Could not extract any decodable video frames with FFmpeg.')
    }

    const durationLabel =
      duration !== null ? `across ${duration.toFixed(1)}s` : '(duration unknown)'
    return {
      frames,
      durationSeconds: duration,
      note: `Video sampled: ${frames.length} frame${frames.length === 1 ? '' : 's'} ${durationLabel}; video only, no audio.`,
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function readFrames(dir: string, maxTotalBytes: number): Buffer[] {
  const frames: Buffer[] = []
  let total = 0
  for (const name of readdirSync(dir)
    .filter(entry => /^frame_\d+\.jpg$/.test(entry))
    .sort()) {
    const raw = readFileSync(join(dir, name))
    if (frames.length > 0 && total + raw.length > maxTotalBytes) break
    total += raw.length
    frames.push(raw)
  }
  return frames
}
