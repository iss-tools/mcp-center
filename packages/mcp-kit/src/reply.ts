import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

export function ok(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

export function fail(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 2)
}
