# Contributing

Thanks for your interest! This is a small, focused tool — the goal is to keep it
simple and dependency-light.

## Setup

```bash
git clone https://github.com/pradeexsu/higgsfield-bridge.git
cd higgsfield-bridge
npm install
npm run build
```

Requires **Node.js ≥ 22** (for the built-in `node:sqlite`).

## Dev loop

- `npm run dev` — rebuild on change and restart the daemon.
- `npm run typecheck` — `tsc --noEmit` (strict).
- `npm start` — run the built daemon.
- `node scripts/smoke.mjs` — end-to-end MCP round-trip test (start the daemon first;
  set `HFBRIDGE_PORT` to match). Please keep this green.
- `node scripts/seed.mjs` — populate the dashboard with sample jobs to eyeball the UI.

## Guidelines

- **Simplicity first.** Prefer the smallest change that solves the problem. New
  dependencies need a good reason.
- **Match the existing style** (TypeScript strict, no framework, Node `http` + a small
  router, one self-contained `public/index.html`).
- Run `npm run typecheck` and the smoke test before opening a PR.
- Security-sensitive areas (`src/store.ts` reference handling, `src/web.ts` routing,
  `src/notify.ts`) — see [SECURITY.md](SECURITY.md) and be careful.

## Ideas / roadmap

- Optional auto-start stdio shim (spawn the daemon on first tool call).
- Higgsfield prompt-prefill deep link, if/when one exists.
- Per-agent job ownership when multiple sessions share the queue.
