import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { Socket } from 'node:net'
import { userInfo } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * Connect to the official `dsh-cua-native` per-user Unix domain socket daemon
 * using its documented protocol v1 handshake.
 */
export async function connectNativeHelper(helperExecutablePath, { startupTimeoutMs = 15000 } = {}) {
  const resolvedHelper = await realpath(helperExecutablePath)
  const runtimeKey = createHash('sha256').update(await readFile(resolvedHelper)).digest('hex')
  const runtimeDir = `/tmp/dsh-cua-${userInfo().uid}`
  await mkdir(runtimeDir, { mode: 0o700 }).catch(() => {})

  await new Promise((resolve, reject) => {
    const proc = spawn(resolvedHelper, [
      '--ensure-shared',
      '--runtime-key', runtimeKey,
      '--runtime-directory', runtimeDir,
      '--startup-timeout-ms', String(startupTimeoutMs),
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    proc.stdout.on('data', d => { stdout += d })
    proc.stderr.on('data', d => { stderr += d })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`dsh-cua-native startup failed (exit ${code}): ${stderr || stdout}`))
    })
  })

  const sockPath = `${runtimeDir}/${runtimeKey}.sock`
  const sock = new Socket()
  let buf = ''
  let seq = 0
  const pending = new Map()

  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (msg.type === 'ready' && pending.has('__hello__')) {
        pending.get('__hello__').resolve(msg)
        pending.delete('__hello__')
      } else if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(`${msg.error.code}: ${msg.error.message}`))
        else entry.resolve(msg.result)
      }
    }
  })

  sock.on('close', () => {
    for (const [, entry] of pending) {
      entry.reject(new Error('NATIVE_EOF: Helper restarted or closed the connection'))
    }
    pending.clear()
  })

  const ready = await new Promise((resolve, reject) => {
    pending.set('__hello__', { resolve, reject })
    sock.once('error', reject)
    sock.connect(sockPath, () => {
      sock.write(JSON.stringify({
        type: 'hello',
        protocol: 1,
        runtimeKey,
        config: {
          maxRequestBytes: 1048576,
          maxResponseBytes: 33554432,
          axTimeoutMs: 3000,
          textEventIntervalMs: 0.25,
          maxClickHoldMs: 5000,
          screenshotTimeoutMs: 5000,
          timeoutMs: 30000,
          graceMs: 3000,
        },
      }) + '\n')
    })
  })

  return {
    ready,
    runtimeKey,
    request(method, params = {}) {
      const id = `kit-${++seq}`
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        sock.write(JSON.stringify({ id, method, params }) + '\n')
      })
    },
    close() {
      sock.end()
    },
  }
}

/**
 * Sequentially open the official native drag-and-drop permission guide for
 * Accessibility and Screen Recording, resilient to macOS restarting the helper
 * when Screen Recording is toggled on.
 */
export async function runGuidedPermissionFlow(helperExecutablePath, { timeoutMs = 300_000, onProgress = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs

  const queryStatus = async () => {
    const client = await connectNativeHelper(helperExecutablePath)
    try {
      return await client.request('permissionStatus')
    } finally {
      client.close()
    }
  }

  let status = await queryStatus()
  onProgress({ stage: 'initial', status })

  for (const item of [
    { key: 'accessibility', label: '辅助功能 (Accessibility)' },
    { key: 'screenRecording', label: '屏幕录制 (Screen Recording)' },
  ]) {
    if (status[item.key]) continue
    onProgress({ stage: 'prompting', permission: item.key, label: item.label })

    let guideClient = await connectNativeHelper(helperExecutablePath)
    try {
      await guideClient.request('requestPermission', {
        permission: item.key,
        instruction: `将 {application} 拖入上方列表以允许${item.key === 'accessibility' ? '辅助功能' : '屏幕录制'}`,
        backLabel: '返回',
        finderLabel: '在 Finder 中显示',
        unavailableMessage: '找不到此应用。请重新启用 Computer Use 后重试',
        settingsMessage: `请手动打开系统设置 > 隐私与安全性 > ${item.key === 'accessibility' ? '辅助功能' : '屏幕录制'}`,
        pollIntervalMs: 1000,
      })

      while (!status[item.key] && Date.now() < deadline) {
        await delay(1000)
        try {
          status = await guideClient.request('permissionStatus')
        } catch {
          // macOS restarts the helper process when Screen Recording is granted; reconnect cleanly!
          await delay(600)
          guideClient = await connectNativeHelper(helperExecutablePath)
          status = await guideClient.request('permissionStatus')
        }
      }
    } finally {
      guideClient.close()
    }

    if (status[item.key]) {
      onProgress({ stage: 'granted', permission: item.key, label: item.label })
    }
  }

  return status
}
