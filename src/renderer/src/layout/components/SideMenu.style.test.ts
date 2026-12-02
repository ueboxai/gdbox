import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/layout/components/SideMenu.vue'),
  'utf8'
)

describe('SideMenu surface', () => {
  it('uses a subtle vertical gradient derived from semantic surface colors', () => {
    expect(source).toMatch(
      /linear-gradient\(\s*to bottom,\s*var\(--color-bg-page\) 0%,\s*color-mix\(in srgb, var\(--color-bg-page\) 33\.333%, var\(--color-bg-sunken\)\) 100%/s
    )
  })

  it('renders new-chat and search as plain sidebar rows, not filled blocks', () => {
    expect(source).toMatch(
      /\.sidebar-action\s*\{[^}]*height:\s*var\(--sidebar-row-height\);[^}]*background:\s*transparent;/s
    )
  })
})
