import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CUA_BUNDLE_NAME = '@deepseek-ai/dsh-cua-bundle'
export const MARKER_BEGIN = '# >>> dsh-computer-use-kit begin >>>'
export const MARKER_END = '# <<< dsh-computer-use-kit end <<<'

const MANAGED_BLOCK = `${MARKER_BEGIN}
- id: ptc-runtime
  name: "@deepseek-ai/dsh-ptc-runtime-node"
  config:
    executionMode: persistent-in-memory
- id: cua
  name: "@deepseek-ai/dsh-experimental-cua-macos"
  disabled: !!js process.platform !== 'darwin'
  config:
    agentPreset: false
    connectTimeoutMs: 15000
    helperPath: !!js |
      (() => {
        try {
          const fs = process.getBuiltinModule('node:fs');
          const os = process.getBuiltinModule('node:os');
          const candidates = [
            process.env.DSH_APP_PATH,
            '/Applications/DeepSeek Harness.app',
            \`\${os.homedir()}/Applications/DeepSeek Harness.app\`,
          ].filter(Boolean);
          for (const appPath of candidates) {
            const dir = \`\${appPath}/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-experimental-cua-macos/native/bin/darwin-\${process.arch}\`;
            const receiptPath = \`\${dir}/current.json\`;
            if (!fs.existsSync(receiptPath)) continue;
            const { bundle } = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
            const exe = \`\${dir}/\${bundle}/DSH Computer Use.app/Contents/MacOS/dsh-cua-native\`;
            if (fs.existsSync(exe)) return exe;
          }
        } catch {}
        return undefined;
      })()
${MARKER_END}`

export function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Pure transformation for `package.json` content: adds or removes `@deepseek-ai/dsh-cua-bundle`.
 */
export function transformProfileManifest(rawJson, { enable = true } = {}) {
  const pkg = JSON.parse(rawJson)
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  const prev = Array.isArray(pkg.dsh.profile.bundles) ? [...pkg.dsh.profile.bundles] : []
  let next
  if (enable) {
    next = prev.includes(CUA_BUNDLE_NAME) ? prev : [...prev, CUA_BUNDLE_NAME]
  } else {
    next = prev.filter(b => b !== CUA_BUNDLE_NAME)
  }
  pkg.dsh.profile.bundles = next
  return {
    changed: JSON.stringify(prev) !== JSON.stringify(next),
    bundles: next,
    content: JSON.stringify(pkg, null, 2) + '\n',
  }
}

/**
 * Strip an existing managed marker block if present.
 */
export function removeManagedPatchBlock(rawYaml) {
  const start = rawYaml.indexOf(MARKER_BEGIN)
  const end = rawYaml.indexOf(MARKER_END)
  if (start === -1 || end === -1 || end < start) return rawYaml
  const before = rawYaml.slice(0, start).replace(/\n+$/, '')
  const after = rawYaml.slice(end + MARKER_END.length).replace(/^\n+/, '')
  if (!before && !after) return '[]\n'
  if (!before) return `${after}\n`
  if (!after) return `${before}\n`
  return `${before}\n\n${after}\n`
}

/**
 * Inject `defaultInput: [ text, image ]` into custom `llm-pi-ai` provider routes
 * (both flow-map `{ ... }` and block YAML styles) when not already specified.
 */
export function injectVisionDefaultInput(rawYaml) {
  const patchedRoutes = []
  // 1. Flow-style provider blocks produced by DSH config-editor:
  //        route-id:
  //          {
  //            displayName: ...,
  let updated = rawYaml.replace(
    /^([ ]{6,10})([a-z0-9][a-z0-9-_]*):\n(\1  \{\n)([\s\S]*?^\1  \})/gm,
    (match, indent, routeId, braceLine, body) => {
      if (!/\bapi:\s*/.test(body) || /\bdefaultInput\s*:/.test(body)) return match
      patchedRoutes.push(routeId)
      return `${indent}${routeId}:\n${braceLine}${indent}    defaultInput: [ text, image ],\n${body}`
    },
  )

  // 2. Standard block-YAML provider blocks under `providers:`:
  //      route-id:
  //        api: openai-completions
  updated = updated.replace(
    /^([ ]{6,8})([a-z0-9][a-z0-9-_]*):\n((?:\1  [^\s{#][^\n]*\n)+)/gm,
    (match, indent, routeId, body) => {
      if (patchedRoutes.includes(routeId)) return match
      if (!new RegExp(`^${indent}  api:\\s*`, 'm').test(body) || /\bdefaultInput\s*:/.test(body)) return match
      patchedRoutes.push(routeId)
      return `${indent}${routeId}:\n${indent}  defaultInput: [ text, image ]\n${body}`
    },
  )

  return { content: updated, patchedRoutes }
}

/**
 * Pure transformation for `cordis.patch.yml`: applies or removes the CUA overlay
 * without touching unrelated entries, comments, or `!!js` expressions.
 */
export function transformCordisPatch(rawYaml, { enable = true, patchVisionRoutes = true } = {}) {
  const trimmed = (rawYaml ?? '').trim()
  if (!enable) {
    const cleaned = removeManagedPatchBlock(rawYaml ?? '')
    return { changed: cleaned !== rawYaml, patchedRoutes: [], content: cleaned }
  }

  let base = removeManagedPatchBlock(rawYaml ?? '')
  let patchedRoutes = []
  if (patchVisionRoutes && base.includes('llm-pi-ai')) {
    const vision = injectVisionDefaultInput(base)
    base = vision.content
    patchedRoutes = vision.patchedRoutes
  }

  // If the file was an empty YAML array `[]` (with or without comments), replace trailing `[]`
  const emptyArrayMatch = base.match(/^((?:\s*#.*\n|\s*\n)*)\[\s*\]\s*$/)
  let next
  if (emptyArrayMatch) {
    const header = (emptyArrayMatch[1] || '').replace(/\n+$/, '')
    next = header ? `${header}\n\n${MANAGED_BLOCK}\n` : `${MANAGED_BLOCK}\n`
  } else if (trimmed === '') {
    next = `${MANAGED_BLOCK}\n`
  } else {
    next = `${base.replace(/\n*$/, '')}\n\n${MANAGED_BLOCK}\n`
  }

  return {
    changed: next !== rawYaml,
    patchedRoutes,
    content: next,
  }
}

/**
 * Create a timestamped backup of `package.json` and `cordis.patch.yml` before editing.
 */
export async function backupProfileFiles(profileDir, backupRootDir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const targetDir = join(backupRootDir, stamp)
  await mkdir(targetDir, { recursive: true, mode: 0o700 })

  const pkgPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')

  const pkgRaw = await readFile(pkgPath, 'utf8')
  const patchExists = existsSync(patchPath)
  const patchRaw = patchExists ? await readFile(patchPath, 'utf8') : null

  await writeFile(join(targetDir, 'package.json'), pkgRaw, { mode: 0o600 })
  if (patchRaw !== null) {
    await writeFile(join(targetDir, 'cordis.patch.yml'), patchRaw, { mode: 0o600 })
  }

  const manifest = {
    createdAt: new Date().toISOString(),
    profileDir,
    backupDir: targetDir,
    files: {
      'package.json': { sha256: sha256(pkgRaw), bytes: Buffer.byteLength(pkgRaw) },
      'cordis.patch.yml': patchRaw !== null
        ? { exists: true, sha256: sha256(patchRaw), bytes: Buffer.byteLength(patchRaw) }
        : { exists: false },
    },
  }
  await writeFile(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  return manifest
}

/**
 * Restore the latest (or specified) backup snapshot and verify SHA-256 integrity.
 */
export async function restoreLatestBackup(profileDir, backupRootDir) {
  if (!existsSync(backupRootDir)) {
    throw new Error(`No backup directory found at ${backupRootDir}`)
  }
  const entries = (await readdir(backupRootDir)).sort().reverse()
  if (entries.length === 0) {
    throw new Error(`No backup snapshots found inside ${backupRootDir}`)
  }
  const latestDir = join(backupRootDir, entries[0])
  const manifest = JSON.parse(await readFile(join(latestDir, 'manifest.json'), 'utf8'))

  const pkgRaw = await readFile(join(latestDir, 'package.json'), 'utf8')
  if (sha256(pkgRaw) !== manifest.files['package.json'].sha256) {
    throw new Error('Backup package.json SHA-256 mismatch; aborting restore')
  }
  await writeFile(join(profileDir, 'package.json'), pkgRaw, { mode: 0o600 })
  await chmod(join(profileDir, 'package.json'), 0o600)

  if (manifest.files['cordis.patch.yml']?.exists) {
    const patchRaw = await readFile(join(latestDir, 'cordis.patch.yml'), 'utf8')
    if (sha256(patchRaw) !== manifest.files['cordis.patch.yml'].sha256) {
      throw new Error('Backup cordis.patch.yml SHA-256 mismatch; aborting restore')
    }
    await writeFile(join(profileDir, 'cordis.patch.yml'), patchRaw, { mode: 0o600 })
    await chmod(join(profileDir, 'cordis.patch.yml'), 0o600)
  }

  return manifest
}
