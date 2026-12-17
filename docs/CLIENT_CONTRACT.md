# MuaCloud desktop client contract

The desktop app presents server data and controls local networking. XBoard authenticates sessions, determines plan availability, prices and discounts, accepts orders, processes payment callbacks and decides whether a subscription is usable. Treat deployed responses as authoritative. Verify any deployment-specific assumptions against its API before changing the client.

## Identity and profiles

- The session and the optional remembered password use separate OS credential entries on Windows and macOS. A random generation in web storage invalidates pending loads on logout. A locked store may require signing in again.
- Associate asynchronous replies, authentication errors, resource caches, orders and profile mutations with the initiating session. Invalidate outgoing requests before switching identities. A site-level 403 alone does not establish session expiry.
- Use the latest getSubscribe token or subscription URL. Only reuse a successful sync for the same active managed profile and token fingerprint. A matching name or URL alone does not establish ownership. Retain independent offline imports.
- Sign-out clears local account state. Server-side session revocation, order cancellation and subscription key resets are separate operations.
- Use an isolated support window and a separate origin for third-party challenges. Only send public CAPTCHA settings to the challenge page. Confirm the configured provider accepts the desktop loopback origin before enabling verification.

## Requests and orders

- Read allowed API origins from the current HTTPS configuration, with the built-in fallback. Read operations can race candidates. Each write uses one destination. This includes login, invite/save and resetSecurity even if the route uses GET. Do not automatically repeat a write after a timeout.
- Send the session as one Bearer credential. Keep the request deadline active until the response body finishes. Do not print credentials, payment URLs, profile contents or private keys.
- Reconcile unknown results with order/fetch and order/check. A successful checkout call or an opened browser does not prove payment or activation. Use the backend status. Report account synchronization failures separately and retry reads. Distinguish absent prices from explicit zero amounts.
- Refresh a selected ticket with its own ID. A successful write followed by a failed fetch must not prompt another write.

## Desktop state

- Only one of system proxy and TUN can be active. The native side serializes changes, verifies ownership before cleanup, and propagates failures. A timed-out UI wait cannot cancel native work.
- Preserve macOS DNS recovery information with the network service identity until restoration is verified. Old backups without a service identity require manual verification.
- Backups exclude managed subscriptions and WebDAV credentials. User-created profiles and scripts may still contain sensitive data. Only restore archives from trusted sources. Stage and validate before replacing live files. Roll back failed installs and report failures applying settings.
- Each new desktop release must pass the checks in the desktop workflow. Use a fresh build of the standalone service for process supervision changes. Match the version across package.json, Tauri and Cargo. A release tag triggers public publication after verification. Upload the installers and signatures before replacing the signed-update manifest on the distribution host.
