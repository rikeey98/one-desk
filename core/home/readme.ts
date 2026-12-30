import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { parseWslPath } from '@shared/wslPath'

const READ_BYTES = 8 * 1024
const MAX_CHARS = 300
/** 끊긴 네트워크 드라이브의 repo 하나가 홈의 첫 지시를 붙잡지 않게 한다 */
const GIVE_UP_MS = 300

/** 그림·배지·HTML·구분선은 그 repo가 무엇인지 말하지 않는다 */
const NOISE = /^(\[?!\[|<|---|===|\*\*\*|>\s*\[!)/

/** README의 첫 제목과 첫 문단 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-11). 읽을 것이 없으면 null */
export function readmeLead(markdown: string): string | null {
  let heading: string | null = null
  const paragraph: string[] = []
  let fenced = false
  for (const raw of markdown.replace(/<!--[\s\S]*?(-->|$)/g, '').split(/\r?\n/)) {
    const text = raw.trim()
    if (/^(```|~~~)/.test(text)) {
      if (paragraph.length > 0) break
      fenced = !fenced
      continue
    }
    if (fenced) continue
    if (text === '' || NOISE.test(text)) {
      if (paragraph.length > 0) break
      continue
    }
    const title = /^#{1,6}\s+(.+?)\s*#*$/.exec(text)
    if (title) {
      if (paragraph.length > 0) break
      heading ??= title[1]!
      continue
    }
    paragraph.push(text)
  }
  const lead = [heading, paragraph.join(' ')].filter((part) => part).join(' — ')
  if (lead === '') return null
  return lead.length > MAX_CHARS ? `${lead.slice(0, MAX_CHARS)}…` : lead
}

/**
 * repo 루트의 README 첫머리. **WSL repo는 읽지 않는다** — `\\wsl$` 읽기가 꺼진 VM을 깨운다. 심링크도 읽지 않는다: repo 밖의 파일이 지시에
 * 실린다. 없거나 못 읽거나 늦으면 null이고 까닭을 말하지 않는다: 있으면 좋은 단서일 뿐이고, 이것 때문에 대화가 실패하면 안 된다.
 */
export async function readRepoLead(repoPath: string, giveUpMs = GIVE_UP_MS): Promise<string | null> {
  if (parseWslPath(repoPath)) return null
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), giveUpMs) })
  try {
    // 늦은 읽기는 버려질 뿐 스스로 끝나며 파일을 닫는다
    return await Promise.race([readLead(join(repoPath, 'README.md')).catch(() => null), late])
  } finally { clearTimeout(timer) }
}

async function readLead(path: string): Promise<string | null> {
  if (!(await lstat(path)).isFile()) return null
  const file = await open(path, 'r')
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(READ_BYTES), 0, READ_BYTES, 0)
    return readmeLead(buffer.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, ''))
  } finally { await file.close() }
}
