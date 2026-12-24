import type { CatalogTool } from '@/types'

const CJK_SEQ = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g
const LATIN_SEQ = /[a-z0-9]+/g
const K1 = 1.2

interface FieldSpec {
  weight: number
  b: number
}

const FIELDS: readonly FieldSpec[] = [
  { weight: 3.0, b: 0.6 }, // 0: tool name / qualified
  { weight: 1.8, b: 0.75 }, // 1: tool description (orig + translated)
  { weight: 1.2, b: 0.6 }, // 2: parameter names
  { weight: 1.0, b: 0.75 } // 3: parameter descriptions (orig + translated)
]

interface IndexedField {
  tf: Map<string, number>
  len: number
  terms: string[]
}

interface IndexedDoc {
  tool: CatalogTool
  index: number
  fields: IndexedField[]
  rawName: string
  rawQualified: string
  rawParamNames: Set<string>
  rawDesc: string
  rawTranslatedDesc: string
}

export interface ToolSearchIndex {
  search: (query: string) => CatalogTool[]
}

/**
 * 中英文混合分词：
 * - 英文/数字：先拆 camelCase / PascalCase，再按非字母数字切分并转小写
 * - 中日韩文：输出单字（unigram）+ 相邻双字（bigram），兼顾单字召回与词组精度
 */
export function tokenize(input: string): string[] {
  const text = input.trim()
  if (!text) return []

  const tokens: string[] = []

  // 拆分 camelCase / PascalCase（如 pageId -> page Id, HTTPUrl -> HTTP Url）
  const splitCamel = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()

  const latinMatches = splitCamel.match(LATIN_SEQ)
  if (latinMatches) {
    for (const token of latinMatches) {
      tokens.push(token)
    }
  }

  const cjkMatches = text.match(CJK_SEQ)
  if (cjkMatches) {
    for (const seq of cjkMatches) {
      const chars = Array.from(seq)
      for (let i = 0; i < chars.length; i += 1) {
        tokens.push(chars[i]!)
        if (i + 1 < chars.length) {
          tokens.push(chars[i]! + chars[i + 1]!)
        }
      }
    }
  }

  return tokens
}

function buildField(text: string): IndexedField {
  const tokens = tokenize(text)
  const tf = new Map<string, number>()
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + 1)
  }
  return {
    tf,
    len: tokens.length,
    terms: Array.from(tf.keys())
  }
}

function extractParamTexts(
  tool: CatalogTool,
  translate: (raw: string | undefined) => string | null
): { nameList: string[]; names: string; descs: string } {
  const props = (tool.inputSchema as { properties?: Record<string, { description?: unknown }> } | undefined)?.properties
  if (!props || typeof props !== 'object') return { nameList: [], names: '', descs: '' }

  const nameList: string[] = []
  const rawNames: string[] = []
  const descs: string[] = []
  for (const [name, prop] of Object.entries(props)) {
    nameList.push(name.toLowerCase())
    rawNames.push(name)
    if (prop && typeof prop.description === 'string' && prop.description.trim()) {
      descs.push(prop.description)
      const translated = translate(prop.description)
      if (translated) descs.push(translated)
    }
  }
  return { nameList, names: rawNames.join(' '), descs: descs.join(' ') }
}

/**
 * 构建多字段 BM25（BM25F）+ 多词覆盖率 + 前缀/子串加分索引。
 * 适合几十到数百个 MCP 工具的纯前端即时检索，建索引与单次查询均在 1ms 内完成。
 */
export function createToolSearchIndex(
  tools: readonly CatalogTool[],
  translate: (raw: string | undefined) => string | null = () => null
): ToolSearchIndex {
  const docs: IndexedDoc[] = []
  const fieldLenSums = FIELDS.map(() => 0)
  const df = new Map<string, number>()

  for (let i = 0; i < tools.length; i += 1) {
    const tool = tools[i]!
    const translatedDesc = translate(tool.description) ?? ''
    const params = extractParamTexts(tool, translate)

    const fields: IndexedField[] = [
      buildField(`${tool.tool} ${tool.qualified}`),
      buildField(`${tool.description ?? ''} ${translatedDesc}`),
      buildField(params.names),
      buildField(params.descs)
    ]

    const docTerms = new Set<string>()
    for (let f = 0; f < fields.length; f += 1) {
      fieldLenSums[f]! += fields[f]!.len
      for (const term of fields[f]!.terms) {
        docTerms.add(term)
      }
    }
    for (const term of docTerms) {
      df.set(term, (df.get(term) ?? 0) + 1)
    }

    docs.push({
      tool,
      index: i,
      fields,
      rawName: tool.tool.toLowerCase(),
      rawQualified: tool.qualified.toLowerCase(),
      rawParamNames: new Set(params.nameList),
      rawDesc: (tool.description ?? '').toLowerCase(),
      rawTranslatedDesc: translatedDesc.toLowerCase()
    })
  }

  const N = docs.length
  const avgdl = fieldLenSums.map((sum) => (N > 0 ? Math.max(1, sum / N) : 1))

  function idf(term: string): number {
    const freq = df.get(term) ?? 0
    return Math.log(1 + (N - freq + 0.5) / (freq + 0.5))
  }

  function scoreTermInField(tf: number, fieldLen: number, avgLen: number, spec: FieldSpec, termIdf: number): number {
    if (tf <= 0) return 0
    const norm = 1 - spec.b + spec.b * (fieldLen / avgLen)
    return spec.weight * termIdf * ((tf * (K1 + 1)) / (tf + K1 * norm))
  }

  function search(rawQuery: string): CatalogTool[] {
    const query = rawQuery.trim()
    if (!query) return [...tools]

    const queryLower = query.toLowerCase()
    const queryTerms = Array.from(new Set(tokenize(query)))
    const ranked: Array<{ tool: CatalogTool; score: number; index: number }> = []

    for (const doc of docs) {
      let bm25Score = 0
      let matchedTerms = 0

      for (const qTerm of queryTerms) {
        const isAsciiPrefixCandidate = /^[a-z0-9]{2,}$/.test(qTerm)
        const exactIdf = df.has(qTerm) ? idf(qTerm) : 0
        let termScore = 0

        for (let f = 0; f < FIELDS.length; f += 1) {
          const field = doc.fields[f]!
          const spec = FIELDS[f]!
          const exactTf = field.tf.get(qTerm) ?? 0

          if (exactTf > 0) {
            termScore += scoreTermInField(exactTf, field.len, avgdl[f]!, spec, exactIdf)
            continue
          }

          // 英文前缀兜底（如输入 "clos" 匹配 "close"），避免边输边搜漏召回
          if (isAsciiPrefixCandidate) {
            let bestPrefixScore = 0
            for (const term of field.terms) {
              if (term.startsWith(qTerm)) {
                const candidate =
                  scoreTermInField(field.tf.get(term) ?? 0, field.len, avgdl[f]!, spec, idf(term)) * 0.65
                if (candidate > bestPrefixScore) bestPrefixScore = candidate
              }
            }
            termScore += bestPrefixScore
          }
        }

        if (termScore > 0) {
          matchedTerms += 1
          bm25Score += termScore
        }
      }

      // 多词覆盖率加权：命中更多查询词的文档优先于仅命中单个高频词的文档
      const coverage = queryTerms.length > 1 ? 0.5 + 0.5 * (matchedTerms / queryTerms.length) : 1
      let score = bm25Score * coverage

      // 精确名称 / 参数名 / 原始子串加分，确保完整短语、精确工具名和精确参数名始终置顶
      if (doc.rawName === queryLower || doc.rawQualified === queryLower) {
        score += 5.0
      } else if (doc.rawParamNames.has(queryLower)) {
        score += 3.5
      } else if (doc.rawName.includes(queryLower) || doc.rawQualified.includes(queryLower)) {
        score += 2.0
      } else if (doc.rawDesc.includes(queryLower) || doc.rawTranslatedDesc.includes(queryLower)) {
        score += 0.8
      }

      if (score > 0) {
        ranked.push({ tool: doc.tool, score, index: doc.index })
      }
    }

    ranked.sort((a, b) => b.score - a.score || a.index - b.index)
    return ranked.map((item) => item.tool)
  }

  return { search }
}
