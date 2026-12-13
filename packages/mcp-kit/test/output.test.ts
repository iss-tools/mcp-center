import { describe, expect, it } from 'vitest'
import { OutputBuffer } from '../src/output.js'

describe('OutputBuffer', () => {
  it('短输出原样保留，不加截断标记', () => {
    const buffer = new OutputBuffer(100)
    buffer.append('hello ')
    buffer.append('world')
    expect(buffer.value).toBe('hello world')
    expect(buffer.truncated).toBe(false)
    expect(buffer.render()).toBe('hello world')
  })

  it('超长输出只保留前缀，并如实报告原始长度', () => {
    const buffer = new OutputBuffer(60)
    for (let i = 0; i < 5; i += 1) buffer.append('A'.repeat(40))

    expect(buffer.value).toHaveLength(60)
    expect(buffer.received).toBe(200)
    expect(buffer.truncated).toBe(true)
    expect(buffer.render()).toBe(`${'A'.repeat(60)}\n…[输出被截断，原始长度 200 字符]`)
  })

  it('截断后继续到达的数据只计数，不再污染内容', () => {
    const buffer = new OutputBuffer(10)
    buffer.append('1234567890')
    buffer.append('tail-tail')
    expect(buffer.value).toBe('1234567890')
    expect(buffer.render().endsWith('原始长度 19 字符]')).toBe(true)
    expect(buffer.render().match(/输出被截断/g)).toHaveLength(1)
  })

  it('恰好等于上限时不视为截断', () => {
    const buffer = new OutputBuffer(5)
    buffer.append('12345')
    expect(buffer.truncated).toBe(false)
    expect(buffer.render()).toBe('12345')
  })

  it('空 chunk 不改变计数', () => {
    const buffer = new OutputBuffer(5)
    buffer.append('')
    buffer.append('abc')
    expect(buffer.received).toBe(3)
    expect(buffer.value).toBe('abc')
  })
})
