import { describe, it, expect } from 'vitest'
import { homeConversationSettled } from './settle'
import type { ProposalStatus, Run, RunStatus, TaskProposal } from '@shared/models'

const turn = (id: string, status: RunStatus = 'succeeded', needsAnswer = false) =>
  ({ id, status, needsAnswer, startedAt: status === 'pending' ? null : 1 }) as Run
const task = (runId: string, status: ProposalStatus) => ({ runId, status }) as TaskProposal

describe('제안에 다 답한 홈 대화 (docs/sdlc/home-dispatch/ dispatch FR-19)', () => {
  it.each<[string, Run[], TaskProposal[], boolean]>([
    ['다 답했다', [turn('a')], [task('a', 'accepted'), task('a', 'declined')], true],
    ['하나가 기다린다', [turn('a')], [task('a', 'accepted'), task('a', 'pending')], false],
    ['앞 턴의 제안이 기다린다', [turn('a'), turn('b')], [task('a', 'pending'), task('b', 'accepted')], false],
    ['제안이 없던 대화', [turn('a')], [], false],
    ['제안 뒤에 물은 답은 아직 읽지 않았다', [turn('a'), turn('b')], [task('a', 'accepted')], false],
    ['턴이 아직 돈다', [turn('a', 'running')], [task('a', 'accepted')], false],
    ['이어 보낸 턴이 기다린다', [turn('a'), turn('b', 'pending')], [task('a', 'accepted')], false],
    ['답변을 기다린다', [turn('a', 'succeeded', true)], [task('a', 'accepted')], false],
    ['턴이 실패했다', [turn('a', 'failed')], [task('a', 'accepted')], false],
    ['턴이 없다', [], [task('a', 'accepted')], false]
  ])('%s', (_name, turns, tasks, expected) => {
    expect(homeConversationSettled(turns, tasks)).toBe(expected)
  })
})
