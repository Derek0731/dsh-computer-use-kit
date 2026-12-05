import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Resolve the active DSH home directory (`$DSH_HOME` or `~/.dsh`).
 */
export function resolveDshHome(customHome) {
  if (customHome) return resolve(customHome)
  if (process.env.DSH_HOME) return resolve(process.env.DSH_HOME)
  return join(homedir(), '.dsh')
}

/**
 * Resolve the target DSH profile directory (`desktop` by default).
 */
export function resolveProfileDir(profile = 'desktop', customHome) {
  return join(resolveDshHome(customHome), 'profiles', profile)
}

/**
 * Locate the installed `DeepSeek Harness.app` bundle on macOS.
 */
export function findDshAppBundle(customAppPath) {
  const candidates = [
    customAppPath,
    process.env.DSH_APP_PATH,
    '/Applications/DeepSeek Harness.app',
    join(homedir(), 'Applications', 'DeepSeek Harness.app'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    const resolved = resolve(candidate)
    if (existsSync(join(resolved, 'Contents', 'Resources'))) {
      return resolved
    }
  }
  return null
}

/**
 * Locate the notarized `DSH Computer Use.app` executable inside `app.asar.unpacked`,
 * avoiding signature corruption when `app.asar` has been unpacked to `app/`.
 */
export function resolveNotarizedHelperExecutable(customAppPath, arch = process.arch) {
  const appBundle = findDshAppBundle(customAppPath)
  if (!appBundle) return null

  const binDir = join(
    appBundle,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh-experimental-cua-macos',
    'native',
    'bin',
    `darwin-${arch}`,
  )
  const receiptFile = join(binDir, 'current.json')
  if (!existsSync(receiptFile)) return null

  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'))
  if (!receipt?.bundle || !/^[a-f0-9]{64}$/.test(receipt.bundle)) return null

  const appPath = join(binDir, receipt.bundle, 'DSH Computer Use.app')
  const executablePath = join(appPath, 'Contents', 'MacOS', 'dsh-cua-native')
  if (!existsSync(executablePath)) return null

  return {
    dshAppBundle: appBundle,
    helperAppBundle: appPath,
    executablePath,
    bundleDigest: receipt.bundle,
  }
}
