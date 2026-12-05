#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { connectNativeHelper, runGuidedPermissionFlow } from './native-client.mjs'
import {
  backupProfileFiles,
  CUA_BUNDLE_NAME,
  restoreLatestBackup,
  transformCordisPatch,
  transformProfileManifest,
} from './patcher.mjs'
import { findDshAppBundle, resolveDshHome, resolveNotarizedHelperExecutable, resolveProfileDir } from './paths.mjs'
import { runBackgroundSmokeTest } from './verifier.mjs'

const HELP_TEXT = `
dsh-computer-use-kit (dsh-cua) — DeepSeek Harness macOS Computer Use 一键工具包

用法:
  dsh-cua <command> [options]

命令:
  one-click   备份并开启 Computer Use + 启动官方悬浮权限引导 + 后台无感验收
  doctor      只读诊断 DSH 安装路径、辅助应用签名、配置档与 macOS 隐私权限状态
  enable      备份配置并为指定配置档开启全会话 Computer Use 与自定义视觉路由支持
  grant       串联弹出「辅助功能」与「屏幕录制」官方悬浮拖拽引导框
  verify      在不抢占鼠标与前台焦点的情况下实测辅助功能点击与独立窗口截图
  disable     移除本工具写入的 Computer Use 配置项（保留用户其他配置）
  rollback    从最近一次 SHA-256 备份快照完整恢复 package.json 与 cordis.patch.yml

选项:
  --profile <name>         目标 DSH 配置档名称（默认: desktop）
  --dsh-home <path>        自定义 DSH_HOME 目录（默认: ~/.dsh）
  --app <path>             自定义 DeepSeek Harness.app 路径
  --no-vision-routes       enable 时不自动向自定义 llm-pi-ai 路由注入 defaultInput
  --screenshot-out <path>  verify 时保存实测窗口 PNG 截图的路径
  --json                   输出机器可读的 JSON 结果
  -h, --help               显示帮助信息
`.trim()

function verifyCodesign(bundlePath) {
  const res = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundlePath], { encoding: 'utf8' })
  return {
    valid: res.status === 0,
    detail: (res.stderr || res.stdout || '').trim(),
  }
}

async function cmdDoctor(opts) {
  const dshHome = resolveDshHome(opts.dshHome)
  const profileDir = resolveProfileDir(opts.profile, opts.dshHome)
  const appBundle = findDshAppBundle(opts.app)
  const helper = resolveNotarizedHelperExecutable(opts.app)

  const report = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    dshHome,
    profile: opts.profile,
    profileExists: existsSync(join(profileDir, 'package.json')),
    dshAppBundle: appBundle,
    notarizedHelper: helper
      ? {
          ...helper,
          codesign: verifyCodesign(helper.helperAppBundle),
        }
      : null,
    bundleEnabledInProfile: false,
    permissions: null,
  }

  if (report.profileExists) {
    const pkg = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    report.bundleEnabledInProfile = Boolean(pkg?.dsh?.profile?.bundles?.includes(CUA_BUNDLE_NAME))
  }

  if (helper && process.platform === 'darwin') {
    try {
      const client = await connectNativeHelper(helper.executablePath)
      try {
        const caps = await client.request('getCapabilities')
        report.permissions = caps.permissions
        report.sessionLocked = caps.sessionLocked
      } finally {
        client.close()
      }
    } catch (err) {
      report.helperError = err.message
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
    return report
  }

  console.log('=== DeepSeek Harness · Computer Use 环境诊断 ===')
  console.log(`• 系统平台      : ${report.platform} (${report.arch}) · Node ${report.nodeVersion}`)
  console.log(`• DSH 应用包    : ${report.dshAppBundle ?? '未找到'}`)
  console.log(`• 官方辅助应用  : ${report.notarizedHelper ? '已定位 app.asar.unpacked 正版副本' : '未找到'}`)
  if (report.notarizedHelper) {
    console.log(`• 代码签名校验  : ${report.notarizedHelper.codesign.valid ? '通过 (Developer ID / Notarized)' : `失败 (${report.notarizedHelper.codesign.detail})`}`)
  }
  console.log(`• 目标配置档    : ${profileDir} (${report.profileExists ? '存在' : '不存在'})`)
  console.log(`• Bundle 已启用 : ${report.bundleEnabledInProfile ? '是' : '否'}`)
  if (report.permissions) {
    console.log(`• 辅助功能权限  : ${report.permissions.accessibility ? '已授权' : '未授权'}`)
    console.log(`• 屏幕录制权限  : ${report.permissions.screenRecording ? '已授权' : '未授权'}`)
  } else if (report.helperError) {
    console.log(`• 辅助进程状态  : ${report.helperError}`)
  }
  return report
}

async function cmdEnable(opts, enable = true) {
  const dshHome = resolveDshHome(opts.dshHome)
  const profileDir = resolveProfileDir(opts.profile, opts.dshHome)
  const pkgPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')

  if (!existsSync(pkgPath)) {
    throw new Error(`找不到配置档清单: ${pkgPath}（请先启动一次 DeepSeek Harness 或检查 --profile 参数）`)
  }

  const backupRoot = join(dshHome, '.cua-kit-backups', opts.profile)
  const backup = await backupProfileFiles(profileDir, backupRoot)

  const pkgRaw = await readFile(pkgPath, 'utf8')
  const pkgResult = transformProfileManifest(pkgRaw, { enable })

  const patchRaw = existsSync(patchPath) ? await readFile(patchPath, 'utf8') : '[]\n'
  const patchResult = transformCordisPatch(patchRaw, {
    enable,
    patchVisionRoutes: opts.visionRoutes,
  })

  await mkdir(profileDir, { recursive: true })
  await writeFile(pkgPath, pkgResult.content, { mode: 0o600 })
  await chmod(pkgPath, 0o600)
  await writeFile(patchPath, patchResult.content, { mode: 0o600 })
  await chmod(patchPath, 0o600)

  const summary = {
    action: enable ? 'enable' : 'disable',
    profileDir,
    backupDir: backup.backupDir,
    manifestChanged: pkgResult.changed,
    patchChanged: patchResult.changed,
    patchedVisionRoutes: patchResult.patchedRoutes,
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(enable ? '✓ 已启用 DeepSeek Harness Computer Use 增强配置' : '✓ 已移除 Computer Use 增强配置')
    console.log(`  • 备份快照 : ${summary.backupDir}`)
    if (summary.patchedVisionRoutes.length > 0) {
      console.log(`  • 视觉路由 : 已为 [${summary.patchedVisionRoutes.join(', ')}] 补齐 defaultInput: [ text, image ]`)
    }
    if (enable) {
      console.log('  • 提示     : 若 DeepSeek Harness 正在运行，请按 ⌘Q 退出重开一次以加载新配置。')
    }
  }
  return summary
}

async function cmdGrant(opts) {
  const helper = resolveNotarizedHelperExecutable(opts.app)
  if (!helper) {
    throw new Error('未找到 app.asar.unpacked 下的 DSH Computer Use.app，请确认已安装 macOS 版 DeepSeek Harness。')
  }

  const status = await runGuidedPermissionFlow(helper.executablePath, {
    onProgress(ev) {
      if (opts.json) return
      if (ev.stage === 'initial') {
        console.log(`当前权限状态: 辅助功能=${ev.status.accessibility ? '已开启' : '未开启'}, 屏幕录制=${ev.status.screenRecording ? '已开启' : '未开启'}`)
      } else if (ev.stage === 'prompting') {
        console.log(`→ 已打开系统设置与官方悬浮拖拽条，请将 DSH Computer Use.app 拖入列表以开启【${ev.label}】...`)
      } else if (ev.stage === 'granted') {
        console.log(`✓ 【${ev.label}】已授权！`)
      }
    },
  })

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2))
  } else if (status.accessibility && status.screenRecording) {
    console.log('✓ 辅助功能与屏幕录制双权限均已就绪！')
  } else {
    console.log('! 权限尚未全部开启，可随时重新运行 dsh-cua grant 继续。')
  }
  return status
}

async function cmdVerify(opts) {
  const helper = resolveNotarizedHelperExecutable(opts.app)
  if (!helper) {
    throw new Error('未找到 app.asar.unpacked 下的 DSH Computer Use.app。')
  }
  if (!opts.json) {
    console.log('正在后台创建非焦点隔离测试窗口（不抢占鼠标与前台窗口）...')
  }
  const result = await runBackgroundSmokeTest(helper.executablePath, {
    screenshotOutPath: opts.screenshotOut,
  })
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log('✓ 真实桌面操控闭环验收通过！')
    console.log(`  • 窗口标题 : ${result.windowTitle}`)
    console.log(`  • 后台点击 : dispatched=${result.invokeDispatched}（计数按钮已由 0 递增为 1）`)
    console.log(`  • 窗口截图 : ${result.screenshot.width}×${result.screenshot.height} (${result.screenshot.mimeType})${result.screenshot.savedPath ? ` -> ${result.screenshot.savedPath}` : ''}`)
  }
  return result
}

async function cmdRollback(opts) {
  const dshHome = resolveDshHome(opts.dshHome)
  const profileDir = resolveProfileDir(opts.profile, opts.dshHome)
  const backupRoot = join(dshHome, '.cua-kit-backups', opts.profile)
  const restored = await restoreLatestBackup(profileDir, backupRoot)
  if (opts.json) {
    console.log(JSON.stringify(restored, null, 2))
  } else {
    console.log(`✓ 已从备份快照恢复并校验 SHA-256: ${restored.backupDir}`)
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string', default: 'desktop' },
      'dsh-home': { type: 'string' },
      app: { type: 'string' },
      'no-vision-routes': { type: 'boolean', default: false },
      'screenshot-out': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  const command = positionals[0]
  if (values.help || !command) {
    console.log(HELP_TEXT)
    process.exit(0)
  }

  const opts = {
    profile: values.profile,
    dshHome: values['dsh-home'],
    app: values.app,
    visionRoutes: !values['no-vision-routes'],
    screenshotOut: values['screenshot-out'],
    json: values.json,
  }

  switch (command) {
    case 'doctor':
      await cmdDoctor(opts)
      break
    case 'enable':
      await cmdEnable(opts, true)
      break
    case 'disable':
      await cmdEnable(opts, false)
      break
    case 'grant':
      await cmdGrant(opts)
      break
    case 'verify':
      await cmdVerify(opts)
      break
    case 'rollback':
      await cmdRollback(opts)
      break
    case 'one-click': {
      await cmdEnable(opts, true)
      const status = await cmdGrant(opts)
      if (status.accessibility && status.screenRecording) {
        await cmdVerify(opts)
      }
      break
    }
    default:
      console.error(`未知命令: ${command}\n\n${HELP_TEXT}`)
      process.exit(1)
  }
}

main().catch((err) => {
  console.error(`✗ 执行失败: ${err.message}`)
  process.exit(1)
})
