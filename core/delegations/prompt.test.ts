import { describe, it, expect } from 'vitest'
import { delegationPrompt } from './prompt'

describe('delegationPrompt (delegated-issues FR-28)', () => {
  it('편집 허용이면 커밋을 시키지 않는다 — 셸이 없어 커밋할 수 없다', () => {
    expect(delegationPrompt({ branch: 'one-desk/1a2b3c4d', permission: 'edit' })).toBe([
      '이 이슈를 처리해 주세요.',
      '',
      '- 이 작업 디렉토리는 이 이슈만을 위한 git worktree입니다(브랜치 `one-desk/1a2b3c4d`). 이 폴더 밖의 파일은 고치지 마세요.',
      '- 커밋은 하지 않아도 됩니다. 사람이 확인한 뒤 커밋합니다.',
      '- 이슈의 상태는 바꾸지 마세요. 사람이 확인한 뒤 닫습니다.',
      '- 정보가 모자라 진행할 수 없으면 추측하지 말고 물어보세요.',
      '- 마지막에 무엇을 바꿨고 어떻게 확인했는지 짧게 적어 주세요.'
    ].join('\n'))
  })

  it('전체 허용이면 그 브랜치에 커밋하되 push하지 말라고 한다', () => {
    const prompt = delegationPrompt({ branch: 'one-desk/1a2b3c4d', permission: 'full' })
    expect(prompt).toContain('- 끝나면 변경을 이 브랜치에 커밋하세요. push하지 마세요.')
    expect(prompt).not.toContain('커밋은 하지 않아도 됩니다')
  })

  it('슬래시로 시작하지 않는다 — claude가 커맨드로 읽지 않게', () => {
    expect(delegationPrompt({ branch: 'x', permission: 'edit' }).startsWith('/')).toBe(false)
  })
})
