# DSH Silkline Security Model & Cryptographic Boundaries

This document states **exactly** what `dsh-silkline` (`v0.3.0`) protects, how its E2EE v2 and approval-race primitives are implemented in source (`packages/core/dist/security/e2ee.js`, `auth.js`, `rbac.js`, `approval/coordinator.js`), and where its threat model stops.

---

## 1. E2EE v2 Protocol Specification (As Implemented)

- **Key Provisioning**: During single-use pairing (`/api/v1/pair/request` + host confirmation + `/api/v1/pair/redeem`), the host generates a random 256-bit pre-shared `deviceKey` (`generateDeviceKey()`) alongside a Bearer authentication token (stored as SHA-256 hash on the host).
- **Directional Key Derivation**: `deriveSilklineKeys(deviceKey)` uses **HKDF-SHA256** (zero salt, 32-byte output) to derive separate keys for each direction:
  - Client → Host (`up`): info = `silkline-v2|up`
  - Host → Client (`down`): info = `silkline-v2|down`
- **Authenticated Encryption**: **AES-256-GCM** with a fresh random **12-byte (96-bit) nonce** and **16-byte (128-bit) authentication tag** per envelope (`v: 2`).
- **Context Binding (AAD)**:
  - HTTP requests/responses bind `direction|METHOD|pathname|ts` (`buildHttpAad`).
  - SSE frames bind `sse|eventType|ts` (`buildSseAad`).
  - Any modification to ciphertext, GCM tag, HTTP method/path, or timestamp fails decryption (`e2ee_decrypt_failed`).
- **Anti-Replay Protection**:
  - Timestamps outside `±5 minutes` (`REPLAY_WINDOW_MS = 300_000`) are rejected with `401 e2ee_timestamp_skew`.
  - Seen `(deviceId, nonce)` pairs are tracked in an in-memory map (`MAX_NONCE_CACHE = 4096`); duplicates are rejected with `401 e2ee_replay_detected`.

---

## 2. Authorization & Concurrent Approval Race Guarantees

- **Fail-Closed RBAC (`rbac.js`)**: Devices are assigned privilege levels (`L1` read-only, `L2` interaction/steering, `L3` approvals/model/permission changes). Any unrecognized `/api/v1/*` route is rejected with `403 permission_unclassified`.
- **Single-Winner Approval Race (`concurrent` mode)**: When both desktop and mobile receive an approval prompt, the first valid decision resolves the underlying DSH approval promise and cancels the sibling prompt (`cancelForwardedRequests`); subsequent duplicate submissions for the same `approvalId` cannot re-approve or flip an already settled decision.
- **Host Control Plane**: `/api/v1/host/*` management routes are restricted to loopback / host origin checks.

---

## 3. Explicit Non-Goals & Known Security Boundaries

To avoid overstating security guarantees, note the following concrete limitations:

1. **No Per-Session Perfect Forward Secrecy (PFS)**: E2EE v2 currently uses a **static per-device pre-shared key (`deviceKey`) + HKDF-SHA256 + AES-256-GCM**, not an ephemeral X25519 handshake per session. Compromise of a stored `deviceKey` exposes traffic recorded under that device until the device is revoked/re-paired. Always pair E2EE v2 with a TLS transport (Tailscale Serve / HTTPS reverse proxy / Cloudflare Tunnel) on untrusted networks.
2. **In-Memory Nonce Cache**: The anti-replay nonce cache lives in host RAM and is cleared on host restart. Within the 5-minute window immediately following a host restart, a captured ciphertext could theoretically be replayed unless protected by TLS.
3. **Compromised Host or Browser**: Silkline does **not** protect against malware on the DSH host machine, root/OS compromise, or malicious browser extensions with access to the PWA's `localStorage` / `sessionStorage`. Use the "public device (session-only storage)" option on shared devices.
4. **No Formal Third-Party Cryptographic Audit**: While deterministic unit and E2E tests verify encryption, AAD binding, replay rejection, RBAC fail-closed behavior, and approval races (`tests/silkline.test.mjs`), this repository has not undergone an independent third-party security audit.

---

## 4. Reporting Security Issues

Please report suspected vulnerabilities privately via GitHub Security Advisories or by opening a minimal issue without posting live tokens or sensitive logs.
