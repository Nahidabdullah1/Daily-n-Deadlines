# Security Policy

## Reporting a vulnerability

Please report security issues privately via GitHub's
[private vulnerability reporting](https://github.com/Nahidabdullah1/Daily-n-Deadlines/security/advisories/new)
instead of a public issue. Include steps to reproduce and the platform
(web / Android / Windows). You will get a response as soon as the
maintainer is able; please allow reasonable time for a fix before
disclosing publicly.

## Security model, in brief

- **No backend of ours.** The app runs locally; optional sync goes
  through one visible file in *your* Google Drive
  (`Focus/focus-data.json`) using the narrow `drive.file` scope — the app
  can only touch files it created or that you opened with it.
- **No secrets in this repo.** OAuth client IDs are entered by each user
  in Settings and stored only on their device. Android signing keystores
  live in GitHub Actions secrets and are never uploaded as artifacts.
- **The Drive data file is treated as untrusted input.** It can be shared
  and edited by other accounts/agents, so the app validates and
  sanitizes it (field types, stamp formats, depth/size caps,
  prototype-pollution keys) before merging. Malformed data pauses sync;
  it never overwrites local data.
- **Tokens stay on device.** Access tokens are short-lived; the Windows
  shell keeps a refresh token in WebView local storage (device-trust
  model — anyone with unlocked access to your Windows profile could read
  it; disconnect in Settings to revoke). Moving tokens to the OS
  keychain is on the roadmap.
- **OAuth done properly:** system browser (never an embedded webview),
  PKCE S256 + state verification on desktop loopback, minimal scopes
  (`drive.file`, `openid`, `email`).
- **CI hardening:** workflows run with `permissions: contents: read`,
  checkout credentials are not persisted, dependencies install from a
  committed lockfile (`npm ci`), and Dependabot proposes bumps as PRs
  that must pass CI — nothing auto-merges.
