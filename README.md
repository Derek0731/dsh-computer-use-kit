# dsh-computer-use-kit

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS%2014%2B-black.svg)](#)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen.svg)](#)

**DeepSeek Harness (macOS) 原生 Computer Use 一键启用、解包签名修复、悬浮权限引导与后台无感验收工具包。**

> 工程结构说明：本项目属于无服务端依赖的桌面配置与命令行辅助工具，采用单应用目录结构起步，零外部 npm 运行时依赖，开箱即用。

---

## 为什么需要这个工具？

DeepSeek Harness (`0.2.x`) 已内置基于 Swift 6、Accessibility 与 ScreenCaptureKit 的原生 `@deepseek-ai/dsh-cua-bundle` 套件，但在实际桌面环境中直接开启常遇到 **4 个典型阻断**：

1. **解包环境辅助应用签名失效**：安装社区插件将 `app.asar` 解包到 `Contents/Resources/app/` 后，DSH 默认加载解包目录下的 `DSH Computer Use.app`，因其代码签名已损坏而无法通过 macOS 校验；本工具自动动态绑定同级 `app.asar.unpacked` 下经 Apple 公证与 Developer ID 签名的正版副本（跟随 `current.json`，应用版本升级后依然自动适配）。
2. **仅限 PTC 会话模式限制**：官方默认设置 `agentPreset: ptc`，导致用户在默认的 **Standard（标准对话）** 或其他自定义预设会话中无法调用 `cua` 工具；本工具自动解锁 `agentPreset: false`（全会话模式通用），并同时开启 PTC 内存状态持久化（`persistent-in-memory`）。
3. **首次冷启动 5 秒超时与自定义网关截图报错**：将 `connectTimeoutMs` 从 `5000ms` 调整至 `15000ms`，消除首次安装辅助应用副本并完成 Gatekeeper 校验时的 `NATIVE_STARTUP_TIMEOUT`；同时自动扫描 `llm-pi-ai` 自定义网关路由并按需补齐 `defaultInput: [ text, image ]`，解决窗口截图报错 `CUA screenshots require model "..." to declare image input`。
4. **隐私权限查找繁琐与缺乏无干扰自检**：提供一键串联拉起官方原生「辅助功能」与「屏幕录制」悬浮拖拽引导框（自动处理开启屏幕录制时系统重启辅助进程的重连），并提供不抢鼠标、不抢前台焦点的后台闭环真机验收。

![后台非焦点隔离窗口操控与独立截图验收效果](docs/assets/live-verify-demo.png)

---

## 环境要求

- **操作系统**：macOS 14.2 及以上（Apple Silicon `arm64` 或 Intel `x64`）
- **宿主应用**：已安装官方 `DeepSeek Harness.app`（默认 `/Applications/DeepSeek Harness.app`）
- **Node.js**：`>= 22.0.0`（或直接使用 DeepSeek Harness 内置的 Node 24 运行时）
- **可选（仅 `verify` 命令需要）**：Xcode Command Line Tools（用于即时编译临时后台 AppKit 验收窗口）

---

## 30 秒快速开始

克隆仓库后无需安装任何第三方依赖，直接运行一键向导：

```bash
git clone https://github.com/Derek0731/dsh-computer-use-kit.git
cd dsh-computer-use-kit

# 一键备份并开启配置 -> 弹出官方悬浮拖拽授权引导 -> 跑完后台无感点击与截图验收
node src/cli.mjs one-click
```

完成后，如果 `DeepSeek Harness.app` 在配置写入前已处于运行状态，按 `⌘Q` 退出并重开一次即可在任意对话中直接操控桌面应用。

---

## 命令行用法

```bash
node src/cli.mjs <command> [options]
```

| 命令 | 作用 |
| --- | --- |
| `one-click` | 依次执行 `enable` → `grant` → `verify` 全流程 |
| `doctor` | 只读诊断 DSH 安装路径、`app.asar.unpacked` 签名状态、配置档与双项隐私权限 |
| `enable` | 自动创建 SHA-256 备份快照，在目标配置档启用全会话 Computer Use 与自定义视觉路由支持 |
| `grant` | 串联拉起「辅助功能」与「屏幕录制」官方原生悬浮拖拽条，实时检测两项权限就绪 |
| `verify` | 在后台启动 `orderBack` 非焦点测试窗口（不抢鼠标与前台），实测 AX 控件树读取、按钮点击与独立窗口 PNG 截图 |
| `disable` | 仅移除本工具管理的配置片段，保留你的其余全部插件与设置 |
| `rollback` | 从 `~/.dsh/.cua-kit-backups/<profile>/` 最近一次备份完整还原并校验 SHA-256 |

常用参数：
- `--profile <name>`：指定目标配置档（默认 `desktop`）
- `--dsh-home <path>`：指定自定义 `DSH_HOME` 目录（默认 `~/.dsh`）
- `--app <path>`：指定自定义 `DeepSeek Harness.app` 路径
- `--no-vision-routes`：执行 `enable` 时不向自定义 `llm-pi-ai` 路由注入 `defaultInput: [ text, image ]`
- `--screenshot-out <path>`：执行 `verify` 时将实测窗口截图另存为 PNG 文件
- `--json`：输出机器可读的 JSON 结构

---

## 作为 DSH Bundle 直接挂载（可选）

除了使用 CLI，本仓库根目录本身也提供了符合 DeepSeek Harness 规范的 `cordis.patch.yml` Bundle 定义，可直接链接到任意配置档中加载。

---

## 本地测试与验证

```bash
npm run check
npm test
```

---

## 安全与合规说明

- **零二进制分发**：本仓库不包含任何 DeepSeek Harness 应用包或闭源产物，仅生成标准配置补丁并调用本机已安装官方组件的公开协议。
- **尊重系统权限边界**：绝不篡改 macOS `TCC.db` 或绕过系统安全确认，所有隐私权限均通过系统设置由用户本人确认，每次应用访问仍遵循 DeepSeek Harness 原生的会话/长期授权卡片机制。
- **可追溯回退**：每次修改配置前均自动保存原始文件及 SHA-256 清单，随时可通过 `node src/cli.mjs rollback` 无损还原。

## 许可证

[MIT](LICENSE)
