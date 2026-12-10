// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { adaptForMobile, isLandscape, setSetting, touchScript } from './mobile'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function project(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'playtest-mobile-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'project.godot'), text)
  return dir
}

describe('project.godot 设置', () => {
  it('已有的键改值，没有的加在那一节末尾，没有那一节就新建', () => {
    const text = '[application]\n\nconfig/name="A"\n\n[rendering]\n\nfoo=1\n'
    expect(setSetting(text, 'rendering', 'foo', '2')).toContain('foo=2')
    expect(setSetting(text, 'rendering', 'bar', 'true')).toBe(
      '[application]\n\nconfig/name="A"\n\n[rendering]\n\nfoo=1\nbar=true\n'
    )
    expect(setSetting(text, 'autoload', 'X', '"*res://x.gd"')).toMatch(
      /\n\[autoload\]\n\nX="\*res:\/\/x\.gd"\n$/
    )
  })

  it('保留 Windows 换行', () => {
    expect(setSetting('[a]\r\n\r\nx=1\r\n', 'a', 'y', '2')).toBe('[a]\r\n\r\nx=1\r\ny=2\r\n')
  })

  it('视口宽大于高算横屏；没写按 Godot 默认的 1152×648', () => {
    expect(isLandscape('[application]\n')).toBe(true)
    expect(
      isLandscape('[display]\n\nwindow/size/viewport_width=720\nwindow/size/viewport_height=1280\n')
    ).toBe(false)
  })
})

describe('手机适配', () => {
  it('打开手机纹理格式，加上触屏按键的自动加载脚本', async () => {
    const dir = project('[application]\n\nconfig/name="A"\n')
    expect(await adaptForMobile(dir, { touchControls: true })).toEqual({
      touchControls: true,
      landscape: true
    })
    const text = readFileSync(join(dir, 'project.godot'), 'utf8')
    expect(text).toContain('textures/vram_compression/import_etc2_astc=true')
    expect(text).toContain('GDBoxTouch="*res://addons/gdbox_web/touch_controls.gd"')
    const script = readFileSync(join(dir, 'addons/gdbox_web/touch_controls.gd'), 'utf8')
    expect(script).toContain('const CONFIG = {"touchControls":true,"landscape":true}')
    expect(script).toContain('OS.has_feature("web_android")')
  })

  it('关掉触屏按键、竖屏游戏：脚本照样加（全屏按钮），配置里两项都关', async () => {
    const dir = project(
      '[display]\n\nwindow/size/viewport_width=720\nwindow/size/viewport_height=1280\n'
    )
    expect(await adaptForMobile(dir, { touchControls: false })).toEqual({
      touchControls: false,
      landscape: false
    })
    const text = readFileSync(join(dir, 'project.godot'), 'utf8')
    expect(text).toContain('import_etc2_astc=true')
    expect(text).toContain('[autoload]')
    const script = readFileSync(join(dir, 'addons/gdbox_web/touch_controls.gd'), 'utf8')
    expect(script).toContain('const CONFIG = {"touchControls":false,"landscape":false}')
    expect(script).toContain('document.fullscreenEnabled')
  })

  it('脚本用 tab 缩进（GDScript 不许混用）', () => {
    const script = touchScript({ touchControls: true, landscape: true })
    expect(script.split('\n').some((line) => /^ +\S/.test(line))).toBe(false)
  })
})

describe('导出副本里关掉 GDBox Link', () => {
  it('从启用的编辑器插件里去掉 gdbox_link，别的插件留着', async () => {
    const { withoutLinkPlugin } = await import('./mobile')
    expect(
      withoutLinkPlugin(
        '[editor_plugins]\n\nenabled=PackedStringArray("res://addons/gdbox_link/plugin.cfg", "res://addons/other/plugin.cfg")\n'
      )
    ).toBe('[editor_plugins]\n\nenabled=PackedStringArray("res://addons/other/plugin.cfg")\n')
  })
})
