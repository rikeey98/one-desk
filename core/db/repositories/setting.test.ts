import { describe, it, expect, beforeEach } from 'vitest'
import { makeTestDb } from './testing'
import { eq } from 'drizzle-orm'
import { appSetting } from '../schema'
import {
  createSettingRepository, CONCURRENCY_LIMIT_KEY, DEFAULT_CONCURRENCY_LIMIT,
  GLOBAL_ROOTS_CLAUDE_KEY, GLOBAL_ROOTS_OPENCODE_KEY
} from './setting'
import type { Database } from '../open'

const HOME = '/tmp/fake-home'

describe('SettingRepository', () => {
  let db: Database
  let settings: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db = makeTestDb()
    settings = createSettingRepository(db, HOME)
  })

  /** 검증을 우회해 망가진 값을 직접 심는다. */
  function poke(value: string) {
    db.insert(appSetting).values({ key: CONCURRENCY_LIMIT_KEY, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
  }

  it('저장된 값이 없으면 기본값이다', () => {
    expect(settings.concurrencyLimit()).toBe(DEFAULT_CONCURRENCY_LIMIT)
  })

  it('저장하면 그 값을 읽는다', () => {
    settings.setConcurrencyLimit(5)
    expect(settings.concurrencyLimit()).toBe(5)
    expect(createSettingRepository(db, HOME).concurrencyLimit()).toBe(5)
  })

  it('두 번 저장해도 행이 하나다', () => {
    settings.setConcurrencyLimit(2)
    settings.setConcurrencyLimit(4)
    expect(db.select().from(appSetting).all()).toHaveLength(1)
    expect(settings.concurrencyLimit()).toBe(4)
  })

  it('망가진 값이 저장돼 있으면 기본값으로 떨어진다', () => {
    // Number()는 빈 문자열을 0으로, 쓰레기를 NaN으로 조용히 흘린다.
    for (const bad of ['', '   ', 'abc', '0', '-1', '2.5', 'NaN', 'Infinity']) {
      poke(bad)
      expect(settings.concurrencyLimit()).toBe(DEFAULT_CONCURRENCY_LIMIT)
    }
  })

  it('1 미만이거나 정수가 아니면 저장을 거부한다', () => {
    for (const bad of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => settings.setConcurrencyLimit(bad)).toThrow(/1 이상의 정수/)
    }
    expect(settings.concurrencyLimit()).toBe(DEFAULT_CONCURRENCY_LIMIT)
  })
})

describe('글로벌 asset 경로', () => {
  let db2: Database
  let settings2: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db2 = makeTestDb()
    settings2 = createSettingRepository(db2, HOME)
  })

  it('저장한 적 없으면 홈 기준 기본값을 준다', () => {
    // core는 홈을 스스로 알지 않는다 — 인자로 받은 값으로만 기본값을 만든다.
    expect(settings2.globalRoots()).toEqual({
      claude: [`${HOME}/.claude/skills`, `${HOME}/.claude/agents`],
      opencode: [`${HOME}/.config/opencode/agent`]
    })
  })

  it('저장하면 그대로 돌려준다', () => {
    settings2.setGlobalRoots({ claude: ['/a', '/b'], opencode: ['/c'] })
    expect(settings2.globalRoots()).toEqual({ claude: ['/a', '/b'], opencode: ['/c'] })
  })

  it('빈 목록을 저장하면 기본값으로 돌아간다', () => {
    // 다 지웠을 때 아무것도 안 훑는 것보다 기본값으로 복귀하는 편이 낫다 —
    // 실수로 지운 사람이 앱을 못 쓰게 되지 않는다.
    settings2.setGlobalRoots({ claude: [], opencode: [] })
    expect(settings2.globalRoots().claude).toEqual([
      `${HOME}/.claude/skills`, `${HOME}/.claude/agents`
    ])
  })

  it('빈 줄과 앞뒤 공백을 버린다', () => {
    settings2.setGlobalRoots({ claude: ['  /a  ', '', '   ', '/b'], opencode: ['/c'] })
    expect(settings2.globalRoots().claude).toEqual(['/a', '/b'])
  })

  it('줄바꿈으로 구분해 저장한다', () => {
    settings2.setGlobalRoots({ claude: ['/a', '/b'], opencode: ['/c'] })
    const row = db2.select().from(appSetting)
      .where(eq(appSetting.key, GLOBAL_ROOTS_CLAUDE_KEY)).get()
    expect(row?.value).toBe('/a\n/b')
    const row2 = db2.select().from(appSetting)
      .where(eq(appSetting.key, GLOBAL_ROOTS_OPENCODE_KEY)).get()
    expect(row2?.value).toBe('/c')
  })
})

describe('SettingRepository — CLI 기본 경로 (agent-path-default FR-2)', () => {
  let db3: Database
  let settings3: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db3 = makeTestDb()
    settings3 = createSettingRepository(db3, HOME)
  })

  it('저장된 값이 없으면 둘 다 null이다 — PATH에서 찾는다', () => {
    expect(settings3.agentPaths()).toEqual({ claude: null, opencode: null })
  })

  it('저장하면 다듬은 값을 돌려주고, 새 저장소에서도 읽힌다', () => {
    expect(settings3.setAgentPaths({ claude: '  /bin/claude.exe ', opencode: '/bin/opencode.exe' }))
      .toEqual({ claude: '/bin/claude.exe', opencode: '/bin/opencode.exe' })
    expect(createSettingRepository(db3, HOME).agentPaths())
      .toEqual({ claude: '/bin/claude.exe', opencode: '/bin/opencode.exe' })
  })

  it('비우면(공백뿐 포함) 다시 null이다', () => {
    settings3.setAgentPaths({ claude: '/bin/claude.exe', opencode: '/bin/opencode.exe' })
    expect(settings3.setAgentPaths({ claude: '   ', opencode: '' })).toEqual({ claude: null, opencode: null })
  })

  it('WSL 글로벌 skill 경로 — 기본 ~/.claude/skills, Linux 경로 여러 줄, 비우면 기본값 (wsl-support FR-27)', () => {
    expect(settings3.wslGlobalRoots()).toEqual(['~/.claude/skills'])
    expect(settings3.setWslGlobalRoots([' /opt/skills ', '', '~/.claude/skills'])).toEqual(['/opt/skills', '~/.claude/skills'])
    expect(createSettingRepository(db3, HOME).wslGlobalRoots()).toEqual(['/opt/skills', '~/.claude/skills'])
    expect(settings3.setWslGlobalRoots([])).toEqual(['~/.claude/skills'])
    // Windows 글로벌 경로는 건드리지 않는다
    expect(settings3.globalRoots().claude).toEqual([`${HOME}/.claude/skills`, `${HOME}/.claude/agents`])
  })

  it('WSL claude 경로는 따로다 — agents.path.claude.wsl, 비면 null (wsl-support FR-12)', () => {
    expect(settings3.wslClaudePath()).toBeNull()
    expect(settings3.setWslClaudePath('  /home/me/.local/bin/claude ')).toBe('/home/me/.local/bin/claude')
    expect(createSettingRepository(db3, HOME).wslClaudePath()).toBe('/home/me/.local/bin/claude')
    expect(settings3.setWslClaudePath('  ')).toBeNull()
    // Windows 경로 둘은 건드리지 않는다
    expect(settings3.agentPaths()).toEqual({ claude: null, opencode: null })
  })

  it('둘을 함께 덮는다 — 한쪽만 비우면 그쪽만 null이다', () => {
    settings3.setAgentPaths({ claude: '/a', opencode: '/b' })
    expect(settings3.setAgentPaths({ claude: '/a', opencode: '' })).toEqual({ claude: '/a', opencode: null })
  })
})

describe('SettingRepository — 터미널 셸 (docs/sdlc/code-editor/terminal-spec.md FR-11)', () => {
  let db4: Database
  let settings4: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db4 = makeTestDb()
    settings4 = createSettingRepository(db4, HOME)
  })

  it('저장된 값이 없으면 null이다 — 기본 셸을 쓴다', () => {
    expect(settings4.terminalShell()).toBeNull()
  })

  it('저장하면 다듬은 값을 돌려주고, 새 저장소에서도 읽힌다', () => {
    expect(settings4.setTerminalShell('  C:\Git\bin\bash.exe ')).toBe('C:\Git\bin\bash.exe')
    expect(createSettingRepository(db4, HOME).terminalShell()).toBe('C:\Git\bin\bash.exe')
  })

  it('비우거나(공백뿐 포함) null을 넘기면 다시 기본값이다', () => {
    settings4.setTerminalShell('/bin/zsh')
    expect(settings4.setTerminalShell('   ')).toBeNull()
    settings4.setTerminalShell('/bin/zsh')
    expect(settings4.setTerminalShell(null)).toBeNull()
  })
})


describe('SettingRepository — 맡긴 이슈의 모델 (docs/sdlc/delegated-issues/ FR-32)', () => {
  let db5: Database
  let settings5: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db5 = makeTestDb()
    settings5 = createSettingRepository(db5, HOME)
  })

  it('정하지 않았으면 null이다 — 그동안 아무것도 꺼내지 않는다', () => {
    expect(settings5.delegationModel()).toBeNull()
  })

  it('셋을 한 번에 쓰고 다듬어 읽는다 — 새 저장소에서도 읽힌다', () => {
    expect(settings5.setDelegationModel({ agentKind: 'opencode', model: '  inhouse/free ', effort: ' high ' }))
      .toEqual({ agentKind: 'opencode', model: 'inhouse/free', effort: 'high' })
    expect(createSettingRepository(db5, HOME).delegationModel())
      .toEqual({ agentKind: 'opencode', model: 'inhouse/free', effort: 'high' })
  })

  it('effort는 비울 수 있다 — null로 읽힌다', () => {
    expect(settings5.setDelegationModel({ agentKind: 'claude-code', model: 'haiku', effort: null }))
      .toEqual({ agentKind: 'claude-code', model: 'haiku', effort: null })
    expect(settings5.setDelegationModel({ agentKind: 'claude-code', model: 'haiku', effort: '  ' })?.effort).toBeNull()
  })

  it('모델은 비울 수 없다 — CLI의 기본 모델로 조용히 돌지 않게. 앞의 값은 그대로다', () => {
    settings5.setDelegationModel({ agentKind: 'claude-code', model: 'haiku', effort: null })

    expect(() => settings5.setDelegationModel({ agentKind: 'claude-code', model: '   ', effort: null }))
      .toThrow('맡긴 이슈에 쓸 모델을 정해야 합니다')
    expect(settings5.delegationModel()?.model).toBe('haiku')
  })

  it('홈 대화의 모델은 정하지 않으면 자동 모델을 따르고, 정하면 그것이다. 서로의 값을 건드리지 않는다 (home-dispatch FR-9)', () => {
    const free = { agentKind: 'opencode' as const, model: 'inhouse/free', effort: null }
    const sonnet = { agentKind: 'claude-code' as const, model: 'sonnet', effort: 'low' }
    expect(settings5.homeModel()).toEqual({ saved: null, effective: null })
    settings5.setDelegationModel(free)
    expect(settings5.homeModel()).toEqual({ saved: null, effective: free })
    expect(settings5.setHomeModel(sonnet)).toEqual({ saved: sonnet, effective: sonnet })
    expect(settings5.delegationModel()).toEqual(free)
    expect(() => settings5.setHomeModel({ ...sonnet, model: ' ' })).toThrow('홈 대화에 쓸 모델을 정해야 합니다')
    expect(settings5.setHomeModel(null)).toEqual({ saved: null, effective: free })
  })

  it('모르는 agent는 받지 않는다', () => {
    expect(() => settings5.setDelegationModel({ agentKind: 'gpt' as never, model: 'x', effort: null }))
      .toThrow('알 수 없는 agent입니다')
  })

  it('null을 넘기면 지운다 — effort까지', () => {
    settings5.setDelegationModel({ agentKind: 'opencode', model: 'a/b', effort: 'high' })

    expect(settings5.setDelegationModel(null)).toBeNull()
    // 다시 정하면 지난 effort가 되살아나지 않는다
    expect(settings5.setDelegationModel({ agentKind: 'opencode', model: 'a/b', effort: null })?.effort).toBeNull()
  })

  it('앞 설정을 바꾸면 덮는다 — 부분 갱신이 아니다', () => {
    settings5.setDelegationModel({ agentKind: 'opencode', model: 'a/b', effort: 'high' })

    expect(settings5.setDelegationModel({ agentKind: 'claude-code', model: 'haiku', effort: null }))
      .toEqual({ agentKind: 'claude-code', model: 'haiku', effort: null })
  })
})

describe('SettingRepository — 인박스 요약의 agent와 모델 (docs/sdlc/inbox-summary/ FR-17·18)', () => {
  let db6: Database
  let settings6: ReturnType<typeof createSettingRepository>

  beforeEach(() => {
    db6 = makeTestDb()
    settings6 = createSettingRepository(db6, HOME)
  })

  it('정하지 않았으면 대화의 agent 그대로이고 claude는 기본 모델이다', () => {
    expect(settings6.summarySettings()).toEqual({ agent: 'same', claudeModel: 'haiku', opencodeModel: '' })
  })

  it('셋을 한 번에 쓰고 다듬어 읽는다 — 새 저장소에서도 읽힌다', () => {
    expect(settings6.setSummarySettings({ agent: 'opencode', claudeModel: ' sonnet ', opencodeModel: '  inhouse/free ' }))
      .toEqual({ agent: 'opencode', claudeModel: 'sonnet', opencodeModel: 'inhouse/free' })
    expect(createSettingRepository(db6, HOME).summarySettings())
      .toEqual({ agent: 'opencode', claudeModel: 'sonnet', opencodeModel: 'inhouse/free' })
  })

  it('claude 모델은 앱 탭의 "요약 모델"과 같은 값이다 — 어느 쪽에서 써도 다른 쪽이 읽는다', () => {
    settings6.setSummaryModel('opus')
    expect(settings6.summarySettings().claudeModel).toBe('opus')
    settings6.setSummarySettings({ agent: 'same', claudeModel: '', opencodeModel: '' })
    expect(settings6.summaryModel()).toBe('haiku')
  })

  it('모르는 agent는 쓰지 못하고, 저장된 값이 망가졌으면 대화의 agent 그대로로 읽는다', () => {
    expect(() => settings6.setSummarySettings({ agent: 'gemini' as never, claudeModel: 'haiku', opencodeModel: '' }))
      .toThrow('알 수 없는 요약 agent입니다')
    db6.insert(appSetting).values({ key: 'summary.agent', value: 'gemini' }).run()
    expect(settings6.summarySettings().agent).toBe('same')
  })
})
