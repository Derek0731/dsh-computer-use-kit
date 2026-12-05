# 产品需求简报：dsh-computer-use-kit

## 1. 目标用户与真实问题
macOS 上的 DeepSeek Harness（DSH）桌面端虽然内置了实验性的 `@deepseek-ai/dsh-cua-bundle`（Computer Use），但社区与进阶用户在实际开启时普遍卡在四道门槛：
1. **解包环境签名失效**：使用社区补丁（把 `app.asar` 解包到 `Contents/Resources/app/`）后，DSH 默认读取解包目录下的 `DSH Computer Use.app`，因其签名被破坏而被 macOS 拒绝启动；同级 `app.asar.unpacked` 中的官方公证副本未被自动选用。
2. **会话模式限制**：官方默认仅在 `ptc` 会话挂载 `cua` 工具，用户在默认的 `Standard` 标准对话或其他自定义预设中无法操控电脑。
3. **首次启动 5 秒超时与视觉模态拦截**：首次把辅助应用拷贝到 `~/Library/Application Support/DeepSeek Harness/Computer Use/` 并完成 Gatekeeper 校验易超过默认 `5000ms`；且自定义 `llm-pi-ai` 多模态网关路由未声明 `defaultInput: [ text, image ]` 时，窗口截图会被直接拒绝。
4. **隐私授权与验证繁琐**：用户需手动在系统设置两处隐私面板查找应用，且缺乏不抢鼠标、不干扰前台窗口的端到端自检手段。

## 2. 最小范围与不做什么
- **包含范围**：
  - 零外部运行时依赖的 Node.js CLI（`doctor` / `enable` / `disable` / `grant` / `verify` / `rollback` / `one-click`）与可挂载的 DSH Bundle `cordis.patch.yml`。
  - 修改前自动创建带 SHA-256 清单的快照并支持一键无损回退。
  - 仅调用官方 `dsh-cua-native` 公开协议拉起原生拖拽授权引导，以及用后台非焦点 AppKit 测试窗口做闭环验收。
- **明确不做**：
  - 不分发或重打包 DeepSeek Harness 官方二进制与私有源码。
  - 不绕过、篡改 macOS TCC 权限数据库或代点系统安全授权弹窗。
  - 不读取、上传或硬编码任何用户凭据、会话记录或私有网关地址。

## 3. 可测试的验收条件
1. 对空白、标准 YAML 及 DSH `config-editor` 生成的 flow-map `cordis.patch.yml` 执行启用、重复启用（幂等）、停用与 `rollback` 回退，原注释与无关配置零丢失，SHA-256 校验完全一致。
2. 在 macOS 真机上 `dsh-cua doctor` 能准确识别 `app.asar.unpacked` 官方公证辅助应用及其签名状态。
3. 授予辅助功能与屏幕录制权限后，`dsh-cua verify` 在不移动系统鼠标、不抢前台焦点的前提下，完成测试窗口 AX 树读取、后台按钮点击计数 `0 -> 1` 及独立窗口 PNG 截图。
