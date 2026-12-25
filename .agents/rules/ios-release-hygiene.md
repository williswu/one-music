# iOS Build & Release Hygiene

1. **Headless App Store Connect Upload**
   - Always use `destination: export` in `ExportOptions*.plist` to produce a local `.ipa`, then upload with `xcrun altool --upload-app -f <ipa> -t ios --apiKey <KEY_ID> --apiIssuer <ISSUER_ID>`.
   - Never rely on `destination: upload` with Xcode GUI Apple ID credentials in automated/agent runs.
   - Never commit `.p8` keys, `.mobileprovision` secrets, or `Signing.xcconfig` into git or docs.

2. **Fast, Non-Hanging `xcodebuild` Checks**
   - Pass `-clonedSourcePackagesDirPath <path> -disableAutomaticPackageResolution` when running `xcodebuild -list` or `-showBuildSettings` so checks do not stall on network `Resolve Package Graph`.

3. **Pre-Archive Compliance & Drift Gate**
   - Cross-check `.entitlements` against the active `.mobileprovision` (`security cms -D -i <profile>`) before archiving; do not ship restricted entitlements (e.g., `com.apple.developer.carplay-audio`, `aps-environment`) missing from the profile.
   - Verify `Info.plist` usage descriptions (`NS*UsageDescription`) expand to valid human-readable strings (no raw `$(DEVELOPMENT_LANGUAGE)`).
   - Verify `PrivacyInfo.xcprivacy` declares all data types collected by active code/privacy policy, and user-facing URLs/emails match the company's live domain (`szdanchen.cn`, `support@szdanchen.cn`).
