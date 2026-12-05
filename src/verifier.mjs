import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { connectNativeHelper } from './native-client.mjs'

const SWIFT_FIXTURE_SOURCE = `
import AppKit
import Foundation

@main
struct FixtureApp {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let window = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 420, height: 220),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "DSH CUA 隔离验收窗口"
        window.isReleasedWhenClosed = false

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 220))
        let label = NSTextField(labelWithString: "状态：等待 CUA 后台触发")
        label.font = NSFont.systemFont(ofSize: 16, weight: .semibold)
        label.frame = NSRect(x: 32, y: 130, width: 356, height: 32)

        final class Handler: NSObject {
            var count = 0
            let label: NSTextField
            weak var button: NSButton?
            init(label: NSTextField) { self.label = label }
            @objc func tap() {
                count += 1
                label.stringValue = "状态：CUA 已成功点击 \\(count) 次"
                button?.title = "点击计数: \\(count)"
            }
        }
        let handler = Handler(label: label)
        let button = NSButton(title: "点击计数: 0", target: handler, action: #selector(Handler.tap))
        button.bezelStyle = .rounded
        button.frame = NSRect(x: 32, y: 64, width: 180, height: 40)
        handler.button = button

        container.addSubview(label)
        container.addSubview(button)
        window.contentView = container
        // Keep the fixture behind user windows without stealing focus or moving the system pointer.
        window.orderBack(nil)

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            FileHandle.standardOutput.write(Data("FIXTURE_READY:\\(ProcessInfo.processInfo.processIdentifier)\\n".utf8))
        }
        withExtendedLifetime(handler) {
            app.run()
        }
    }
}
`

const KEEP_PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'sRGB', 'pHYs', 'IDAT', 'IEND'])

/**
 * Strip ancillary PNG metadata chunks (such as macOS ScreenCaptureKit `iCCP`
 * monitor profile `mmod` serial tags and `eXIf` blocks) before saving to disk.
 */
export function stripPngAncillaryChunks(pngBuffer) {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_SIG)) {
    return pngBuffer
  }
  const parts = [PNG_SIG]
  let offset = 8
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset)
    const total = 12 + length
    if (offset + total > pngBuffer.length) break
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii')
    if (KEEP_PNG_CHUNKS.has(type)) {
      parts.push(pngBuffer.subarray(offset, offset + total))
    }
    offset += total
  }
  return Buffer.concat(parts)
}

function execChecked(cmd, args) {
  return new Promise((resolvePromise, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    p.stderr.on('data', d => { stderr += d })
    p.on('close', code => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${cmd} exited ${code}: ${stderr.trim()}`))
    })
  })
}

/**
 * Compile an ephemeral background AppKit fixture and verify AX observation,
 * background button invocation, and ScreenCaptureKit window capture without
 * stealing focus or moving the user's physical mouse cursor.
 */
export async function runBackgroundSmokeTest(helperExecutablePath, { screenshotOutPath } = {}) {
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-cua-smoke-'))
  let fixtureProc
  let client

  try {
    const appBundle = join(workDir, 'DSHCuaFixture.app')
    const macosDir = join(appBundle, 'Contents', 'MacOS')
    await execChecked('/bin/mkdir', ['-p', macosDir])
    await writeFile(join(appBundle, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>fixture</string>
  <key>CFBundleIdentifier</key><string>oss.dsh-computer-use-kit.fixture</string>
  <key>CFBundleName</key><string>DSHCuaFixture</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`)

    const srcPath = join(workDir, 'main.swift')
    await writeFile(srcPath, SWIFT_FIXTURE_SOURCE)
    await execChecked('/usr/bin/xcrun', ['swiftc', '-parse-as-library', srcPath, '-o', join(macosDir, 'fixture')])

    fixtureProc = spawn(join(macosDir, 'fixture'), [], { stdio: ['ignore', 'pipe', 'pipe'] })
    const fixturePid = await new Promise((resolvePid, reject) => {
      let out = ''
      const timer = setTimeout(() => reject(new Error('Background fixture did not become ready within 10s')), 10000)
      fixtureProc.stdout.on('data', d => {
        out += d.toString('utf8')
        const m = out.match(/FIXTURE_READY:(\d+)/)
        if (m) {
          clearTimeout(timer)
          resolvePid(Number(m[1]))
        }
      })
    })

    client = await connectNativeHelper(helperExecutablePath)
    const caps = await client.request('getCapabilities')
    if (!caps.permissions?.accessibility || !caps.permissions?.screenRecording) {
      throw new Error(
        `Missing macOS permissions (accessibility=${caps.permissions?.accessibility}, screenRecording=${caps.permissions?.screenRecording}). Run 'dsh-cua grant' first.`,
      )
    }

    const appSel = await client.request('getApp', { selector: String(fixturePid) })
    const wins = await client.request('listWindows', { appHandle: appSel.appHandle })
    const win = wins.find(w => w.title.includes('DSH CUA')) || wins[0]
    if (!win) throw new Error('Fixture window not enumerated by listWindows')

    const before = await client.request('getState', {
      appHandle: appSel.appHandle,
      windowId: win.windowId,
      maxElements: 5000,
      maxDepth: 50,
    })
    const btn = before.elements.find(e => (e.title || '').includes('点击计数: 0'))
    if (!btn) throw new Error(`Target button not found in AX tree:\n${before.tree}`)

    const invokeResult = await client.request('invoke', {
      appHandle: appSel.appHandle,
      snapshotId: before.snapshotId,
      elementId: btn.elementId,
    })

    const after = await client.request('getState', {
      appHandle: appSel.appHandle,
      windowId: win.windowId,
      maxElements: 5000,
      maxDepth: 50,
    })
    if (!after.tree.includes('点击计数: 1')) {
      throw new Error(`Expected button title to increment after invoke, got:\n${after.tree}`)
    }

    const shot = await client.request('screenshot', {
      appHandle: appSel.appHandle,
      windowId: win.windowId,
    })

    let savedPath = null
    if (screenshotOutPath) {
      savedPath = resolve(screenshotOutPath)
      const cleanPng = stripPngAncillaryChunks(Buffer.from(shot.data, 'base64'))
      await writeFile(savedPath, cleanPng)
    }

    return {
      ok: true,
      permissions: caps.permissions,
      windowTitle: win.title,
      invokeDispatched: invokeResult.dispatched,
      screenshot: {
        width: shot.pixelWidth,
        height: shot.pixelHeight,
        mimeType: shot.mimeType,
        savedPath,
      },
    }
  } finally {
    client?.close()
    if (fixtureProc) fixtureProc.kill('SIGTERM')
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
