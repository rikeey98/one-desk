import { afterEach, describe, expect, it } from 'vitest'
import { clampSidebarWidth, readSidebarWidth, writeSidebarWidth } from './sidebarWidth'

afterEach(() => { localStorage.clear() })

describe('사이드바 폭 (docs/sdlc/sidebar-switcher/ FR-8·9)', () => {
  it.each([
    [350, 1440, 350], [100, 1440, 220], [900, 1440, 475], [900, 1920, 480], [400, 1000, 330], [400, 500, 220]
  ])('%i을 창 %i에서 %i로 자른다', (px, windowPx, expected) => {
    expect(clampSidebarWidth(px, windowPx)).toBe(expected)
  })

  it('기억한 값을 돌려주고, 없거나 깨졌으면 null이며, 범위 밖이면 자른다', () => {
    expect(readSidebarWidth()).toBeNull()
    writeSidebarWidth(340)
    expect(readSidebarWidth()).toBe(340)
    localStorage.setItem('one-desk.sidebar.width', '깨짐')
    expect(readSidebarWidth()).toBeNull()
    localStorage.setItem('one-desk.sidebar.width', '9999')
    expect(readSidebarWidth()).toBe(480)
    writeSidebarWidth(null)
    expect(readSidebarWidth()).toBeNull()
  })
})
