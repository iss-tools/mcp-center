import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  escapeAppleScript,
  escapeJxa,
  getRunner,
  readFileAsBase64,
  withInputFile,
  type MacOsContext
} from '../runner.js'
import type {
  MacOsClipboardReadImageResult,
  MacOsClipboardReadResult,
  MacOsClipboardWriteImageResult,
  MacOsClipboardWriteResult,
  MacOsNotifyResult,
  MacOsSayResult,
  MacOsSayVoice,
  MacOsSayVoicesResult,
  MacOsShortcutsListResult,
  MacOsShortcutsRunResult,
  MacOsSoundInfo,
  MacOsSoundsListResult
} from '../types.js'
import { macosOcrImage } from './vision.js'

export async function macosClipboardRead(
  _input: Record<string, never>,
  ctx: MacOsContext = {}
): Promise<MacOsClipboardReadResult> {
  const text = await getRunner(ctx).exec('/usr/bin/pbpaste', [], {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'pbpaste'
  })
  return { text, length: text.length }
}

export async function macosClipboardWrite(
  input: { text: string },
  ctx: MacOsContext = {}
): Promise<MacOsClipboardWriteResult> {
  await getRunner(ctx).exec('/usr/bin/pbcopy', [], {
    stdin: input.text,
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'pbcopy'
  })
  return { written: true, length: input.text.length }
}

export async function macosClipboardReadImage(
  input: {
    ocr?: boolean
    languages?: string[]
    maxDimension?: number
    returnBase64?: boolean
    returnImage?: boolean
  } = {},
  ctx: MacOsContext = {}
): Promise<MacOsClipboardReadImageResult> {
  const tempPath = path.join(os.tmpdir(), `mcp-clipboard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`)
  const script = `
ObjC.import("AppKit");
ObjC.import("Foundation");

var pb = $.NSPasteboard.generalPasteboard;
var img = $.NSImage.alloc.initWithPasteboard(pb);
if (!img || img.isNil()) {
  JSON.stringify({ hasImage: false });
} else {
  var tiff = img.TIFFRepresentation;
  var rep = tiff && !tiff.isNil() ? $.NSBitmapImageRep.imageRepWithData(tiff) : null;
  if (!rep || rep.isNil()) {
    JSON.stringify({ hasImage: false });
  } else {
    var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
    var outPath = "${escapeJxa(tempPath)}";
    var ok = png.writeToFileAtomically(outPath, true);
    if (!ok) throw new Error("写入剪贴板图片临时文件失败");
    JSON.stringify({
      hasImage: true,
      width: Number(rep.pixelsWide),
      height: Number(rep.pixelsHigh)
    });
  }
}`
  try {
    const raw = await getRunner(ctx).runJxa(script, {
      timeoutMs: ctx.timeoutMs ?? 15_000,
      label: 'NSPasteboard image'
    })
    const meta = JSON.parse(raw.trim() || '{"hasImage":false}') as {
      hasImage: boolean
      width?: number
      height?: number
    }
    if (!meta.hasImage || !fs.existsSync(tempPath)) {
      return { hasImage: false, message: '剪贴板中当前没有图片内容' }
    }

    const resizeLimit = input.maxDimension ?? (input.returnBase64 || input.returnImage ? 1920 : undefined)
    if (resizeLimit && resizeLimit > 0) {
      await getRunner(ctx)
        .exec('/usr/bin/sips', ['-Z', String(Math.round(resizeLimit)), tempPath], {
          timeoutMs: 10_000,
          label: 'sips resize clipboard'
        })
        .catch(() => undefined)
    }

    const ocrResult =
      input.ocr !== false ? await macosOcrImage({ file: tempPath, languages: input.languages }, ctx) : undefined
    const needImgBytes = Boolean(input.returnBase64 || input.returnImage)
    const encoded = needImgBytes ? readFileAsBase64(tempPath, 'image/png') : undefined

    return {
      hasImage: true,
      width: meta.width,
      height: meta.height,
      ...(ocrResult ? { ocr: ocrResult } : {}),
      ...(input.returnBase64 && encoded ? encoded : {}),
      ...(input.returnImage && encoded ? { __mcpImage: { data: encoded.base64, mimeType: 'image/png' } } : {})
    }
  } finally {
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore
    }
  }
}

export async function macosClipboardWriteImage(
  input: { file?: string; base64?: string; mimeType?: string },
  ctx: MacOsContext = {}
): Promise<MacOsClipboardWriteImageResult> {
  return withInputFile(
    input,
    ctx,
    async (resolved, meta) => {
      const script = `
ObjC.import("AppKit");
ObjC.import("Foundation");

var imgPath = "${escapeJxa(resolved)}";
var img = $.NSImage.alloc.initWithContentsOfFile(imgPath);
if (!img || img.isNil()) {
  throw new Error("无法加载图片文件：" + imgPath);
}
var tiff = img.TIFFRepresentation;
var rep = tiff && !tiff.isNil() ? $.NSBitmapImageRep.imageRepWithData(tiff) : null;
var w = rep && !rep.isNil() ? Number(rep.pixelsWide) : Math.round(Number(img.size.width));
var h = rep && !rep.isNil() ? Number(rep.pixelsHigh) : Math.round(Number(img.size.height));
var pb = $.NSPasteboard.generalPasteboard;
pb.clearContents;
var ok = pb.writeObjects($.NSArray.arrayWithObject(img));
if (!ok) {
  throw new Error("写入图片到系统剪贴板失败");
}
JSON.stringify({ written: true, width: w, height: h });`

      const raw = await getRunner(ctx).runJxa(script, {
        timeoutMs: ctx.timeoutMs ?? 15_000,
        label: 'NSPasteboard write image'
      })
      const parsed = JSON.parse(raw.trim()) as { written: boolean; width: number; height: number }
      return {
        written: parsed.written,
        source: meta.isTemp ? 'base64' : 'file',
        width: parsed.width,
        height: parsed.height
      }
    },
    { defaultExt: 'png' }
  )
}

export async function macosNotify(
  input: { message: string; title?: string; subtitle?: string; sound?: string },
  ctx: MacOsContext = {}
): Promise<MacOsNotifyResult> {
  const parts = [`display notification "${escapeAppleScript(input.message)}"`]
  if (input.title) parts.push(`with title "${escapeAppleScript(input.title)}"`)
  if (input.subtitle) parts.push(`subtitle "${escapeAppleScript(input.subtitle)}"`)
  if (input.sound) parts.push(`sound name "${escapeAppleScript(input.sound)}"`)
  await getRunner(ctx).runAppleScript(parts.join(' '), {
    timeoutMs: ctx.timeoutMs ?? 5_000,
    label: 'Notification'
  })
  return { sent: true, title: input.title ?? null, message: input.message }
}

const SOUND_EXTS = new Set(['.aiff', '.aif', '.wav', '.m4a', '.caf', '.mp3'])

export async function macosSoundsList(
  _input: Record<string, never>,
  _ctx: MacOsContext = {}
): Promise<MacOsSoundsListResult> {
  const dirs: Array<{ dir: string; source: 'system' | 'user' }> = [
    { dir: '/System/Library/Sounds', source: 'system' },
    { dir: path.join(os.homedir(), 'Library', 'Sounds'), source: 'user' }
  ]
  const sounds: MacOsSoundInfo[] = []
  for (const { dir, source } of dirs) {
    if (!fs.existsSync(dir)) continue
    let entries: string[]
    try {
      entries = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const file of entries.sort()) {
      const ext = path.extname(file).toLowerCase()
      if (!SOUND_EXTS.has(ext)) continue
      sounds.push({
        name: path.basename(file, path.extname(file)),
        path: path.join(dir, file),
        source
      })
    }
  }
  return { count: sounds.length, sounds }
}

export async function macosSay(
  input: { text: string; voice?: string; rate?: number },
  ctx: MacOsContext = {}
): Promise<MacOsSayResult> {
  const args: string[] = []
  if (input.voice) args.push('-v', input.voice)
  if (typeof input.rate === 'number') args.push('-r', String(input.rate))
  args.push(input.text)
  await getRunner(ctx).exec('/usr/bin/say', args, {
    timeoutMs: ctx.timeoutMs ?? 60_000,
    label: 'say'
  })
  return { spoken: true, length: input.text.length }
}

export async function macosSayVoices(
  input: { locale?: string } = {},
  ctx: MacOsContext = {}
): Promise<MacOsSayVoicesResult> {
  const out = await getRunner(ctx).exec('/usr/bin/say', ['-v', '?'], {
    timeoutMs: ctx.timeoutMs ?? 10_000,
    label: 'say -v ?'
  })
  const localeFilter = input.locale?.trim().toLowerCase()
  const voices: MacOsSayVoice[] = []
  for (const line of out.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9_-]+)\s+#\s*(.*)$/.exec(trimmed)
    if (!match) continue
    const voice: MacOsSayVoice = {
      name: match[1]!.trim(),
      locale: match[2]!.trim(),
      sample: match[3]!.trim()
    }
    if (localeFilter && !voice.locale.toLowerCase().startsWith(localeFilter)) continue
    voices.push(voice)
  }
  return { count: voices.length, voices }
}

export async function macosShortcutsList(
  input: { folder?: string } = {},
  ctx: MacOsContext = {}
): Promise<MacOsShortcutsListResult> {
  const args = ['list']
  if (input.folder) args.push('--folder-name', input.folder)
  const out = await getRunner(ctx).exec('/usr/bin/shortcuts', args, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'shortcuts list'
  })
  const shortcuts = out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return { count: shortcuts.length, shortcuts }
}

export async function macosShortcutsRun(
  input: { name: string; inputText?: string },
  ctx: MacOsContext = {}
): Promise<MacOsShortcutsRunResult> {
  const args = ['run', input.name, '--output-path', '-']
  if (input.inputText !== undefined) {
    args.push('--input-path', '-')
  }
  const output = await getRunner(ctx).exec('/usr/bin/shortcuts', args, {
    stdin: input.inputText,
    timeoutMs: ctx.timeoutMs ?? 60_000,
    label: `shortcuts run "${input.name}"`
  })
  return { name: input.name, output: output.trim() }
}
