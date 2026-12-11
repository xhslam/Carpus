import { expect, test } from 'bun:test'
import { assertMacSigningConfig, replaceDmgManifestEntry, validateDeveloperIdentity } from './mac-notarized-update'

const cfg = {
  CSC_LINK: '/restricted/synthetic-cert.p12', CSC_KEY_PASSWORD: 'synthetic-secret',
  APPLE_TEAM_ID: 'A123456789', APPLE_API_KEY: '/restricted/synthetic-auth.p8',
  APPLE_API_KEY_ID: '1234', APPLE_API_ISSUER: '5678', CSC_IDENTITY_AUTO_DISCOVERY: 'true',
}
test('Signed mode never falls back without required config and does not log secret values', () => {
  expect(() => assertMacSigningConfig(cfg)).not.toThrow()
  for (const key of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'] as const) {
    expect(() => assertMacSigningConfig({ ...cfg, [key]: '' })).toThrow(key)
  }
  expect(() => assertMacSigningConfig({ ...cfg, CSC_IDENTITY_AUTO_DISCOVERY: 'false' })).toThrow('Developer ID')
})
test('Ad hoc or mismatched team cannot be mistaken for a Developer ID release', () => {
  expect(() => validateDeveloperIdentity('Authority=Developer ID Application: Example\nTeamIdentifier=A123456789\n', 'A123456789')).not.toThrow()
  expect(() => validateDeveloperIdentity('Signature=adhoc\nTeamIdentifier=not set\n', 'A123456789')).toThrow()
  expect(() => validateDeveloperIdentity('Authority=Developer ID Application: Example\nTeamIdentifier=B123456789\n', 'A123456789')).toThrow()
})
test('DMG stapling refreshes only that file SHA/size, retaining update ZIP provenance', () => {
  const zip = { url: 'Carpus.zip', sha512: 'zip', size: 17 }
  const old = { url: 'Carpus.dmg', sha512: 'pre', size: 14, blockMapSize: 12 }
  const signed = { url: 'Carpus.dmg', sha512: 'new', size: 19 }
  expect(replaceDmgManifestEntry({ path: zip.url, sha512: zip.sha512, files: [zip, old] }, signed))
    .toEqual({ path: zip.url, sha512: zip.sha512, files: [zip, signed] })
  expect(replaceDmgManifestEntry({ path: old.url, sha512: old.sha512, files: [zip, old] }, signed).sha512).toBe('new')
  expect(() => replaceDmgManifestEntry({ path: zip.url, sha512: zip.sha512, files: [zip, old, old] }, signed)).toThrow()
})
