import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  macosAppQuit,
  macosAppsInstalled,
  macosBrowserActivateTab,
  macosBrowserCloseTab,
  macosBrowserOpen,
  macosBrowserTabs,
  macosClipboardRead,
  macosClipboardWrite,
  macosClipboardWriteImage,
  macosDetectBarcodes,
  macosDetectLanguage,
  macosDisplaysList,
  macosDocConvert,
  macosFinderCurrentFolder,
  macosFinderSelection,
  macosImageConvert,
  macosImageInfo,
  macosOcrImage,
  macosOcrLanguages,
  macosOcrPdf,
  macosSayVoices,
  macosScreenshot,
  macosSetVolume,
  macosShortcutsRun,
  macosSoundsList,
  macosSystemStatus,
  macosToolMap,
  macosToolsSchema,
  macosWindowManage,
  resolveLocalPath,
  type MacOsRunner
} from '../src/index.js'

function createMockRunner(overrides: Partial<MacOsRunner> = {}): MacOsRunner {
  return {
    exec: vi.fn(async () => ''),
    runAppleScript: vi.fn(async () => ''),
    runJxa: vi.fn(async () => '{}'),
    ...overrides
  }
}

describe('mcps/macos 工具集', () => {
  const tempFiles: string[] = []

  afterEach(() => {
    for (const file of tempFiles.splice(0)) {
      fs.rmSync(file, { force: true })
    }
    vi.restoreAllMocks()
  })

  function makeTempFile(name: string): string {
    const file = path.join(os.tmpdir(), `mcp-macos-test-${Date.now()}-${name}`)
    fs.writeFileSync(file, 'placeholder')
    tempFiles.push(file)
    return file
  }

  it('导出的 schema 与 toolMap 一一对应（39 个工具）', () => {
    expect(macosToolsSchema.length).toBe(39)
    expect(Object.keys(macosToolMap).length).toBe(39)
  })

  it('Vision OCR / PDF OCR / 条码识别 / 语种检测正确调用 JXA ObjC Bridge', async () => {
    const imgFile = makeTempFile('receipt.png')
    const pdfFile = makeTempFile('scan.pdf')
    const runner = createMockRunner({
      runJxa: vi.fn(async (script) => {
        if (script.includes('VNRecognizeTextRequest') && script.includes('PDFDocument')) {
          return JSON.stringify({
            path: pdfFile,
            totalPages: 2,
            processedRange: { startPage: 1, endPage: 2 },
            pages: [{ page: 1, method: 'ocr', text: 'Invoice #1024' }]
          })
        }
        if (script.includes('VNRecognizeTextRequest')) {
          return JSON.stringify({ path: imgFile, text: 'Hello Vision OCR', lineCount: 1 })
        }
        if (script.includes('VNDetectBarcodesRequest')) {
          return JSON.stringify({
            path: imgFile,
            count: 1,
            barcodes: [{ symbology: 'VNBarcodeSymbologyQR', payload: 'mcp-center', confidence: 1 }]
          })
        }
        if (script.includes('NLLanguageRecognizer')) {
          return JSON.stringify({
            dominantLanguage: 'zh-Hans',
            hypotheses: [{ language: 'zh-Hans', confidence: 0.99 }]
          })
        }
        return '{}'
      })
    })

    const ocr = await macosOcrImage({ file: imgFile }, { runner })
    expect(ocr.text).toBe('Hello Vision OCR')

    const pdf = await macosOcrPdf({ file: pdfFile, startPage: 1, endPage: 2 }, { runner })
    expect(pdf.pages[0]?.text).toBe('Invoice #1024')

    await expect(macosOcrPdf({ file: pdfFile, startPage: 1, endPage: 25 }, { runner })).rejects.toThrow(/20/)

    const qr = await macosDetectBarcodes({ file: imgFile }, { runner })
    expect(qr.barcodes[0]?.payload).toBe('mcp-center')

    const lang = await macosDetectLanguage({ text: '你好世界' }, { runner })
    expect(lang.dominantLanguage).toBe('zh-Hans')
  })

  it('剪贴板、快捷指令、Finder 选区与浏览器标签页正常工作', async () => {
    const runner = createMockRunner({
      exec: vi.fn(async (cmd) => {
        if (cmd === '/usr/bin/pbpaste') return 'copied text'
        if (cmd === '/usr/bin/shortcuts') return 'shortcut done'
        return ''
      }),
      runJxa: vi.fn(async (script) => {
        if (script.includes('Application("Finder")')) return JSON.stringify(['/Users/demo/a.txt'])
        if (script.includes('Application("Google Chrome")')) {
          return JSON.stringify([
            { windowIndex: 1, tabIndex: 1, title: 'Docs', url: 'docs.example.test', active: true }
          ])
        }
        return '[]'
      })
    })

    const clip = await macosClipboardRead({}, { runner })
    expect(clip.text).toBe('copied text')
    await macosClipboardWrite({ text: 'hello' }, { runner })

    const sc = await macosShortcutsRun({ name: 'Summarize', inputText: 'raw' }, { runner })
    expect(sc.output).toBe('shortcut done')

    const sel = await macosFinderSelection({}, { runner })
    expect(sel.paths).toEqual(['/Users/demo/a.txt'])

    const tabs = await macosBrowserTabs({ browser: 'Google Chrome' }, { runner })
    expect(tabs.count).toBe(1)
  })

  it('sips / textutil / 系统状态解析正确', async () => {
    const imgFile = makeTempFile('photo.heic')
    const docFile = makeTempFile('note.docx')
    const runner = createMockRunner({
      exec: vi.fn(async (cmd) => {
        if (cmd === '/usr/bin/sips') return '  pixelWidth: 1920\n  pixelHeight: 1080\n  format: heic\n'
        if (cmd === '/usr/bin/pmset') return "Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged"
        if (cmd === '/usr/bin/sw_vers') return 'ProductName:\tmacOS\nProductVersion:\t15.4'
        return ''
      }),
      runJxa: vi.fn(async () => JSON.stringify({ outputVolume: 45, outputMuted: false, darkMode: true }))
    })

    const info = await macosImageInfo({ file: imgFile }, { runner })
    expect(info.info.pixelWidth).toBe(1920)

    const conv = await macosImageConvert({ file: imgFile, format: 'png', maxDimension: 1200 }, { runner })
    expect(conv.output.endsWith('.png')).toBe(true)

    const doc = await macosDocConvert({ file: docFile, format: 'txt' }, { runner })
    expect(doc.output.endsWith('.txt')).toBe(true)

    const status = await macosSystemStatus({}, { runner })
    expect(status.os.ProductName).toBe('macOS')
    expect(status.darkMode).toBe(true)

    await expect(macosSetVolume({}, { runner })).rejects.toThrow(/volume/)
  })

  it('图片与 PDF 工具支持 Base64 / Data URI 输入并自动清理临时文件', async () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    const dataUri = `data:image/png;base64,${pngBase64}`
    const capturedPaths: string[] = []

    const runner = createMockRunner({
      runJxa: vi.fn(async (script) => {
        const match = /var path = "([^"]+)"/.exec(script)
        if (match?.[1]) {
          capturedPaths.push(match[1])
          expect(fs.existsSync(match[1])).toBe(true)
          expect(match[1].endsWith('.png')).toBe(true)
        }
        return JSON.stringify({ path: match?.[1] ?? '', text: 'OCR from base64', lineCount: 1 })
      }),
      exec: vi.fn(async (cmd, args) => {
        if (cmd === '/usr/bin/sips' && args.includes('--out')) {
          const outIdx = args.indexOf('--out')
          const outPath = args[outIdx + 1]
          if (outPath) fs.writeFileSync(outPath, Buffer.from(pngBase64, 'base64'))
          return ''
        }
        if (cmd === '/usr/bin/sips') {
          return '  pixelWidth: 1\n  pixelHeight: 1\n  format: png\n'
        }
        return ''
      })
    })

    const ocr = await macosOcrImage({ base64: dataUri }, { runner })
    expect(ocr.text).toBe('OCR from base64')
    expect(ocr.source).toBe('base64')
    expect(capturedPaths.length).toBe(1)
    expect(fs.existsSync(capturedPaths[0]!)).toBe(false)

    const info = await macosImageInfo({ base64: pngBase64 }, { runner })
    expect(info.source).toBe('base64')
    expect(info.info.pixelWidth).toBe(1)

    const conv = await macosImageConvert({ base64: pngBase64, format: 'png' }, { runner })
    expect(conv.source).toBe('base64')
    expect(conv.output).toBeNull()
    expect(conv.base64).toBe(pngBase64)
    expect(conv.dataUri).toBe(dataUri)

    await expect(macosOcrImage({}, { runner })).rejects.toThrow(/file.*base64/)
  })

  it('安全护栏：拦截非 http(s) URL 与软链逃逸，支持窗口管理', async () => {
    const runner = createMockRunner({
      runJxa: vi.fn(async () => JSON.stringify({ app: 'Finder', title: 'Home', action: 'tile_left' }))
    })
    await expect(macosBrowserOpen({ url: 'file:///etc/hosts' }, { runner })).rejects.toThrow(/http/)

    const linkPath = path.join(os.tmpdir(), `mcp-macos-symlink-${Date.now()}`)
    fs.symlinkSync('/etc/hosts', linkPath)
    tempFiles.push(linkPath)
    expect(() => resolveLocalPath(linkPath, { mustExist: true })).toThrow(/不在允许目录/)

    const win = await macosWindowManage({ app: 'Finder', action: 'tile_left' }, { runner })
    expect(win.action).toBe('tile_left')
  })

  it('新增发现/对称工具：voices、sounds、ocrLanguages、displays、installedApps、appQuit、tab/finder/screenshot 增强', async () => {
    const imgFile = makeTempFile('clip.png')
    const outShot = path.join(os.tmpdir(), `mcp-macos-shot-${Date.now()}.png`)
    tempFiles.push(outShot)
    const execCalls: Array<{ cmd: string; args: string[] }> = []

    const runner = createMockRunner({
      exec: vi.fn(async (cmd, args) => {
        execCalls.push({ cmd, args })
        if (cmd === '/usr/bin/say') {
          return [
            'Tingting            zh_CN    # 你好，我叫婷婷。',
            'Samantha            en_US    # Hello, my name is Samantha.',
            'Kyoko               ja_JP    # こんにちは、私の名前はKyokoです。'
          ].join('\n')
        }
        if (cmd === '/usr/bin/mdfind') {
          return '/Applications/Safari.app\n/Applications/Visual Studio Code.app\n'
        }
        if (cmd === '/usr/sbin/screencapture') {
          fs.writeFileSync(outShot, 'png-bytes')
          return ''
        }
        return ''
      }),
      runJxa: vi.fn(async (script) => {
        if (script.includes('supportedRecognitionLanguagesAndReturnError')) {
          return JSON.stringify({ level: 'accurate', count: 2, languages: ['zh-Hans', 'en-US'] })
        }
        if (script.includes('NSPasteboard')) {
          return JSON.stringify({ written: true, width: 100, height: 80 })
        }
        if (script.includes('FinderWindows') || script.includes('finderWindows')) {
          return JSON.stringify({ hasWindow: true, path: '/Users/demo/Documents' })
        }
        if (script.includes('activeTabIndex')) {
          return JSON.stringify({
            activated: true,
            browser: 'Google Chrome',
            windowIndex: 1,
            tabIndex: 2,
            title: 'GitHub',
            url: 'https://github.com'
          })
        }
        if (script.includes('.close()')) {
          return JSON.stringify({
            closed: true,
            browser: 'Google Chrome',
            windowIndex: 1,
            tabIndex: 2,
            title: 'GitHub',
            url: 'https://github.com'
          })
        }
        if (script.includes('NSScreen.screens')) {
          return JSON.stringify([
            {
              index: 1,
              name: 'Built-in Retina Display',
              isMain: true,
              scale: 2,
              frame: { x: 0, y: 0, width: 1512, height: 982 },
              visibleFrame: { x: 0, y: 38, width: 1512, height: 874 }
            }
          ])
        }
        if (script.includes('CGWindowListCopyWindowInfo')) {
          return JSON.stringify({ windowId: 4242 })
        }
        if (script.includes('.quit()')) {
          return JSON.stringify({ quit: true, app: 'TextEdit', wasRunning: true })
        }
        return '{}'
      })
    })

    const voicesAll = await macosSayVoices({}, { runner })
    expect(voicesAll.count).toBe(3)
    expect(voicesAll.voices[0]?.name).toBe('Tingting')

    const voicesZh = await macosSayVoices({ locale: 'zh' }, { runner })
    expect(voicesZh.count).toBe(1)
    expect(voicesZh.voices[0]?.locale).toBe('zh_CN')

    const sounds = await macosSoundsList()
    expect(Array.isArray(sounds.sounds)).toBe(true)
    expect(sounds.count).toBe(sounds.sounds.length)

    const langs = await macosOcrLanguages({ level: 'accurate' }, { runner })
    expect(langs.languages).toContain('zh-Hans')

    const clipImg = await macosClipboardWriteImage({ file: imgFile }, { runner })
    expect(clipImg.written).toBe(true)
    expect(clipImg.source).toBe('file')

    const folder = await macosFinderCurrentFolder({}, { runner })
    expect(folder.hasWindow).toBe(true)
    expect(folder.path).toBe('/Users/demo/Documents')

    const act = await macosBrowserActivateTab({ browser: 'Google Chrome', windowIndex: 1, tabIndex: 2 }, { runner })
    expect(act.activated).toBe(true)

    const closed = await macosBrowserCloseTab({ browser: 'Google Chrome', windowIndex: 1, tabIndex: 2 }, { runner })
    expect(closed.closed).toBe(true)

    const displays = await macosDisplaysList({}, { runner })
    expect(displays.count).toBe(1)
    expect(displays.displays[0]?.isMain).toBe(true)

    const installed = await macosAppsInstalled({ query: 'code' }, { runner })
    expect(installed.count).toBe(1)
    expect(installed.apps[0]?.name).toBe('Visual Studio Code')

    const quitRes = await macosAppQuit({ app: 'TextEdit' }, { runner })
    expect(quitRes.quit).toBe(true)

    await macosScreenshot({ dest: outShot, region: { x: 10, y: 20, width: 300, height: 200 } }, { runner })
    expect(
      execCalls.some(
        (c) => c.cmd === '/usr/sbin/screencapture' && c.args.includes('-R') && c.args.includes('10,20,300,200')
      )
    ).toBe(true)

    await macosScreenshot({ dest: outShot, windowApp: 'Safari' }, { runner })
    expect(
      execCalls.some((c) => c.cmd === '/usr/sbin/screencapture' && c.args.includes('-l') && c.args.includes('4242'))
    ).toBe(true)
  })
})
