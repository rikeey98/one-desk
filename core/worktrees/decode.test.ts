import { describe, it, expect } from 'vitest'
import { decodeOutput, labelOfCodePage, parseChcp, trimLeadingContinuation } from './decode'

/** "한글"의 CP949 바이트 */
const HANGUL_CP949 = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])
const NL = Buffer.from([0x0a])

describe('decodeOutput (delegated-issues FR-15)', () => {
  it('UTF-8 줄은 그대로 읽는다', () => {
    expect(decodeOutput(Buffer.from('노드 한글\nsecond', 'utf8'), 'euc-kr')).toBe('노드 한글\nsecond')
  })

  it('UTF-8로 못 읽는 줄은 콘솔 코드 페이지로 읽는다', () => {
    expect(decodeOutput(HANGUL_CP949, 'euc-kr')).toBe('한글')
  })

  it('둘이 섞인 흐름을 줄마다 따로 읽는다 — cmd의 글과 node의 글이 한 흐름에 온다', () => {
    const bytes = Buffer.concat([Buffer.from('노드 한글', 'utf8'), NL, HANGUL_CP949, NL, Buffer.from('pnpm ok', 'utf8')])
    expect(decodeOutput(bytes, 'euc-kr')).toBe('노드 한글\n한글\npnpm ok')
  })

  it('코드 페이지를 몰라도 던지지 않는다 — 글자가 깨질 뿐이다', () => {
    expect(() => decodeOutput(HANGUL_CP949, null)).not.toThrow()
    expect(decodeOutput(Buffer.from('ok', 'utf8'), null)).toBe('ok')
  })

  it('런타임이 모르는 인코딩 이름도 던지지 않는다', () => {
    expect(() => decodeOutput(HANGUL_CP949, 'no-such-encoding')).not.toThrow()
  })

  it('빈 출력은 빈 글이다', () => {
    expect(decodeOutput(Buffer.alloc(0), 'euc-kr')).toBe('')
  })
})

describe('trimLeadingContinuation', () => {
  it('여러 바이트 글자의 가운데서 잘린 앞을 버린다 — 첫 줄이 통째로 다른 인코딩으로 읽히지 않게', () => {
    const full = Buffer.from('한글 abc', 'utf8')
    // "한"(3바이트)의 둘째 바이트부터
    const cutInside = full.subarray(1)
    expect(decodeOutput(trimLeadingContinuation(cutInside), 'euc-kr')).toBe('글 abc')
  })

  it('글자 경계에서 시작하면 그대로다', () => {
    const bytes = Buffer.from('한글', 'utf8')
    expect(trimLeadingContinuation(bytes)).toEqual(bytes)
  })
})

describe('콘솔 코드 페이지', () => {
  it('번호를 TextDecoder의 이름으로 옮긴다', () => {
    expect(labelOfCodePage(949)).toBe('euc-kr')
    expect(labelOfCodePage(932)).toBe('shift_jis')
    expect(labelOfCodePage(65001)).toBeNull()
    expect(labelOfCodePage(12345)).toBeNull()
  })

  it('chcp의 글은 로캘을 타므로 끝의 수만 읽는다', () => {
    expect(parseChcp('활성 코드 페이지: 949\r\n')).toBe(949)
    expect(parseChcp('Active code page: 437')).toBe(437)
    expect(parseChcp('Aktive Codepage: 850.')).toBe(850)
    expect(parseChcp('')).toBeNull()
  })
})
