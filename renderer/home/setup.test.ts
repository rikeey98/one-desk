import { describe, it, expect } from 'vitest'
import type { AgentProbe, AgentProbes, AgentStatuses } from '@shared/models'
import { cliReadinessOf, needsSetup } from './setup'

const ok = { ok: true, executable: '/bin/claude' }
const no = { ok: false, reason: '없음' }
function probe(over: Partial<AgentProbe> = {}): AgentProbe {
  return { auth: { state: 'ok', method: null, plan: null }, model: { state: 'resolved', model: 'sonnet' }, version: null, models: [], note: null, ...over }
}

describe('cliReadinessOf (FR-15)', () => {
  it('statuses가 아직 없으면 pending, 실행 파일이 하나도 없으면 probe를 기다리지 않고 none이다', () => {
    expect(cliReadinessOf(null, null)).toBe('pending')
    expect(cliReadinessOf({ 'claude-code': no, opencode: no } as AgentStatuses, null)).toBe('none')
  })

  it('실행 파일은 있는데 probe가 아직이면 pending이다', () => {
    expect(cliReadinessOf({ 'claude-code': ok, opencode: no } as AgentStatuses, null)).toBe('pending')
  })

  it('어느 하나가 실행 파일 · 인증 · 모델까지 통과하면 ready다 — OpenCode만 준비돼도 끝(모델은 skipped)', () => {
    const statuses = { 'claude-code': no, opencode: ok } as AgentStatuses
    const probes = { 'claude-code': probe({ auth: { state: 'none', hint: 'claude login' } }), opencode: probe({ model: { state: 'skipped', reason: 'opencode' } }) } as AgentProbes
    expect(cliReadinessOf(statuses, probes)).toBe('ready')
  })

  it('있는 것이 전부 로그인돼 있지 않으면 none이다', () => {
    const none = probe({ auth: { state: 'none', hint: 'claude login' } })
    expect(cliReadinessOf({ 'claude-code': ok, opencode: no } as AgentStatuses, { 'claude-code': none, opencode: probe() } as AgentProbes)).toBe('none')
    expect(cliReadinessOf({ 'claude-code': ok, opencode: ok } as AgentStatuses, { 'claude-code': none, opencode: none } as AgentProbes)).toBe('none')
  })

  it('확인하지 못한 것은 막힌 것이 아니다 — 인증 조회가 실패했거나 모델 이름을 못 얻었으면 pending이다', () => {
    const only = { 'claude-code': ok, opencode: no } as AgentStatuses
    const unsure = probe({ auth: { state: 'unknown', reason: '옛 CLI' } })
    expect(cliReadinessOf(only, { 'claude-code': unsure, opencode: probe() } as AgentProbes)).toBe('pending')
    expect(cliReadinessOf(only, { 'claude-code': probe({ model: { state: 'unknown', reason: 'x' } }), opencode: probe() } as AgentProbes)).toBe('pending')
    expect(cliReadinessOf({ 'claude-code': ok, opencode: ok } as AgentStatuses, {
      'claude-code': probe({ auth: { state: 'none', hint: '' } }), opencode: unsure
    } as AgentProbes)).toBe('pending')
  })

  it('WSL 안의 claude도 센다', () => {
    const statuses = { 'claude-code': no, opencode: no, wsl: { ...ok, distro: 'Ubuntu' } } as AgentStatuses
    const probes = { 'claude-code': probe({ auth: { state: 'unknown', reason: 'x' } }), opencode: probe({ auth: { state: 'unknown', reason: 'x' } }), wsl: { ...probe(), distro: 'Ubuntu' } } as AgentProbes
    expect(cliReadinessOf(statuses, probes)).toBe('ready')
  })
})

describe('needsSetup (docs/sdlc/home-dispatch/ dispatch FR-9a)', () => {
  it.each([
    [{ workspace: false, repo: false, conversation: false }, 'pending', true],
    [{ workspace: true, repo: false, conversation: true }, 'ready', true],
    [{ workspace: true, repo: true, conversation: false }, 'none', true],
    // 지난 대화가 있으면 CLI가 막혀도 가리지 않는다
    [{ workspace: true, repo: true, conversation: true }, 'none', false],
    [{ workspace: true, repo: true, conversation: false }, 'ready', false],
    // 판정이 오는 중은 막힌 것이 아니다 — 앱을 켤 때마다 준비 화면이 깜박이면 안 된다
    [{ workspace: true, repo: true, conversation: false }, 'pending', false]
  ] as const)('%o · %s → %s', (setup, cli, want) => expect(needsSetup(setup, cli)).toBe(want))
})
