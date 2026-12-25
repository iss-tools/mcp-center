import { escapeJxa, getRunner, runMacOsLane, withInputFile, type MacOsContext } from '../runner.js'
import type {
  MacOsDetectBarcodesResult,
  MacOsDetectLanguageResult,
  MacOsOcrImageResult,
  MacOsOcrLanguagesResult,
  MacOsOcrPdfResult
} from '../types.js'

export interface OcrImageInput {
  file?: string
  base64?: string
  mimeType?: string
  languages?: string[]
  level?: 'accurate' | 'fast'
  includeBoxes?: boolean
}

export async function macosOcrImage(input: OcrImageInput, ctx: MacOsContext = {}): Promise<MacOsOcrImageResult> {
  return runMacOsLane('vision', () =>
    withInputFile(
      input,
      ctx,
      async (resolved, meta) => {
        const langs = input.languages?.length ? input.languages : ['zh-Hans', 'zh-Hant', 'en-US', 'ja-JP']
        const accurate = (input.level ?? 'accurate') === 'accurate'
        const includeBoxes = Boolean(input.includeBoxes)

        const script = `
ObjC.import("Foundation");
ObjC.import("Vision");

var path = "${escapeJxa(resolved)}";
var url = $.NSURL.fileURLWithPath(path);
var req = $.VNRecognizeTextRequest.alloc.init;
req.recognitionLevel = ${accurate ? '$.VNRequestTextRecognitionLevelAccurate' : '$.VNRequestTextRecognitionLevelFast'};
req.usesLanguageCorrection = true;
req.recognitionLanguages = $(${JSON.stringify(langs)});

var handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
var err = Ref();
var ok = handler.performRequestsError($.NSArray.arrayWithObject(req), err);
if (!ok) {
  var detail = "";
  try {
    if (err[0] && typeof err[0].isNil === "function" && !err[0].isNil()) {
      detail = ": " + (ObjC.unwrap(err[0].localizedDescription) || "");
    }
  } catch (e) {}
  throw new Error("Vision OCR 执行失败" + detail);
}
var results = ObjC.unwrap(req.results) || [];
var lines = [];
var blocks = [];
for (var i = 0; i < results.length; i++) {
  var obs = results[i];
  var cands = ObjC.unwrap(obs.topCandidates(1)) || [];
  if (!cands.length) continue;
  var top = cands[0];
  var text = ObjC.unwrap(top.string);
  var confidence = Number(top.confidence);
  lines.push(text);
  if (${includeBoxes ? 'true' : 'false'}) {
    var b = obs.boundingBox;
    blocks.push({
      text: text,
      confidence: Math.round(confidence * 1000) / 1000,
      box: {
        x: Math.round(b.origin.x * 1000) / 1000,
        y: Math.round(b.origin.y * 1000) / 1000,
        width: Math.round(b.size.width * 1000) / 1000,
        height: Math.round(b.size.height * 1000) / 1000
      }
    });
  }
}
JSON.stringify({
  path: path,
  text: lines.join("\\n"),
  lineCount: lines.length,
  blocks: ${includeBoxes ? 'blocks' : 'undefined'}
});`

        const raw = await getRunner(ctx).runJxa(script, {
          timeoutMs: ctx.timeoutMs ?? 30_000,
          label: 'Vision OCR'
        })
        const parsed = JSON.parse(raw.trim()) as MacOsOcrImageResult
        if (meta.isTemp) {
          return { ...parsed, path: undefined, source: 'base64' }
        }
        return parsed
      },
      { defaultExt: 'png' }
    )
  )
}

export interface OcrPdfInput {
  file?: string
  base64?: string
  mimeType?: string
  mode?: 'auto' | 'text' | 'ocr'
  startPage?: number
  endPage?: number
  languages?: string[]
  scale?: number
}

export async function macosOcrPdf(input: OcrPdfInput, ctx: MacOsContext = {}): Promise<MacOsOcrPdfResult> {
  const mode = input.mode ?? 'auto'
  const langs = input.languages?.length ? input.languages : ['zh-Hans', 'zh-Hant', 'en-US', 'ja-JP']
  const startPage = Math.max(1, input.startPage ?? 1)
  const maxPages = 20
  const endPage = input.endPage ? Math.max(startPage, input.endPage) : startPage + maxPages - 1
  if (endPage - startPage + 1 > maxPages) {
    throw new Error(
      `单次 PDF OCR 最多处理 ${maxPages} 页（当前请求 ${endPage - startPage + 1} 页），请分段传入 startPage / endPage`
    )
  }
  const scale = input.scale ?? 2.0

  return runMacOsLane('vision', () =>
    withInputFile(
      input,
      ctx,
      async (resolved, meta) => {
        const script = `
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("Quartz");
ObjC.import("Vision");

var path = "${escapeJxa(resolved)}";
var url = $.NSURL.fileURLWithPath(path);
var doc = $.PDFDocument.alloc.initWithURL(url);
if (!doc || doc.isNil()) { throw new Error("无法打开 PDF 文件: " + path); }
var totalPages = Number(doc.pageCount);
var startIdx = Math.max(0, ${startPage - 1});
var endIdx = Math.min(totalPages - 1, ${endPage - 1});
var mode = "${mode}";
var langs = $(${JSON.stringify(langs)});
var scale = ${scale};

function ocrPage(page) {
  var bounds = page.boundsForBox($.kPDFDisplayBoxMediaBox);
  var w = Math.max(1, Math.round(bounds.size.width * scale));
  var h = Math.max(1, Math.round(bounds.size.height * scale));
  var thumb = page.thumbnailOfSizeForBox($.NSMakeSize(w, h), $.kPDFDisplayBoxMediaBox);
  var tiffData = thumb.TIFFRepresentation;
  if (!tiffData || tiffData.isNil()) return "";
  var req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate;
  req.usesLanguageCorrection = true;
  req.recognitionLanguages = langs;
  var handler = $.VNImageRequestHandler.alloc.initWithDataOptions(tiffData, $.NSDictionary.dictionary);
  var err = Ref();
  if (!handler.performRequestsError($.NSArray.arrayWithObject(req), err)) return "";
  var results = ObjC.unwrap(req.results) || [];
  var lines = [];
  for (var i = 0; i < results.length; i++) {
    var cands = ObjC.unwrap(results[i].topCandidates(1)) || [];
    if (cands.length) lines.push(ObjC.unwrap(cands[0].string));
  }
  return lines.join("\\n");
}

var pages = [];
for (var p = startIdx; p <= endIdx; p++) {
  var page = doc.pageAtIndex(p);
  var rawText = ObjC.unwrap(page.string) || "";
  var trimmed = rawText.trim();
  var used = "text";
  var content = trimmed;
  if (mode === "ocr" || (mode === "auto" && trimmed.length < 20)) {
    used = "ocr";
    content = ocrPage(page);
  }
  pages.push({ page: p + 1, method: used, text: content });
}
JSON.stringify({
  path: path,
  totalPages: totalPages,
  processedRange: { startPage: startIdx + 1, endPage: endIdx + 1 },
  pages: pages
});`

        const raw = await getRunner(ctx).runJxa(script, {
          timeoutMs: ctx.timeoutMs ?? 60_000,
          label: 'PDFKit + Vision OCR'
        })
        const parsed = JSON.parse(raw.trim()) as MacOsOcrPdfResult
        if (meta.isTemp) {
          return { ...parsed, path: undefined, source: 'base64' }
        }
        return parsed
      },
      { defaultExt: 'pdf' }
    )
  )
}

export async function macosDetectBarcodes(
  input: { file?: string; base64?: string; mimeType?: string },
  ctx: MacOsContext = {}
): Promise<MacOsDetectBarcodesResult> {
  return runMacOsLane('vision', () =>
    withInputFile(
      input,
      ctx,
      async (resolved, meta) => {
        const script = `
ObjC.import("Foundation");
ObjC.import("Vision");

var path = "${escapeJxa(resolved)}";
var url = $.NSURL.fileURLWithPath(path);
var req = $.VNDetectBarcodesRequest.alloc.init;
var handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
var err = Ref();
if (!handler.performRequestsError($.NSArray.arrayWithObject(req), err)) {
  var detail = "";
  try {
    if (err[0] && typeof err[0].isNil === "function" && !err[0].isNil()) {
      detail = ": " + (ObjC.unwrap(err[0].localizedDescription) || "");
    }
  } catch (e) {}
  throw new Error("Vision 条码/二维码识别失败" + detail);
}
var results = ObjC.unwrap(req.results) || [];
var barcodes = [];
for (var i = 0; i < results.length; i++) {
  var obs = results[i];
  barcodes.push({
    symbology: ObjC.unwrap(obs.symbology) || "",
    payload: ObjC.unwrap(obs.payloadStringValue) || "",
    confidence: Math.round(Number(obs.confidence) * 1000) / 1000
  });
}
JSON.stringify({ path: path, count: barcodes.length, barcodes: barcodes });`

        const raw = await getRunner(ctx).runJxa(script, {
          timeoutMs: ctx.timeoutMs ?? 20_000,
          label: 'Vision Barcodes'
        })
        const parsed = JSON.parse(raw.trim()) as MacOsDetectBarcodesResult
        if (meta.isTemp) {
          return { ...parsed, path: undefined, source: 'base64' }
        }
        return parsed
      },
      { defaultExt: 'png' }
    )
  )
}

export async function macosDetectLanguage(
  input: { text: string; maxHypotheses?: number },
  ctx: MacOsContext = {}
): Promise<MacOsDetectLanguageResult> {
  const maxHypotheses = input.maxHypotheses ?? 3
  const script = `
ObjC.import("Foundation");
ObjC.import("NaturalLanguage");

var text = "${escapeJxa(input.text)}";
var rec = $.NLLanguageRecognizer.alloc.init;
rec.processString(text);
var dominant = ObjC.unwrap(rec.dominantLanguage) || null;
var hypsObj = ObjC.unwrap(rec.languageHypothesesWithMaximum(${maxHypotheses})) || {};
var hypotheses = [];
for (var k in hypsObj) {
  hypotheses.push({ language: k, confidence: Math.round(Number(ObjC.unwrap(hypsObj[k])) * 1000) / 1000 });
}
hypotheses.sort(function(a, b) { return b.confidence - a.confidence; });
JSON.stringify({ dominantLanguage: dominant, hypotheses: hypotheses });`

  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'NaturalLanguage'
  })
  return JSON.parse(raw.trim()) as MacOsDetectLanguageResult
}

export async function macosOcrLanguages(
  input: { level?: 'accurate' | 'fast' } = {},
  ctx: MacOsContext = {}
): Promise<MacOsOcrLanguagesResult> {
  const level = input.level ?? 'accurate'
  const accurate = level === 'accurate'
  const script = `
ObjC.import("Foundation");
ObjC.import("Vision");

var req = $.VNRecognizeTextRequest.alloc.init;
req.recognitionLevel = ${accurate ? '$.VNRequestTextRecognitionLevelAccurate' : '$.VNRequestTextRecognitionLevelFast'};
var err = Ref();
var langs = req.supportedRecognitionLanguagesAndReturnError(err);
var list = [];
if (langs && !langs.isNil()) {
  var arr = ObjC.unwrap(langs) || [];
  for (var i = 0; i < arr.length; i++) {
    list.push(String(ObjC.unwrap(arr[i])));
  }
}
JSON.stringify({ level: "${level}", count: list.length, languages: list });`

  const raw = await getRunner(ctx).runJxa(script, {
    timeoutMs: ctx.timeoutMs ?? 15_000,
    label: 'Vision OCR Languages'
  })
  return JSON.parse(raw.trim()) as MacOsOcrLanguagesResult
}
