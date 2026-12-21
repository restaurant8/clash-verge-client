# MuaCloud Client

MuaCloud desktop client for Windows and macOS, built with Tauri, React, TypeScript, Rust, and Mihomo-compatible local proxy support.

## Development

Read `docs/CLIENT_CONTRACT.md` before changing startup, authentication, subscription, checkout, entitlement, API failover, or remote configuration behavior.

Useful local commands:

```bash
pnpm install --frozen-lockfile
pnpm run web:build
pnpm tauri build
```

## Release

The project release workflow is `.github/workflows/muacloud-release-desktop.yml`.

A version tag builds Windows x64 and both macOS architectures. After validating the installers and signed update packages, the workflow publishes the complete release in `restaurant8/muacloud-client-releases`. Manual runs can disable signing for a build without publication. Telegram upload is disabled by default.
