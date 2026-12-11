/** Explicit, opt-in Developer ID release gate. Never a release publisher. */
import { YAML } from 'bun'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { writeTextFileAtomic } from '../src/main/lib/safe-file'
import { artifactName, digest, releaseVersion, validateTarget } from './release-artifacts'

interface UpdateFile {
  url: string
  sha512: string
  size: number
  blockMapSize?: number
}
interface UpdateManifest { path: string; sha512: string; files: UpdateFile[] }
export type MacTarget = 'mac-arm64' | 'mac-x64'

const required = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'] as const

export function assertMacSigningConfig(env: NodeJS.ProcessEnv): void {
  const missing = required.filter(name => !env[name]?.trim())
  if (missing.length) throw new Error('Missing Developer ID configuration (names only): ' + missing.join(', '))
  if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID!)) throw new Error('APPLE_TEAM_ID is not a 10-character Team ID')
  if (env.CSC_IDENTITY_AUTO_DISCOVERY !== 'true') throw new Error('Signed package build must explicitly enable Developer ID discovery')
}

export function replaceDmgManifestEntry(manifest: UpdateManifest, changed: UpdateFile): UpdateManifest {
  const matching = manifest.files.filter(entry => entry.url === changed.url)
  if (matching.length !== 1 || !changed.url.endsWith('.dmg')) throw new Error('Expected one existing disk image record')
  if (!manifest.files.some(entry => entry.url === manifest.path && entry.sha512 === manifest.sha512)) throw new Error('Invalid compatibility fields')
  const files = manifest.files.map(entry => {
    if (entry.url !== changed.url) return entry
    const { blockMapSize: _oldEmbeddedSize, ...rest } = entry
    // DMG blockmap is a separate artifact. Do not keep obsolete embedded metadata.
    return { ...rest, ...changed }
  })
  return { ...manifest, files, sha512: manifest.path === changed.url ? changed.sha512 : manifest.sha512 }
}

export function validateDeveloperIdentity(signature: string, expectedTeam: string): void {
  if (!/^Authority=Developer ID Application:/m.test(signature) || !signature.split(/\r?\n/).includes('TeamIdentifier=' + expectedTeam)
    || /^Signature=adhoc/m.test(signature)) throw new Error('Unexpected signature identity or Apple Team ID')
}

function file(path: string): void {
  const stats = lstatSync(path)
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size === 0) throw new Error('Expected a nonempty regular file')
}

function command(stage: string, exe: string, args: string[], capture = false, timeout = 120_000): string {
  const result = spawnSync(exe, args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 })
  // Never log stderr, argv or credential values from Apple/electron signing processes.
  if (result.error || result.status !== 0) throw new Error(stage + ' failed')
  return capture ? (result.stdout ?? '') + (result.stderr ?? '') : result.stdout ?? ''
}

function verifyApp(path: string, team: string): void {
  command('Application deep signature verification', '/usr/bin/codesign', ['--verify', '--deep', '--strict', path])
  validateDeveloperIdentity(command('Application Developer ID inspection', '/usr/bin/codesign', ['--display', '--verbose=4', path], true), team)
  command('Application notarization ticket verification', '/usr/bin/xcrun', ['stapler', 'validate', path])
  command('Application Gatekeeper execution assessment', '/usr/sbin/spctl', ['--assess', '--type', 'execute', path])
}

async function verifyAndRefreshMacPackage(out: string, target: MacTarget, version: string): Promise<void> {
  const env = process.env
  assertMacSigningConfig(env)
  const team = env.APPLE_TEAM_ID!
  const zip = join(out, artifactName(version, target, 'zip'))
  const dmgName = artifactName(version, target, 'dmg')
  const dmg = join(out, dmgName)
  const manifestPath = join(out, 'latest-mac.yml')
  await validateTarget(out, target, version)
  // Inspect the actual app that the updater will install, not only the unpacked build.
  const expandedZip = mkdtempSync(join(tmpdir(), 'carpus-notarized-zip-'))
  try {
    command('Unpack update ZIP', '/usr/bin/ditto', ['-x', '-k', zip, expandedZip])
    verifyApp(join(expandedZip, 'Carpus.app'), team)
  } finally { rmSync(expandedZip, { recursive: true, force: true }) }

  // A stapled APP in an update ZIP and a notarized disk image are distinct checks.
  command('Disk image signature verification', '/usr/bin/codesign', ['--verify', '--strict', dmg])
  validateDeveloperIdentity(command('Disk image Developer ID inspection', '/usr/bin/codesign', ['--display', '--verbose=4', dmg], true), team)
  const verdict = JSON.parse(command('Apple disk image notarization', '/usr/bin/xcrun',
    ['notarytool', 'submit', dmg, '--key', env.APPLE_API_KEY!, '--key-id', env.APPLE_API_KEY_ID!, '--issuer', env.APPLE_API_ISSUER!,
      '--wait', '--timeout', '20m', '--output-format', 'json'], false, 1_250_000)) as { status?: string }
  if (verdict.status !== 'Accepted') throw new Error('Apple did not accept the disk image')
  command('Staple disk image', '/usr/bin/xcrun', ['stapler', 'staple', dmg])
  command('Verify disk image notarization ticket', '/usr/bin/xcrun', ['stapler', 'validate', dmg])
  command('Disk image Gatekeeper assessment', '/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg])

  // Stapling changes digest/size. Recreate the blockmap using the pinned
  // electron-builder backend and update only the matching manifest record.
  const pinned = createRequire(import.meta.url)('app-builder-bin') as { appBuilderPath: string }
  const scratch = mkdtempSync(join(out, '.mac-blockmap-'))
  try {
    const blockmap = join(scratch, 'image.blockmap')
    command('Regenerate notarized disk image blockmap', pinned.appBuilderPath, ['blockmap', '--input', dmg, '--output', blockmap])
    file(blockmap)
    renameSync(blockmap, dmg + '.blockmap')
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8')) as UpdateManifest
    const changed = { url: dmgName, sha512: await digest(dmg, 'sha512'), size: lstatSync(dmg).size }
    writeTextFileAtomic(manifestPath, YAML.stringify(replaceDmgManifestEntry(manifest, changed)))
    await validateTarget(out, target, version)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

if (import.meta.main) {
  if (process.platform !== 'darwin') throw new Error('Developer ID package gate must run on macOS')
  assertMacSigningConfig(process.env)
  file(process.env.APPLE_API_KEY!)
  if (process.argv[2] !== 'preflight') {
    const [target, tag, out] = process.argv.slice(2)
    if ((target !== 'mac-arm64' && target !== 'mac-x64') || !tag || !out) {
      throw new Error('Expected preflight, or mac-arm64|mac-x64 <tag> <artifact directory>')
    }
    if (target !== (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64')) throw new Error('Runner architecture mismatch')
    const version = releaseVersion(tag, tag.slice(1))
    await verifyAndRefreshMacPackage(resolve(out), target, version)
    console.log('Verified signed, notarized macOS package and final update metadata: ' + target + ' ' + tag)
  }
}
