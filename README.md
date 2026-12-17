# MuaCloud Client

MuaCloud desktop client for Windows and macOS, built with Tauri, React, TypeScript, Rust, and Mihomo-compatible local proxy support.

## Development

Read `docs/CLIENT_CONTRACT.md` before changing startup, authentication, subscription, checkout, entitlement, API failover, or remote configuration behavior.

Useful local commands:

```bash
pnpm install --frozen-lockfile
pnpm run prebuild
node --test tests/*.test.mjs
pnpm run web:build
cargo test --workspace --locked
cargo clippy --workspace --locked --all-targets
pnpm tauri build
```

## Release

The project release workflow is `.github/workflows/muacloud-release-desktop.yml`.

A version tag runs the client tests and builds Windows x64 and both macOS architectures. After checking updater signatures and the manifest it publishes to the public download repository. A manual build with signing disabled only creates artifacts. Telegram upload is disabled by default. The third-party distribution server is updated separately.
