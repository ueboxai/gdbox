import type { SpeechTerm } from '../../../shared/speechTerms'

/**
 * 预置的 Godot 术语。
 *
 * 收录的标准只有一条：**平常说话不会出现**，收了也不会改坏正常的话。「节点」「场景」「信号」、
 * 单独的 Tween、Area 都是普通词，没收。
 *
 * 语音识别给出来的大小写和空格不用一一列出（`gd script`、`character body 2d` 自动算同一个，见
 * `speechCorrection.ts`）。后面跟着的是听错的写法，只写确定不是正常话的。
 */
const TERMS: ReadonlyArray<[term: string, ...heard: string[]]> = [
  ['GDBox'],
  ['GDScript', 'g d script'],
  ['GDExtension', 'g d extension'],
  ['Node2D', 'node two d'],
  ['Node3D', 'node three d'],
  ['Sprite2D', 'sprite two d'],
  ['Sprite3D', 'sprite three d'],
  ['AnimatedSprite2D', 'animated sprite two d'],
  ['AnimationPlayer'],
  ['AnimationTree'],
  ['Area2D', 'area two d'],
  ['Area3D', 'area three d'],
  ['CharacterBody2D', 'character body two d'],
  ['CharacterBody3D', 'character body three d'],
  ['RigidBody2D', 'rigid body two d'],
  ['RigidBody3D', 'rigid body three d'],
  ['StaticBody2D', 'static body two d'],
  ['StaticBody3D', 'static body three d'],
  ['CollisionShape2D', 'collision shape two d'],
  ['CollisionShape3D', 'collision shape three d'],
  ['RayCast2D', 'ray cast two d'],
  ['RayCast3D', 'ray cast three d'],
  ['Camera2D', 'camera two d'],
  ['Camera3D', 'camera three d'],
  ['MeshInstance3D', 'mesh instance three d'],
  ['GPUParticles2D', 'gpu particles two d'],
  ['GPUParticles3D', 'gpu particles three d'],
  ['NavigationAgent2D', 'navigation agent two d'],
  ['NavigationAgent3D', 'navigation agent three d'],
  ['AudioStreamPlayer'],
  ['TileMapLayer'],
  ['TileMap'],
  ['TileSet'],
  ['CanvasLayer'],
  ['CanvasItem'],
  ['ParallaxBackground'],
  ['WorldEnvironment'],
  ['PackedScene'],
  ['ShaderMaterial'],
  ['StandardMaterial3D', 'standard material three d'],
  ['HBoxContainer', 'h box container'],
  ['VBoxContainer', 'v box container'],
  ['RichTextLabel'],
  ['C#', 'c sharp'],
  ['法线贴图', '发线贴图'],
  ['逆向运动学', '逆向运动血'],
  ['热重载', '热虫载', '热虫再', '热虫在']
]

export const GODOT_TERMS: readonly SpeechTerm[] = TERMS.map(([term, ...heard]) => ({
  term,
  heard
}))
