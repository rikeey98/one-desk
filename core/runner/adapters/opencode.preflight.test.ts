import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { opencodeAdapter } from './opencode'

describe('opencodeAdapter.preflight', () => {
  it('명시 경로가 실행 불가면 거부한다', async () => {
    const result = await opencodeAdapter.preflight('/없는/경로/opencode')
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('/없는/경로/opencode')
  })

  it('.cmd 설치본을 거부하고 대안을 안내한다', async () => {
    // .cmd는 shell 없이 spawn하면 EINVAL이고, shell을 켜면 취소가 자식에 닿지 않는다.
    const dir = mkdtempSync(join(tmpdir(), 'od-pre-'))
    const shim = join(dir, 'opencode.cmd')
    writeFileSync(shim, '')
    chmodSync(shim, 0o755)
    try {
      const result = await opencodeAdapter.preflight(shim)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('opencode.exe')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('npm 전역 설치의 opencode.cmd는 그것이 부르는 opencode.exe로 풀어 쓴다 — 명시 경로든 PATH 탐색이든', async () => {
    // `npm i -g opencode-ai`는 `<prefix>\opencode.cmd`를 만들고, postinstall이 진짜 바이너리를
    // `<prefix>\node_modules\opencode-ai\bin\opencode.exe`에 둔다(1.18.30 패키지 확인). 껍데기를 거부만
    // 하면 그 설치로는 자동으로도, 손으로 넣어도 실행할 길이 없었다(2026-10-02 보고).
    const dir = mkdtempSync(join(tmpdir(), 'od-pre-'))
    const shim = join(dir, 'opencode.cmd')
    const exe = join(dir, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe')
    writeFileSync(shim, '@ECHO off\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*\r\n')
    mkdirSync(join(dir, 'node_modules', 'opencode-ai', 'bin'), { recursive: true })
    writeFileSync(exe, '')
    chmodSync(shim, 0o755)
    chmodSync(exe, 0o755)
    const versionGate = async () => ({ rejected: null, dialect: 'v1' as const })
    try {
      await expect(opencodeAdapter.preflight(shim, { versionGate })).resolves.toEqual({ ok: true, executable: exe, dialect: 'v1' })
      const found = await opencodeAdapter.preflight(null, {
        platform: 'win32', env: { PATH: dir, PATHEXT: '.EXE;.CMD' }, versionGate
      })
      if (process.platform === 'win32') expect(found).toEqual({ ok: true, executable: exe, dialect: 'v1' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('실행 가능한 명시 경로를 그대로 쓴다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'od-pre-'))
    const bin = join(dir, 'opencode')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    try {
      const result = await opencodeAdapter.preflight(bin)
      expect(result).toEqual({ ok: true, executable: bin, dialect: 'v1' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
