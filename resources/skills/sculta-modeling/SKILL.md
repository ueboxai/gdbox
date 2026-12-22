---
name: sculta-modeling
description: Models and revises parametric static meshes with the built-in Sculta engine and puts them into a Godot 4 project as glb with a wrapper scene for collision. Use when the user asks for hard-surface props, mechanical parts, doors, windows, grilles or modular building pieces, or says things like 做一个机械零件、建个模型、给格栅开孔、把之前的门加宽、做一套模块化墙体、预览模型、把模型放进 Godot. Do not use for organic shapes, characters, or a model that must match a reference picture (ai-3d-asset-production), for sculpting, rigging or animation, for editing a mesh that was not made here, or when the user asks for Blender.
---

# Sculta 参数化建模（Godot）

## Quick Start

```
sculta_model(action="build", name, code, base_revision=0)   建模，回四视图和实际尺寸
  ↓ 用户看过、尺寸对
import_to_project(files=[model_path], destination="res://models")
  ↓
res://models/<name>.tscn 包装场景：碰撞在这一层加
  ↓
godot_check + godot_screenshot
```

用户只要看模型，建完就停，不要自己放进工程。

## Workflow

1. **定尺寸和结构。** 用途、长宽高、孔的数量和直径、材质分区。要和角色或已有关卡配合的（门、台阶、
   墙体模块），先读场景里现有的尺寸再定，不要凭感觉。
2. **看有没有旧模型。** 用户说「之前的」「刚才那个」，先 `sculta_model(action="list")`，再 `action="read"`
   读源码、`pivot` 和 `revision`。工程里没有时用 `local=true` 找「文档」里的。
3. **建模。** `action="build"` 传完整源码。新模型 `base_revision=0`；修改传刚读到的 `revision`，
   没要求改的部分和材质名原样保留。提示版本冲突就重新读，不要覆盖别人的修改。
4. **核对。** 对着四视图和几何报告看尺寸、孔数、零件有没有连上，说出实际看到的。对话里已经有能转着看的
   预览，不用另开查看器。符合要求就结束建模。
5. **放进工程。** 把回执里的 `model_path` 交给 `import_to_project`，放到 `res://models`。
   - 第一次放：不带 `overwrite`。提示同名已存在，说明工程里已有别的文件，换个模型名重建，不要覆盖它。
   - 更新已放过的：带 `overwrite=true`。路径不变，引用它的场景会自动用上新网格；GLB 旁边的 `.import`
     会保留，用户在导入设置里改过的东西还在。
6. **写包装场景。** 关卡里用 `res://models/<name>.tscn`，不直接用 GLB：根节点 Node3D，下面实例化 GLB，
   要挡人就加 StaticBody3D 和 CollisionShape3D。模板见下面「Godot 侧」。已有包装场景就只改尺寸变了的部分。
7. **在 Godot 里验收。** `godot_check` 无报错后，把包装场景放进它要去的关卡，`godot_screenshot` 看尺寸、
   朝向、落地。改过尺寸的，用 `grep_local_files` 在 `**/*.tscn` 里搜 `res://models/<name>`，
   每个用到它的场景都检查一遍有没有穿插或留缝。

## Godot 侧

源码是厘米、Z 向上，进 Godot 后是米、Y 向上，引擎已经换算好，包装场景**不要再缩放或旋转来修正单位和朝上**。
轴的对应：源码的 X 是 Godot 的 X，源码的 Z 是 Godot 的 Y，源码的 Y 是 Godot 的 -Z。
源码里朝 -Y 的一面，在 Godot 里朝 +Z。

碰撞盒尺寸直接用回执的 `size_m`。`pivot="base"` 时原点在底面中心，碰撞盒往上抬半个高度：

```
[gd_scene format=3]

[ext_resource type="PackedScene" path="res://models/Crate.glb" id="1_model"]

[sub_resource type="BoxShape3D" id="box"]
size = Vector3(1, 0.8, 0.6)

[node name="Crate" type="Node3D"]

[node name="Model" parent="." instance=ExtResource("1_model")]

[node name="Body" type="StaticBody3D" parent="."]

[node name="Shape" type="CollisionShape3D" parent="Body"]
position = Vector3(0, 0.4, 0)
shape = SubResource("box")
```

- `ext_resource` 只写 `path`，不写 uid。
- 门框、拱门这类要让人穿过去的，用几个盒子拼出实心部分，不要用一个大盒子把洞堵上。
- 会动的部分（门扇、转轮、抽屉）单独建一个模型，原点建在转轴上并给 `pivot="origin"`，
  在 Godot 里转节点就行。

## 源码怎么写

默认厘米，基本体以自身中心为原点。公开命名的零件最后合成一个网格。中间件和辅助几何的名字以 `_` 开头：
`all = add(_body, _knob)`。不加 `_` 的 body 和 knob 会再导出一遍，和 all 重叠，`build` 会退回。
没有循环语句；列表推导式只能有一个 `for`，两个方向的阵列先列出坐标：`[box(6,6,200,at=p) for p in pts]`。
每一行都要赋值给一个名字，单独写一个表达式会报错。
材质名用英文，明确、唯一、改版时不变。最后 `unwrap()`。不加载文件，不引用外部路径。

- `box(X 宽, Y 深, Z 厚)`；`cyl(半径, 高度, 分段数)`。**圆柱第一个参数是半径**：`cyl(1.5,12,32)`
  切出的孔直径 3 厘米，也就是 30 毫米。
- 常用操作：add、cut、intersect、extrude2d、revolve、tube、move、rot、scale、mirror、array、smooth。
- 通孔的刀具要比板厚长，两头都穿出去，避免共面布尔。
- 一排长槽沿 X 排列时，槽的长边放 Y 方向，槽宽必须小于中心间距，否则相邻的孔会连成一个。
- 多种颜色用同一个实体上的面材质，先给整体再选面，不要叠薄片。

7 个长槽、4 个安装孔的面板（`range` 左闭右开）：

```text
w = 100
d = 50
t = 6
mounts = [(-w/2+6,-d/2+6,0),(-w/2+6,d/2-6,0),(w/2-6,-d/2+6,0),(w/2-6,d/2-6,0)]
plate = box(w,d,t) | bevel("all",1,3)
  | cut(cyl(2,t+6,24),at=mounts)
  | cut([box(4,30,t+6,at=(i*10,0,0)) | bevel("vertical",1.8,5) for i in range(-3,4)])
  | mat("Steel",color=(0.25,0.33,0.4),metallic=0.75,roughness=0.35)
  | mat("Paint",color=(0.16,0.42,0.72),metallic=0.2,roughness=0.4,faces="top")
  | unwrap()
```

单块平板上独立通孔的总数看报告里的 `g`，这个例子是 11。`g` 偏小时，先查孔距、刀具长度和离边缘的距离。

## Constraints

- 回答尺寸时以 `read` 返回的源码为准：先看 `units`，再认参数含义，最后换算一次。没核对过的尺寸不要写。
- 模型源文件在工程的 `.gdbox/sculta/` 里，不要手改里面的 GLB 和清单，改尺寸走 `sculta_model`。
- 进了工程的 GLB 不手改，也不碰 `.godot/`。
- 只做静态网格，没有骨骼和动画。

## Failure Handling

- **`read` 返回 `rebuild: true`**：文件被改动过。以磁盘上的源码为准重新 build，旧预览不能拿来验收。
- **几何检查失败**：按报错改源码，减小倒角，或把一次大布尔拆成几步。不要为了通过去掉用户要的结构。
- **连续两次修正没有进展就停**，说明差在哪、已保存到哪个版本，让用户决定。
- **Godot 里尺寸不对**：先看包装场景里有没有多余的 `scale`，再看是不是忘了带 `overwrite=true`。
- **做不出来的形状**：有机造型、角色、照图还原，改用技能 `ai-3d-asset-production`。
