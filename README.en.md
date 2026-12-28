<p align="center">
  <img src="build/icon.png" width="96" alt="GODOT BOX">
</p>

<h1 align="center">GODOT BOX</h1>

<p align="center">
  <b>Make a Godot game in one app: code, art, audio and testing, all done by AI in GDBox</b>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <img alt="Godot" src="https://img.shields.io/badge/Godot-4.x-478cbf">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%2F%20Linux%20from%20source-6b7280">
  <img alt="Built with" src="https://img.shields.io/badge/Electron%20%2B%20Vue%203%20%2B%20TypeScript-42b883">
</p>

<p align="center">
  <a href="https://github.com/ueboxai/gdbox/releases">Download</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="README.md">中文</a>
</p>

---

Writing scripts, building scenes, drawing characters and tiles, making music, sound effects and voice lines, playtesting: in GDBox you ask the AI, with no separate coding assistant, image site or audio tool. The AI edits your Godot project directly, saves generated assets as Godot resources, and runs the game to check its own work.

The app is free and open source, with no account or subscription. You pay model costs directly to the providers you choose.

## What it looks like

> Make an 8-frame run cycle for the hero and hook it up to Player

Generates a transparent sprite sheet and `SpriteFrames`, wires up Player's `AnimatedSprite2D`, then runs the project headless to confirm there are no errors.

> Jumping feels floaty. Fix it, then run it and see how high he jumps

After editing the script, it starts a headless Godot, presses jump on a schedule, records the character's `position.y` over time, and reports the before/after difference in numbers. A verified run can be saved as a replay test and rerun later without model costs.

> Give me loopable music for level 1, plus jump, pickup and hurt sound effects

Music is saved as WAV with the loop points in the file, so Godot loops it on import. Retro sound effects are synthesized locally for free. The AI can't hear, so it measures length, loudness, clipping and loop seams, then asks you to listen.

> /team build a playable Breakout

One model acts as producer and brings in other models to work on scripts, scenes and assets in parallel. Before delivery it must pass `godot_check` and every replay test, then a reviewer that took no part in the build plays it against the bar: it starts, plays, can be won or lost, and can be restarted. If it fails, it goes back for fixes.

## Features

- Generates sprite animations, tilesets (with collision), sound effects, loopable music, voice lines, images and 3D models straight into `res://assets/gen/`
- A per-project style pack (art style, pixel scale, palette, reference images) applied to every sprite and tileset, so characters and levels stay in one style
- `godot_check` imports and runs the project headless and reports script and engine errors; `godot_run` simulates input and records values; `godot_screenshot` captures a frame for the AI. No editor needed
- With the GDBox Link editor addon, the AI can read the nodes you selected and the scene you have open, and run the game in your editor; when the AI edits a scene you have open, the editor reloads it
- `/goal <goal>`: another model reviews the result, and the work continues until the goal is met
- When a tool fails and the AI then fixes it, the fix is saved as a lesson for that project and shown to the AI the next time a similar error appears
- 80+ model providers, including Claude, GPT and DeepSeek; chat also works with local models through Ollama or LM Studio
- MCP server and CLI, so Codex, Claude Code, Cursor and scripts can call GDBox tools too
- Project library, asset library, 3D viewer and notebooks

## Quick start

1. Download `gdbox-<version>-setup.exe` from [Releases](https://github.com/ueboxai/gdbox/releases) and run it (Windows; the Source code archives are not installers)
2. **Settings → Models → Add provider**, enter your API key; pick it under **Default models → Main model** (it must support tool calling)
3. **Settings → Projects**: check that Godot 4 was found (otherwise click Choose… and pick the Godot executable)
4. **Projects → Import**, choose a folder with `project.godot`, double-click to open it (installs the GDBox Link addon)
5. **Sidebar → AI chat**, try "generate an 8-frame run cycle for the hero and hook it up to Player"

## Privacy

- No account, no first-party server; keys are encrypted on your machine and requests go straight to the providers you configure
- Only checks for updates by default; self-builds without an update source make no requests
- With a local model, AI requests never leave your machine

## Platforms

Windows first; macOS / Linux build from source. Godot 4.x.
Editor addon source: [`resources/godot/addons/gdbox_link`](resources/godot/addons/gdbox_link).

## Development

```bash
pnpm install
pnpm dev
pnpm verify:changed   # before committing — only what you changed (~30 s)
pnpm verify           # full gate, CI runs it after push / PR
```

- Working with an AI coding agent: read [AGENTS.md](AGENTS.md) first
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) · [Testing](docs/contributing/testing.md)
- Packaging and releases: [packaging.md](docs/contributing/packaging.md)
- More: [`docs/`](docs/) · [UI design standards](docs/UI-Design-Standards.md) · [SECURITY](SECURITY.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

## License

[Apache-2.0](LICENSE)

Godot is a trademark of the Godot Foundation. This project is not affiliated with the Godot Foundation.
