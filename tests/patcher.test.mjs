import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  backupProfileFiles,
  CUA_BUNDLE_NAME,
  MARKER_BEGIN,
  restoreLatestBackup,
  transformCordisPatch,
  transformProfileManifest,
} from '../src/patcher.mjs'
import { stripPngAncillaryChunks } from '../src/verifier.mjs'

test('transformProfileManifest idempotently adds and removes @deepseek-ai/dsh-cua-bundle', () => {
  const initial = JSON.stringify({
    name: 'dsh-profile-desktop',
    private: true,
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      },
    },
  }, null, 2)

  const enabled = transformProfileManifest(initial, { enable: true })
  assert.equal(enabled.changed, true)
  assert.deepEqual(enabled.bundles, [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    CUA_BUNDLE_NAME,
  ])

  const second = transformProfileManifest(enabled.content, { enable: true })
  assert.equal(second.changed, false)

  const disabled = transformProfileManifest(enabled.content, { enable: false })
  assert.equal(disabled.changed, true)
  assert.deepEqual(disabled.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
})

test('transformCordisPatch handles empty [] patch files and clean disable', () => {
  const emptyWithComments = '# User profile patch\n[]\n'
  const enabled = transformCordisPatch(emptyWithComments, { enable: true })
  assert.equal(enabled.changed, true)
  assert.ok(enabled.content.includes('# User profile patch'))
  assert.ok(enabled.content.includes(MARKER_BEGIN))
  assert.ok(!enabled.content.includes('[]'))

  // Idempotent on second run
  const again = transformCordisPatch(enabled.content, { enable: true })
  assert.equal(again.changed, false)

  const disabled = transformCordisPatch(enabled.content, { enable: false })
  assert.equal(disabled.changed, true)
  assert.ok(!disabled.content.includes(MARKER_BEGIN))
})

test('transformCordisPatch injects defaultInput: [ text, image ] into flow and block custom routes without touching existing declarations', () => {
  const samplePatch = `- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      {
        custom-flow-gateway:
          {
            displayName: Custom Flow,
            api: openai-completions,
            baseURL: http://127.0.0.1:8080/v1,
            models: [ { id: demo-vision, name: demo-vision } ]
          },
        already-configured:
          {
            defaultInput: [ text ],
            displayName: Text Only Route,
            api: openai-completions,
            baseURL: http://127.0.0.1:8080/v1,
            models: [ { id: demo-text, name: demo-text } ]
          }
      }
`
  const res = transformCordisPatch(samplePatch, { enable: true, patchVisionRoutes: true })
  assert.deepEqual(res.patchedRoutes, ['custom-flow-gateway'])
  assert.match(res.content, /custom-flow-gateway:\n\s+\{\n\s+defaultInput: \[ text, image \],/)
  assert.match(res.content, /already-configured:\n\s+\{\n\s+defaultInput: \[ text \],/)
})

test('backupProfileFiles and restoreLatestBackup preserve exact SHA-256 content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-kit-test-'))
  try {
    const profileDir = join(root, 'profile')
    const backupDir = join(root, 'backups')
    await import('node:fs/promises').then(fs => fs.mkdir(profileDir, { recursive: true }))

    const origPkg = '{"name":"test","dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base"]}}}\n'
    const origPatch = '# custom comment\n- id: ui-settings\n  config:\n    enabled: true\n'
    await writeFile(join(profileDir, 'package.json'), origPkg)
    await writeFile(join(profileDir, 'cordis.patch.yml'), origPatch)

    await backupProfileFiles(profileDir, backupDir)

    // Mutate files
    await writeFile(join(profileDir, 'package.json'), '{"mutated":true}\n')
    await writeFile(join(profileDir, 'cordis.patch.yml'), '[]\n')

    // Restore and verify byte-for-byte match
    await restoreLatestBackup(profileDir, backupDir)
    assert.equal(await readFile(join(profileDir, 'package.json'), 'utf8'), origPkg)
    assert.equal(await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8'), origPatch)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stripPngAncillaryChunks removes iCCP and eXIf chunks while preserving critical chunks', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const makeChunk = (type, payload) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(payload.length)
    return Buffer.concat([len, Buffer.from(type, 'ascii'), payload, Buffer.alloc(4)])
  }
  const fakePng = Buffer.concat([
    sig,
    makeChunk('IHDR', Buffer.alloc(13)),
    makeChunk('iCCP', Buffer.from('secret-monitor-serial')),
    makeChunk('eXIf', Buffer.from('exif-data')),
    makeChunk('IDAT', Buffer.from([1, 2, 3, 4])),
    makeChunk('IEND', Buffer.alloc(0)),
  ])
  const cleaned = stripPngAncillaryChunks(fakePng)
  assert.ok(!cleaned.includes(Buffer.from('iCCP')))
  assert.ok(!cleaned.includes(Buffer.from('eXIf')))
  assert.ok(cleaned.includes(Buffer.from('IHDR')))
  assert.ok(cleaned.includes(Buffer.from('IDAT')))
  assert.ok(cleaned.includes(Buffer.from('IEND')))
})
