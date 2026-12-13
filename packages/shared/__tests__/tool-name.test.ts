import { describe, expect, it } from 'vitest'
import { qualifyTool, splitQualifiedTool } from '../src/tool-name.js'
import { matchesToolPattern } from '../src/tool-name.js'

describe('工具名', () => {
  it('拼接与拆分可往返', () => {
    expect(qualifyTool('local', 'fs_read')).toBe('local__fs_read')
    expect(splitQualifiedTool('local__fs_read')).toEqual({ serverId: 'local', tool: 'fs_read' })
  })

  it('按第一个分隔符拆分，工具名里可以再出现 __', () => {
    expect(splitQualifiedTool('a__b__c')).toEqual({ serverId: 'a', tool: 'b__c' })
  })

  it('缺少上游或工具名时返回 null', () => {
    expect(splitQualifiedTool('fs_read')).toBeNull()
    expect(splitQualifiedTool('__fs_read')).toBeNull()
    expect(splitQualifiedTool('local__')).toBeNull()
  })

  it('通配符按整串匹配，区分大小写', () => {
    expect(matchesToolPattern('read_*', 'read_file')).toBe(true)
    expect(matchesToolPattern('read_*', 'write_file')).toBe(false)
    expect(matchesToolPattern('*', 'anything')).toBe(true)
    expect(matchesToolPattern('fs_?', 'fs_a')).toBe(true)
    expect(matchesToolPattern('fs_?', 'fs_ab')).toBe(false)
    expect(matchesToolPattern('Read_*', 'read_file')).toBe(false)
  })

  it('正则元字符被当作普通字符', () => {
    expect(matchesToolPattern('a.b', 'a.b')).toBe(true)
    expect(matchesToolPattern('a.b', 'axb')).toBe(false)
    expect(matchesToolPattern('a+b(c)[d]', 'a+b(c)[d]')).toBe(true)
  })

  it('多段通配符与对抗性长模式线性时间完成（无 ReDoS）', () => {
    expect(matchesToolPattern('*_read_*', 'fs_read_file')).toBe(true)
    expect(matchesToolPattern('a*b*c', 'axbxbxc')).toBe(true)
    expect(matchesToolPattern('a*b*c', 'axbxbxd')).toBe(false)
    expect(matchesToolPattern('***', '')).toBe(true)

    const pattern = `${'a*'.repeat(25)}b`
    const input = `${'a'.repeat(100)}c`
    const start = Date.now()
    expect(matchesToolPattern(pattern, input)).toBe(false)
    expect(Date.now() - start).toBeLessThan(100)
  })
})
