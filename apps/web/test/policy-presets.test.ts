import { describe, expect, it } from 'vitest'
import { POLICY_PRESETS, applyPreset, presetStatus, removePreset, togglePreset } from '../src/lib/policy-presets'
import type { PolicyRule } from '../src/types'

describe('policy-presets', () => {
  it('all preset ids and rule ids are unique and every regex compiles', () => {
    const presetIds = new Set<string>()
    const ruleIds = new Set<string>()

    expect(POLICY_PRESETS.length).toBeGreaterThanOrEqual(10)

    for (const preset of POLICY_PRESETS) {
      expect(presetIds.has(preset.id)).toBe(false)
      presetIds.add(preset.id)
      expect(preset.rules.length).toBeGreaterThan(0)

      for (const rule of preset.rules) {
        expect(ruleIds.has(rule.id)).toBe(false)
        ruleIds.add(rule.id)
        if (rule.match.command) {
          expect(() => new RegExp(rule.match.command!, 'i')).not.toThrow()
        }
      }
    }
  })

  it('applies, detects partial/full status, and removes presets cleanly', () => {
    const netPreset = POLICY_PRESETS.find((item) => item.id === 'network-guard')!
    const initial: PolicyRule[] = [
      { id: 'custom-1', note: 'custom', enabled: true, match: { tool: ['foo'] }, decision: 'ask' }
    ]

    expect(presetStatus(netPreset, initial)).toEqual({ total: 2, matched: 0, state: 'off' })

    const applied = applyPreset(netPreset, initial)
    expect(presetStatus(netPreset, applied)).toEqual({ total: 2, matched: 2, state: 'full' })
    expect(applied.some((rule) => rule.id === 'custom-1')).toBe(true)

    // Re-applying is idempotent.
    const appliedAgain = applyPreset(netPreset, applied)
    expect(appliedAgain.length).toBe(applied.length)

    // Partial detection when one rule is removed.
    const partial = applied.filter((rule) => rule.id !== netPreset.rules[0].id)
    expect(presetStatus(netPreset, partial)).toEqual({ total: 2, matched: 1, state: 'partial' })

    // Toggle from partial completes the preset; toggle from full removes it.
    const completed = togglePreset(netPreset, partial)
    expect(presetStatus(netPreset, completed).state).toBe('full')
    const removed = togglePreset(netPreset, completed)
    expect(presetStatus(netPreset, removed).state).toBe('off')
    expect(removed).toEqual(initial)

    // Direct removePreset leaves custom rules untouched.
    expect(removePreset(netPreset, applied)).toEqual(initial)
  })

  it('matches representative commands for network, git, package, infra, and db presets', () => {
    const regexOf = (presetId: string, ruleId: string) => {
      const preset = POLICY_PRESETS.find((item) => item.id === presetId)!
      const rule = preset.rules.find((item) => item.id === ruleId)!
      return new RegExp(rule.match.command!, 'i')
    }

    expect(regexOf('network-guard', 'preset-net-http').test('curl https://example.test')).toBe(true)
    expect(regexOf('network-guard', 'preset-net-remote').test('rsync -av ./dist example.test:/app')).toBe(true)
    expect(regexOf('secrets-guard', 'preset-secret-cmd-creds').test('cat .env.local')).toBe(true)
    expect(regexOf('git-guard', 'preset-git-force-main').test('git push --force origin main')).toBe(true)
    expect(regexOf('package-guard', 'preset-pkg-publish').test('npm publish --access public')).toBe(true)
    expect(regexOf('infra-guard', 'preset-infra-destroy').test('kubectl delete deployment api')).toBe(true)
    expect(regexOf('db-guard', 'preset-db-drop').test('DROP TABLE users;')).toBe(true)
    expect(regexOf('workspace-isolation', 'preset-ws-shell-parent-traversal').test('ls ../other-repo')).toBe(true)
    expect(regexOf('workspace-isolation', 'preset-ws-shell-escape-dir').test('cd /tmp && ls')).toBe(true)
    expect(regexOf('workspace-isolation', 'preset-ws-shell-abs-mutate').test('rm -rf /tmp/demo')).toBe(true)
    expect(regexOf('workspace-isolation', 'preset-ws-shell-abs-mutate').test('rm -rf dist/cache')).toBe(false)
  })
})
