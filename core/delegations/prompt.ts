import type { DelegationPermission } from '@shared/models'

/**
 * 맡긴 이슈의 첫 지시 (`docs/sdlc/delegated-issues/` spec FR-28). 이슈 본문은 평소의 맥락 조립이 싣는다.
 *
 * "상태는 바꾸지 마세요"는 안내일 뿐이다 — 지키는 것은 이슈 저장소의 가드(`guardDelegated`)다. 브랜치 이름은 앱이 만든 것
 * (`one-desk/<id 앞자리>`)이라 사용자 입력이 섞이지 않는다.
 */
export function delegationPrompt(input: { branch: string; permission: DelegationPermission }): string {
  const commit = input.permission === 'full'
    ? '끝나면 변경을 이 브랜치에 커밋하세요. push하지 마세요.'
    : '커밋은 하지 않아도 됩니다. 사람이 확인한 뒤 커밋합니다.'
  return [
    '이 이슈를 처리해 주세요.',
    '',
    `- 이 작업 디렉토리는 이 이슈만을 위한 git worktree입니다(브랜치 \`${input.branch}\`). 이 폴더 밖의 파일은 고치지 마세요.`,
    `- ${commit}`,
    '- 이슈의 상태는 바꾸지 마세요. 사람이 확인한 뒤 닫습니다.',
    '- 정보가 모자라 진행할 수 없으면 추측하지 말고 물어보세요.',
    '- 마지막에 무엇을 바꿨고 어떻게 확인했는지 짧게 적어 주세요.'
  ].join('\n')
}
