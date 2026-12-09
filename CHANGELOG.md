# Changelog

## 0.3.3

- **HTTP & Host Control Plane Security Hardening (`@dsh-silkline/core`, `@dsh-silkline/mobile-web`)**:
  - Guarded URL & `Host` parsing inside `requestListener` and `/api/silkline/host` so malformed `Host` headers (`Host: [`) return `400 JSON` instead of unhandled promise rejections.
  - Enforced strict loopback `Host` and socket validation on `/api/silkline/host/*` to block DNS rebinding (`403 host_local_only`).
  - Classified invalid JSON (`400`), malformed percent-encoded URIs (`400`), webhook URL errors (`400`), and oversized bodies (`413`), while redacting unexpected `500` errors.
  - Guarded `decodeURIComponent` in Mobile PWA hash parsing and synchronized workspace package versions (`0.3.3`).

## 0.3.2

- **Cordis 4.2 & DSH 0.2.3 Runtime Compatibility (`channel-im`, `core/adapters/dsh-v02`)**:
  - Call `ctx.provide('silklineIm', imController)` before attaching `ctx.silklineIm` in `@dsh-silkline/channel-im` so strict Cordis 4.x property checks pass cleanly.
  - Decode nested `@deepseek-ai/dsh-agent` `agent/assistant-stream` `frame.chunk` payloads (`text-delta`, `reasoning-delta`, `reasoning-end`, etc.) into string `delta` + `thinking`/`text` channels (eliminating `[object Object]` output and restoring thinking auto-collapse).
  - Bind `sessionProjections` via `ctx.inject(['sessionProjections'], ...)`, handle 4-argument `onChanged(session, key, value, seq)` callbacks accurately, and support `{ key, val }` payloads in `mobile-web` (`extractTodosFromUnits`).
  - Match `@deepseek-ai/dsh-tools` / `dsh-llm` `ev.data.message.toolCallId` (plus `source.callId`) in both `dsh-v02.js` tool-call caching and `mobile-web/dist/app.js` `tool/call` / `tool/result` correlation.
- **UI & Release Automation**:
  - Replaced emoji glyphs in `packages/core/dist/client.js`, `packages/mobile-web/dist/app.js`, and `packages/mobile-web/dist/index.html` with crisp typography and SVG vector marks.
  - Synced `server.js` health/status version dynamically from `package.json`, expanded `scripts/verify-bundle.mjs` release sync verification, added strict Cordis/DSH 0.2.3 unit tests (`Unit 11`), and added `.github/workflows/release.yml` for tag-driven npm + GitHub Release automation.

## 0.3.1

- Added E2EE v2 (`AES-256-GCM`) transport envelope, concurrent desktop/mobile approval & question race, mobile PWA client, and IM interactive channel integrations.
