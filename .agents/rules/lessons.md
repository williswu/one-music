# Harness² Lessons

## Headless ASC Upload via `export` + `altool`

- **Scope**: `invariant`
- **Target component**: `.agents/rules/ios-release-hygiene.md`
- **Observed failure (baseline)**: Subagent/headless `xcodebuild -exportArchive` with `destination: upload` failed with `Account credentials have expired` for team `C8L4F7X9UK`, wasting a 4-minute archive/upload cycle.
- **Edit applied**: Require `destination: export` + `xcrun altool --upload-app --apiKey/--apiIssuer` for automated uploads.
- **Behavioral contrast (probe vs. baseline)**: Probe A immediately flagged `ExportOptions*.plist` and `scripts/release-ios.sh` using `destination: upload` and `signingStyle: automatic` conflicts before running any 4-minute upload.
- **Decision**: `keep`
- **Apply when / Avoid when**: Apply to all automated/CLI iOS & macOS App Store uploads; avoid only when a user explicitly runs interactive Xcode Organizer upload in GUI.

## Provisioning Profile vs Entitlements & Privacy Cross-Check

- **Scope**: `domain:ios-release`
- **Target component**: `AGENTS.md` + `.agents/rules/ios-release-hygiene.md`
- **Observed failure (baseline)**: `npm run typecheck`, `vitest` (665/665), and `xcodebuild -showBuildSettings` all passed on `otter-music`, hiding a `com.apple.developer.carplay-audio` entitlement mismatch and missing `PrivacyInfo.xcprivacy`.
- **Edit applied**: Added explicit `.entitlements` vs `.mobileprovision` (`security cms -D -i`), Node >= 22 PATH, and `PrivacyInfo.xcprivacy` / compliance checks.
- **Behavioral contrast (probe vs. baseline)**: Probe B caught the CarPlay entitlement mismatch, Node `v20.20.1` vs `v24.18.0` `npx cap` failure, and `PrivacyInfo.xcprivacy` / account-deletion gaps that Probe A's general rule missed.
- **Decision**: `keep`
- **Apply when / Avoid when**: Apply before any iOS/macOS archive or store submission; skip for pure web/UI-only edits that do not touch native config or release builds.
