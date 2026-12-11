# Carpus macOS: Developer ID bridge and verified in-app updates

This is a staged, opt-in release preparation path. It does not change the public update feed, the existing ad-hoc build path, the bundle identifier, the signing requirements, or the running application. No credentials are required to run unit tests.

## Why an initial bridge is necessary

Electron's native macOS updater validates the replacement against the installed app's designated code requirement. The current ad-hoc apps are identified by release-specific code hashes. They cannot reliably apply a newer signed replacement with Squirrel.Mac. Existing Mac users would need to install the first Developer ID release once; the same application, bundle ID, and profile paths must be retained. Following releases can be in-app after verification, using the normal Electron ZIP and GitHub feed. No security bypass or silent certificate substitution.

## Protected signed staging workflow

1. Obtain an Apple Developer ID Application signing certificate with its private key from the repository owner's team, plus App Store Connect credentials permitted for notarization. First review the exact release source; do not give fork pull requests, arbitrary candidate refs, or unreviewed branches access to signing material.
2. Create an owner-approved, protected GitHub Actions environment for signing (restricted refs and reviewer), and configure environment-only secrets. Use `CSC_LINK` (a one-line Base64 PKCS#12) and `CSC_KEY_PASSWORD` for electron-builder. Keep the notarization key as `APPLE_API_KEY_P8_B64` and put the key ID, issuer ID and expected Developer ID team ID into the protected environment. Do not put any key, password or secret value in a commit, log, artifact or chat.
3. On each trusted macOS architecture runner, export `CSC_IDENTITY_AUTO_DISCOVERY=true`, `APPLE_TEAM_ID`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. Materialize the .p8 file in the runner temporary directory with permissions 0600, export its path as `APPLE_API_KEY`, and remove it on exit (trap with shell xtrace off). Expose secrets only to the signed packaging step, not dependency install, tests or PR jobs. Unset competing Apple ID/password variants during the signed step.
4. From `apps/electron`, run:
   ```sh
   bun run scripts/mac-notarized-update.ts preflight
   bunx --no-install electron-builder --mac --arm64 --publish never -c.forceCodeSigning=true -c.dmg.sign=true
   bun run scripts/mac-notarized-update.ts mac-arm64 vX.Y.Z out
   ```
   On an Intel runner use `--x64` and `mac-x64` instead. Replace `vX.Y.Z` with the exact staged version. The pinned electron-builder (25.1.8) signs and notarizes/staples the app before it goes into the ZIP. The gate unpacks the actual updater ZIP and verifies its Developer ID Team, signature, Apple ticket and Gatekeeper assessment. It separately notarizes/staples the signed DMG, regenerates the DMG blockmap and updates its manifest SHA/size before final validation. Any missing credential, ad-hoc signature, wrong Team, missing ticket or failure blocks a signed artifact.
5. **Do not publish the first successful build.** Package two successively versioned builds under the same real Team in a dedicated, non-public staging setup. Verify old signed app -> staged signed ZIP download, explicit Restart, real replacement through Squirrel, and reopened known session/settings. Test both architectures and reject a mismatched Team/tampered archive. Time click -> usable prior content independently of network transfer. Only after that gate passes should both Mac builds enter the existing hash-verified draft/publication process. Require the signing gate before publishing an officially signed channel forever after; never silently revert that channel to ad-hoc. Update the release publisher's signing/help text only at that switchover.
6. Separate evidence: a green package gate demonstrates signatures and notarization, not a functioning version-to-version update. No first/second signed real package can be validated without an owner-authorized Developer ID setup. No account enrollment is performed by this code.

References: [Electron native updater and signing](https://www.electronjs.org/docs/latest/api/auto-updater), [Apple notarization and stapling](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow), [electron-builder signing](https://www.electron.build/docs/features/code-signing/).
