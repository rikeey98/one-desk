import { describe, it, expect } from 'vitest'
import {
  claudeCodePermissionArgs, opencodePermissionConfig, opencodeV2Config, opencodeV2Rules, OPENCODE_PERMISSION_KEYS
} from './permission'
import { MCP_SERVER_NAME } from '../mcp/configFile'
import type { Permission } from '@shared/models'

const ALL: Permission[] = ['read_only', 'edit', 'full']

/**
 * 인자 어딘가에 `ask`가 **낱말로** 있는가. 부분 문자열로 보면 안 된다 — 할 일 도구
 * `TaskCreate`·`TaskList`(spec FR-15)가 `ask`를 품고 있어 멀쩡한 인자가 걸린다.
 * `--permission-mode ask`나 `{"bash":"ask"}`처럼 값으로 쓰인 것은 그대로 잡는다.
 */
function mentionsAsk(args: string[]): boolean {
  return args.some((a) => /(^|[^A-Za-z])ask($|[^A-Za-z])/i.test(a))
}

describe('claudeCodePermissionArgs', () => {
  it('어떤 권한에서도 ask를 생성하지 않는다', () => {
    for (const p of ALL) {
      expect(mentionsAsk(claudeCodePermissionArgs(p)), `${p}에 ask가 있다`).toBe(false)
    }
  })

  it('ask 검사는 낱말만 본다 — Task* 도구 이름에 걸리지 않고 값으로 쓰인 ask는 잡는다', () => {
    // 위 검사가 무력해지지 않았는지 확인한다. 부분 문자열 검사로 되돌리면 첫 줄이,
    // 검사를 통째로 false로 만들면 나머지 두 줄이 빨개진다.
    expect(mentionsAsk(['--tools', 'TaskCreate,TaskList'])).toBe(false)
    expect(mentionsAsk(['--permission-mode', 'ask'])).toBe(true)
    expect(mentionsAsk(['--settings', '{"bash":"ask"}'])).toBe(true)
  })

  it('읽기 전용은 permission-mode로 acceptEdits를 쓴다', () => {
    // 이름과 달리 위험하지 않다 — --tools로 편집 도구 자체를 이미 없앴으므로
    // acceptEdits가 승인할 편집이 존재하지 않는다. dontAsk의 의미가 문서화돼
    // 있지 않아(실측 노트 Q22) 검증 없이 bypassPermissions로 바꾸지 않는다.
    // 여기서 bypassPermissions로 새면 도구 유무와 무관하게 전면 허용이 되어
    // 이 함수가 막으려는 바로 그 실패 모드가 재발한다.
    expect(valueOf(claudeCodePermissionArgs('read_only'), '--permission-mode')).toBe('acceptEdits')
  })

  it('편집 허용은 acceptEdits를 쓴다', () => {
    expect(claudeCodePermissionArgs('edit')).toContain('acceptEdits')
  })

  it('전체 허용은 bypassPermissions를 쓴다', () => {
    expect(claudeCodePermissionArgs('full')).toContain('bypassPermissions')
  })

  it('세 단계가 서로 다른 인자를 만든다', () => {
    const sets = ALL.map((p) => claudeCodePermissionArgs(p).join(' '))
    expect(new Set(sets).size).toBe(3)
  })
})

/** `--tools a,b` 처럼 붙어 오는 값을 꺼낸다. 없으면 null. */
function valueOf(args: string[], flag: string): string | null {
  const i = args.indexOf(flag)
  return i >= 0 ? (args[i + 1] ?? null) : null
}

describe('claudeCodePermissionArgs — 도구 집합', () => {
  it('읽기 전용은 --tools로 편집 도구를 아예 없앤다', () => {
    // --allowedTools만으로는 안 된다. 그것은 "있는 도구를 묻지 않고 승인"이지
    // "없앤다"가 아니다 (실측 노트 Q22). 이 구분을 놓치면 읽기 전용 run에서
    // 파일이 수정될 수 있다.
    const args = claudeCodePermissionArgs('read_only')
    const tools = valueOf(args, '--tools')
    expect(tools).not.toBeNull()
    for (const forbidden of ['Edit', 'Write', 'NotebookEdit', 'Bash']) {
      expect(tools!.split(',')).not.toContain(forbidden)
    }
    expect(tools!.split(',')).toContain('Read')
  })

  it('읽기 전용은 편집 도구를 disallowedTools에도 적는다', () => {
    const args = claudeCodePermissionArgs('read_only')
    expect(valueOf(args, '--disallowedTools')).toBe('Bash,Edit,Write,NotebookEdit')
  })

  it('편집 허용은 편집 도구를 살리고 Bash는 막는다', () => {
    const args = claudeCodePermissionArgs('edit')
    const tools = valueOf(args, '--tools')!.split(',')
    expect(tools).toContain('Edit')
    expect(tools).not.toContain('Bash')
    expect(valueOf(args, '--disallowedTools')).toBe('Bash')
  })

  it.each(['read_only', 'edit'] as const)('%s에 할 일 도구(Task*·TodoWrite)가 살아 있다', (level) => {
    // `docs/sdlc/conversation-fixes/` spec FR-15. Claude Code 2.1.280은 기본이 Task* 넷이고
    // TodoWrite는 CLAUDE_CODE_ENABLE_TASKS가 false일 때만 켜진다. --tools 화이트리스트에
    // Task*가 없으면 할 일 도구가 하나도 남지 않는데 실패는 조용하다 — 모델이 그 도구를
    // 못 볼 뿐이다. TodoWrite는 구버전·환경변수 경로를 위해 남긴다.
    const args = claudeCodePermissionArgs(level)
    const tools = valueOf(args, '--tools')!.split(',')
    const allowed = valueOf(args, '--allowedTools')!.split(',')
    for (const name of ['TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList', 'TodoWrite']) {
      expect(tools, `${level}의 --tools에 ${name}가 없다`).toContain(name)
      expect(allowed, `${level}의 --allowedTools에 ${name}가 없다`).toContain(name)
    }
  })

  it('전체 허용은 도구를 제한하지 않는다', () => {
    const args = claudeCodePermissionArgs('full')
    expect(args).not.toContain('--tools')
    expect(args).not.toContain('--disallowedTools')
  })
})

describe('claudeCodePermissionArgs — MCP 승인', () => {
  it('세 단계 모두 allowedTools에 MCP 접두사를 넣는다', () => {
    // --permission-mode는 MCP 도구를 자동 승인하지 않는다 (실측 노트 Q22).
    // 빠뜨리면 agent가 issue/memo를 전혀 못 고치는데 실패가 조용하다.
    for (const p of ALL) {
      const allowed = valueOf(claudeCodePermissionArgs(p, ['mcp__onedesk']), '--allowedTools')
      expect(allowed, `${p}에 MCP 접두사가 없다`).not.toBeNull()
      expect(allowed!.split(',')).toContain('mcp__onedesk')
    }
  })

  it('접두사가 없으면 전체 허용에는 allowedTools 자체가 붙지 않는다', () => {
    expect(claudeCodePermissionArgs('full')).not.toContain('--allowedTools')
  })

  it('접두사를 넣어도 ask는 생기지 않는다', () => {
    for (const p of ALL) {
      expect(mentionsAsk(claudeCodePermissionArgs(p, ['mcp__onedesk'])), `${p}에 ask가 있다`).toBe(false)
    }
  })
})

describe('opencodePermissionConfig', () => {
  it.each(ALL)('%s에 ask가 하나도 없다', (level) => {
    // 설계 §7·§382. 헤드리스에서 ask는 곧 무한 대기다.
    const values = Object.values(opencodePermissionConfig(level))
    expect(values).not.toContain('ask')
    expect(values.every((v) => v === 'allow' || v === 'deny')).toBe(true)
  })

  it.each(ALL)('%s가 알려진 키 15개를 전부 명시한다', (level) => {
    // 이름을 대지 않은 키는 repo·전역 설정의 값이 그대로 살아남는다 (설계 §2-1).
    const config = opencodePermissionConfig(level)
    for (const key of OPENCODE_PERMISSION_KEYS) {
      expect(config, `${key}가 빠졌다`).toHaveProperty(key)
    }
  })

  it('키 목록이 실측한 15개다', () => {
    expect([...OPENCODE_PERMISSION_KEYS].sort()).toEqual([
      'bash', 'doom_loop', 'edit', 'external_directory', 'glob', 'grep',
      'list', 'lsp', 'question', 'read', 'skill', 'task', 'todowrite',
      'webfetch', 'websearch'
    ])
  })

  it('읽기 전용은 읽기만 연다', () => {
    const config = opencodePermissionConfig('read_only')
    expect(config['read']).toBe('allow')
    expect(config['grep']).toBe('allow')
    expect(config['edit']).toBe('deny')
    expect(config['bash']).toBe('deny')
    expect(config['*']).toBe('deny')
  })

  it('편집 허용은 edit만 더 연다 — bash는 여전히 막힌다', () => {
    // 전체 설계 §7 "파일 수정 자동 승인, 그 외 차단".
    const config = opencodePermissionConfig('edit')
    expect(config['edit']).toBe('allow')
    expect(config['bash']).toBe('deny')
  })

  it.each(['read_only', 'edit'] as const)('%s도 one-desk MCP 도구는 연다 — "*": "deny"가 모델에게서 지우지 않게 (agent-proposals §8의 6)', (level) => {
    const config = opencodePermissionConfig(level)
    expect(config[`${MCP_SERVER_NAME}_*`]).toBe('allow')
  })

  it.each(['read_only', 'edit'] as const)('%s에서 여는 MCP 키는 one-desk 서버 것뿐이다 — 남의 MCP 서버와 셸은 닫힌 채다', (level) => {
    const config = opencodePermissionConfig(level)
    const opened = Object.entries(config).filter(([, v]) => v === 'allow').map(([k]) => k)
    const known = new Set<string>(OPENCODE_PERMISSION_KEYS)
    expect(opened.filter((k) => !known.has(k))).toEqual([`${MCP_SERVER_NAME}_*`])
    expect(config['*']).toBe('deny')
    expect(config['bash']).toBe('deny')
  })

  it('전체 허용은 전부 연다', () => {
    const config = opencodePermissionConfig('full')
    expect(config['bash']).toBe('allow')
    expect(config['*']).toBe('allow')
    expect(Object.values(config).every((v) => v === 'allow')).toBe(true)
  })

  it('question은 전체 허용에서만 열린다', () => {
    // OpenCode에는 사람에게 되묻는 도구가 따로 있다. 헤드리스에서 열려 있으면
    // 답할 사람 없이 멈춘다 (설계 §3-2).
    expect(opencodePermissionConfig('read_only')['question']).toBe('deny')
    expect(opencodePermissionConfig('edit')['question']).toBe('deny')
    expect(opencodePermissionConfig('full')['question']).toBe('allow')
  })
})

describe('opencodeV2Rules — 2.x의 규칙 목록 (opencode-v2 spec FR-4)', () => {
  const show = (p: Permission) => opencodeV2Rules(p).map((r) => `${r.action} ${r.resource} ${r.effect}`)
  const MCP = `${MCP_SERVER_NAME}_*`

  it('읽기 전용은 전부 막고 읽는 도구와 one-desk MCP만 연다', () => {
    expect(show('read_only')).toEqual([
      '* * deny',
      'read * allow', 'grep * allow', 'glob * allow', 'webfetch * allow', 'websearch * allow',
      `${MCP} * allow`
    ])
  })

  it('편집 허용은 읽기 전용에 edit 하나만 더한다 — 셸은 여전히 없다', () => {
    // 2.x의 edit action은 edit·write 두 도구를 연다(실측). shell·execute·subagent는 첫 규칙의 deny에 남는다.
    expect(show('edit')).toEqual([...show('read_only'), 'edit * allow'])
    for (const action of ['shell', 'execute', 'subagent', 'skill', 'external_directory']) {
      expect(show('edit').some((r) => r.startsWith(`${action} `)), action).toBe(false)
    }
  })

  it('전체 허용은 전부 열고 둘만 뺀다 — --auto에 기대지 않는다 (FR-7, agent-sessions FR-7a)', () => {
    // subagent는 백그라운드라 턴에 매달 수 없고, question은 답할 사람이 없다. **뒤가 이긴다** — deny가 allow 뒤여야 한다
    expect(show('full')).toEqual(['* * allow', 'subagent * deny', 'question * deny'])
  })

  it('읽기 전용·편집 허용에는 그 둘을 따로 적지 않는다 — 첫 규칙이 이미 막는다', () => {
    for (const p of ['read_only', 'edit'] as const) {
      expect(show(p)[0]).toBe('* * deny')
      expect(show(p).some((r) => r.startsWith('subagent') || r.startsWith('question'))).toBe(false)
    }
  })

  it.each(ALL)('%s: ask가 없고 resource는 전부 *다', (p) => {
    // 2.x의 ask는 샌다 — 셸이 명령에서 resource를 못 뽑으면 묻지 않고 실행한다(spec 0-2). resource를 좁힌 deny도 같은 길로 샌다.
    for (const rule of opencodeV2Rules(p)) {
      expect(rule.effect === 'allow' || rule.effect === 'deny', `${p}: ${rule.action}`).toBe(true)
      expect(rule.resource).toBe('*')
    }
  })

  it.each(['read_only', 'edit'] as const)('%s의 첫 규칙이 * deny다 — 뒤가 이기는 목록이라 앞의 것을 전부 덮는다', (p) => {
    expect(opencodeV2Rules(p)[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
  })

  it('MCP 키는 서버 이름에서 만든다 — 리터럴이면 이름을 바꾼 날 조용히 닫힌다', () => {
    const actions = opencodeV2Rules('read_only').map((r) => r.action)
    expect(actions).toContain(`${MCP_SERVER_NAME}_*`)
    expect(actions.filter((a) => a.endsWith('_*'))).toHaveLength(1)
  })
})

describe('opencodeV2Config — 두 자리 (opencode-v2 spec FR-5)', () => {
  it.each(ALL)('%s: 최상위와 agents.build에 같은 목록을 넣는다', (p) => {
    // 프로젝트의 agents.build.permissions는 환경변수의 최상위 규칙 뒤에 붙는다(spec 0-1 — 실측한 구멍).
    // 같은 목록을 agent 자리에도 넣어야 그 뒤에 다시 붙어 덮는다.
    const config = opencodeV2Config(p)
    expect(config.permissions).toEqual(opencodeV2Rules(p))
    expect(config.agents.build.permissions).toEqual(opencodeV2Rules(p))
    expect(Object.keys(config.agents)).toEqual(['build'])
  })

  it('규칙 말고는 아무것도 싣지 않는다 — 환경변수는 agent의 셸 자식에게 물려진다 (FR-12)', () => {
    expect(Object.keys(opencodeV2Config('read_only')).sort()).toEqual(['agents', 'permissions'])
  })
})
