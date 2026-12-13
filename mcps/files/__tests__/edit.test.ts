import { describe, expect, it } from 'vitest'
import { applyEdit } from '../src/index.js'

describe('applyEdit', () => {
  it('唯一命中时替换', () => {
    const result = applyEdit('a old b', 'old', 'new', false)
    expect(result.count).toBe(1)
    expect(result.updated).toBe('a new b')
  })

  it('replaceAll 全部替换', () => {
    expect(applyEdit('a old b old c', 'old', 'new', true).updated).toBe('a new b new c')
  })

  it('替换串里的 $& / $1 / $$ 保持原样，不被展开', () => {
    const content = 'const re = target;'
    const newText = 'target.replace(/x/, "$&x") // $1 $$'
    expect(applyEdit(content, 'target', newText, false).updated).toBe(`const re = ${newText};`)
    expect(applyEdit('a target b target', 'target', '$&', true).updated).toBe('a $& b $&')
  })

  it('未命中时原样返回且 count 为 0', () => {
    const result = applyEdit('abc', 'zzz', 'y', false)
    expect(result.count).toBe(0)
    expect(result.updated).toBe('abc')
  })

  it('多处命中且未开启 replaceAll 时不修改内容', () => {
    const result = applyEdit('x x', 'x', 'y', false)
    expect(result.count).toBe(2)
    expect(result.updated).toBe('x x')
  })
})
