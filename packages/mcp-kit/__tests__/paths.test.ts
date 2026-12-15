import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isInside } from '@iss-ai/mcp-center-shared/node'
import { realPathFor } from '../src/paths.js'

let tmp: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-paths-')))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('realPathFor', () => {
  it('不存在的尾段拼在已解析的父目录之后', () => {
    const target = realPathFor('missing/deep/file.txt', tmp)
    expect(target).toBe(path.join(tmp, 'missing/deep/file.txt'))
  })

  it('已存在的符号链接解析到真实目标', () => {
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    const link = path.join(tmp, 'link')
    fs.symlinkSync(outside, link)

    expect(realPathFor('link', tmp)).toBe(outside)
    expect(realPathFor('link/new/file.txt', tmp)).toBe(path.join(outside, 'new/file.txt'))
  })

  it('悬空符号链接直接拒绝', () => {
    const dangling = path.join(tmp, 'dangling')
    fs.symlinkSync(path.join(tmp, 'nowhere'), dangling)
    expect(() => realPathFor('dangling', tmp)).toThrow(/悬空符号链接/)
  })

  it('~ 与相对路径都基于传入的 cwd', () => {
    expect(realPathFor('sub/../file.txt', tmp)).toBe(path.join(tmp, 'file.txt'))
  })
})

describe('isInside', () => {
  it('自身、子路径与 ..hidden 为真，兄弟前缀与父路径为假', () => {
    expect(isInside('/a/b', '/a/b')).toBe(true)
    expect(isInside('/a/b', '/a/b/c')).toBe(true)
    expect(isInside('/a/b', '/a/b/..hidden')).toBe(true)
    expect(isInside('/a/b', '/a/b/..')).toBe(false)
    expect(isInside('/a/b', '/a/bc')).toBe(false)
    expect(isInside('/a/b', '/a')).toBe(false)
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(isInside('/a/ReadOnly', '/a/readonly/file.txt')).toBe(true)
    }
  })
})
