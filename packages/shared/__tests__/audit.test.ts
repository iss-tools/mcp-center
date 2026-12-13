import { describe, expect, it } from 'vitest'
import { sanitizeArguments, summarizeToolResult } from '../src/audit.js'

describe('sanitizeArguments', () => {
  it('returns undefined for empty or non-object inputs', () => {
    expect(sanitizeArguments(undefined)).toBeUndefined()
    expect(sanitizeArguments(null)).toBeUndefined()
    expect(sanitizeArguments({})).toBeUndefined()
    expect(sanitizeArguments([])).toBeUndefined()
  })

  it('redacts sensitive keys recursively while keeping normal keys', () => {
    const out = sanitizeArguments({
      path: '/tmp/demo.txt',
      apiKey: 'sk-12345',
      headers: {
        Authorization: 'Bearer secret-token',
        'Content-Type': 'application/json'
      },
      nested: {
        password: 'hunter2',
        author: 'alice'
      }
    })
    expect(out).toEqual({
      path: '/tmp/demo.txt',
      apiKey: '[REDACTED]',
      headers: {
        Authorization: '[REDACTED]',
        'Content-Type': 'application/json'
      },
      nested: {
        password: '[REDACTED]',
        author: 'alice'
      }
    })
  })

  it('truncates long string values', () => {
    const long = 'a'.repeat(1500)
    const out = sanitizeArguments({ content: long })
    expect(typeof out?.content).toBe('string')
    expect((out?.content as string).length).toBeLessThan(1100)
    expect(out?.content).toContain('[truncated, 1500 chars]')
  })
})

describe('summarizeToolResult', () => {
  it('extracts text and summarizes binary blocks from CallToolResult', () => {
    const summary = summarizeToolResult({
      content: [
        { type: 'text', text: 'hello world' },
        { type: 'image', mimeType: 'image/png', data: 'abcd' }
      ]
    })
    expect(summary).toBe('hello world\n[image image/png (4 b64 chars)]')
  })

  it('truncates long text results', () => {
    const summary = summarizeToolResult({
      content: [{ type: 'text', text: 'x'.repeat(5000) }]
    })
    expect(summary).toBeDefined()
    expect(summary!.length).toBeLessThan(4100)
    expect(summary).toContain('[truncated, 5000 chars]')
  })
})
