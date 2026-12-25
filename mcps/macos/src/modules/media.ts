import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  extToMimeType,
  getRunner,
  readFileAsBase64,
  resolveLocalPath,
  runMacOsLane,
  withInputFile,
  type MacOsContext
} from '../runner.js'
import type {
  MacOsDocConvertResult,
  MacOsImageConvertResult,
  MacOsImageInfoResult,
  MacOsQuicklookThumbnailResult
} from '../types.js'

export async function macosImageInfo(
  input: { file?: string; base64?: string; mimeType?: string },
  ctx: MacOsContext = {}
): Promise<MacOsImageInfoResult> {
  return withInputFile(
    input,
    ctx,
    async (resolved, meta) => {
      const out = await getRunner(ctx).exec('/usr/bin/sips', ['-g', 'all', resolved], {
        timeoutMs: ctx.timeoutMs ?? 10_000,
        label: 'sips info'
      })
      const info: Record<string, string | number> = {}
      for (const line of out.split('\n')) {
        const idx = line.indexOf(':')
        if (idx <= 0) continue
        const k = line.slice(0, idx).trim()
        const v = line.slice(idx + 1).trim()
        if (!k || k.startsWith('/')) continue
        const num = Number(v)
        info[k] = v !== '' && Number.isFinite(num) ? num : v
      }
      return meta.isTemp ? { source: 'base64', info } : { path: resolved, info }
    },
    { defaultExt: 'png' }
  )
}

export async function macosImageConvert(
  input: {
    file?: string
    base64?: string
    mimeType?: string
    format: 'png' | 'jpeg' | 'heic' | 'tiff' | 'gif' | 'bmp'
    dest?: string
    maxDimension?: number
    width?: number
    height?: number
    quality?: number
    returnBase64?: boolean
    returnImage?: boolean
  },
  ctx: MacOsContext = {}
): Promise<MacOsImageConvertResult> {
  return runMacOsLane('media', () =>
    withInputFile(
      input,
      ctx,
      async (resolved, meta) => {
        const ext = input.format === 'jpeg' ? 'jpg' : input.format
        const tempOutput = meta.isTemp && !input.dest
        const dest = input.dest
          ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
          : tempOutput
            ? path.join(os.tmpdir(), `mcp-macos-out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`)
            : resolved.replace(/\.[^.]+$/, `.${ext}`)
        fs.mkdirSync(path.dirname(dest), { recursive: true })

        const args: string[] = ['-s', 'format', input.format]
        if (typeof input.quality === 'number' && (input.format === 'jpeg' || input.format === 'heic')) {
          args.push('-s', 'formatOptions', String(Math.min(100, Math.max(1, Math.round(input.quality)))))
        }
        if (typeof input.maxDimension === 'number') {
          args.push('-Z', String(Math.round(input.maxDimension)))
        } else if (typeof input.width === 'number' && typeof input.height === 'number') {
          args.push('-z', String(Math.round(input.height)), String(Math.round(input.width)))
        } else if (typeof input.width === 'number') {
          args.push('--resampleWidth', String(Math.round(input.width)))
        } else if (typeof input.height === 'number') {
          args.push('--resampleHeight', String(Math.round(input.height)))
        }
        args.push(resolved, '--out', dest)

        try {
          await getRunner(ctx).exec('/usr/bin/sips', args, {
            timeoutMs: ctx.timeoutMs ?? 20_000,
            label: 'sips convert'
          })
          const shouldReturnBase64 = Boolean(input.returnBase64 ?? (tempOutput && !input.returnImage))
          const shouldReadBytes = (shouldReturnBase64 || Boolean(input.returnImage)) && fs.existsSync(dest)
          const imgData = shouldReadBytes ? readFileAsBase64(dest, extToMimeType(ext)) : undefined

          return {
            source: meta.isTemp ? 'base64' : resolved,
            output: tempOutput ? null : dest,
            format: input.format,
            ...(shouldReturnBase64 && imgData ? imgData : {}),
            ...(input.returnImage && imgData
              ? { __mcpImage: { data: imgData.base64, mimeType: imgData.mimeType } }
              : {})
          }
        } finally {
          if (tempOutput) {
            try {
              fs.rmSync(dest, { force: true })
            } catch {
              // ignore cleanup errors
            }
          }
        }
      },
      { defaultExt: 'png' }
    )
  )
}

export async function macosDocConvert(
  input: {
    file: string
    format: 'txt' | 'html' | 'rtf' | 'rtfd' | 'doc' | 'docx' | 'wordml' | 'odt' | 'webarchive'
    dest?: string
  },
  ctx: MacOsContext = {}
): Promise<MacOsDocConvertResult> {
  const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
  const dest = input.dest
    ? resolveLocalPath(input.dest, { workspace: ctx.workspace, mustExist: false })
    : resolved.replace(/\.[^.]+$/, `.${input.format}`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })

  await getRunner(ctx).exec('/usr/bin/textutil', ['-convert', input.format, '-output', dest, resolved], {
    timeoutMs: ctx.timeoutMs ?? 20_000,
    label: 'textutil'
  })
  return { source: resolved, output: dest, format: input.format }
}

export async function macosQuicklookThumbnail(
  input: { file: string; outputDir?: string; size?: number; returnImage?: boolean },
  ctx: MacOsContext = {}
): Promise<MacOsQuicklookThumbnailResult> {
  return runMacOsLane('media', async () => {
    const resolved = resolveLocalPath(input.file, { workspace: ctx.workspace, mustExist: true })
    const outDir = input.outputDir
      ? resolveLocalPath(input.outputDir, { workspace: ctx.workspace, mustExist: false })
      : path.dirname(resolved)
    fs.mkdirSync(outDir, { recursive: true })
    const size = input.size ?? 512

    await getRunner(ctx).exec('/usr/bin/qlmanage', ['-t', '-s', String(size), '-o', outDir, resolved], {
      timeoutMs: ctx.timeoutMs ?? 20_000,
      label: 'qlmanage'
    })
    const expected = path.join(outDir, `${path.basename(resolved)}.png`)
    const exists = fs.existsSync(expected)
    const imgData = exists && input.returnImage ? readFileAsBase64(expected, 'image/png') : undefined
    return {
      source: resolved,
      thumbnail: expected,
      exists,
      ...(imgData ? { __mcpImage: { data: imgData.base64, mimeType: imgData.mimeType } } : {})
    }
  })
}
