import { spawn } from 'node:child_process'
import { TextDecoder } from 'node:util'

/**
 * 준비 명령의 출력을 글자로 읽는다 (`docs/sdlc/delegated-issues/` spec FR-15, plan 0단계 실측).
 *
 * **줄마다 따로 읽는다.** 한국어 Windows의 cmd는 제 글("…은(는) 내부 또는 외부 명령…")을 콘솔 코드 페이지(CP949)로 찍고, 같은
 * 흐름의 node·pnpm은 UTF-8로 찍는다. 통째로 UTF-8로 읽으면 가장 흔한 실패("명령을 찾을 수 없다")가 깨진 글자로 보인다.
 * 줄을 UTF-8로 엄격하게 읽고, 깨지면 그 줄만 `fallback`으로 읽는다.
 */
export function decodeOutput(bytes: Buffer, fallback: string | null): string {
  const strict = new TextDecoder('utf-8', { fatal: true })
  const loose = decoderOf(fallback)
  const lines: string[] = []
  let start = 0
  for (let i = 0; i <= bytes.length; i++) {
    if (i !== bytes.length && bytes[i] !== 0x0a) continue
    const line = bytes.subarray(start, i)
    start = i + 1
    try {
      lines.push(strict.decode(line))
    } catch {
      lines.push(loose.decode(line))
    }
  }
  return lines.join('\n')
}

function decoderOf(label: string | null): TextDecoder {
  if (label !== null) {
    try { return new TextDecoder(label) } catch { /* 이 런타임이 모르는 이름이다 — UTF-8로 읽는다 */ }
  }
  return new TextDecoder('utf-8')
}

/**
 * 끝부분만 남긴 바이트의 앞을 다듬는다 — 여러 바이트 글자의 가운데서 잘렸으면 그 꼬리를 버린다. 버리지 않으면 첫 줄이 엄격한 읽기에서
 * 깨져 줄 전체가 `fallback`으로 읽힌다.
 */
export function trimLeadingContinuation(bytes: Buffer): Buffer {
  let skip = 0
  while (skip < 3 && skip < bytes.length && (bytes[skip]! & 0xc0) === 0x80) skip++
  return bytes.subarray(skip)
}

/** Windows 코드 페이지 번호 → `TextDecoder`가 아는 이름. UTF-8(65001)과 모르는 번호는 null */
const CODE_PAGES: Record<number, string> = {
  437: 'windows-1252', 850: 'windows-1252', 866: 'ibm866', 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr',
  950: 'big5', 1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254',
  1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258'
}

export function labelOfCodePage(codePage: number): string | null {
  return CODE_PAGES[codePage] ?? null
}

/** `chcp`의 출력에서 번호를 읽는다 — 글은 로캘을 타므로 끝의 수만 본다(`활성 코드 페이지: 949`) */
export function parseChcp(output: string): number | null {
  const found = /(\d+)\D*$/.exec(output.trim())
  return found ? Number(found[1]) : null
}

let consoleLabel: Promise<string | null> | null = null

/**
 * 이 장비의 콘솔 코드 페이지 — Windows에서만 묻고, 한 번 읽어 기억한다. 못 읽으면 null(UTF-8로만 읽는다 — 글자가 깨질 뿐 판정은
 * 종료 코드라 맞다).
 */
export function consoleEncoding(platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== 'win32') return Promise.resolve(null)
  consoleLabel ??= new Promise<string | null>((resolve) => {
    let out = ''
    let done = false
    const finish = (label: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(label)
    }
    const timer = setTimeout(() => finish(null), 5_000)
    try {
      const child = spawn('chcp', { shell: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('latin1') })
      child.on('error', () => finish(null))
      child.on('close', () => {
        const codePage = parseChcp(out)
        finish(codePage === null ? null : labelOfCodePage(codePage))
      })
    } catch {
      finish(null)
    }
  })
  return consoleLabel
}
