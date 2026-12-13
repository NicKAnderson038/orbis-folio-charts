# Orbis Folio Charts

A privacy-first, offline-capable portfolio allocation tracker. Installable PWA, all
data on the device — no accounts, no backend, no analytics.

**[Open the app →](https://nickanderson038.github.io/orbis-folio-charts/)**

<img src="qr.png" alt="QR code linking to the Orbis Folio Charts app" width="200" height="200" />

## What it does

- Holdings across three account types — taxable, Roth IRA, traditional IRA
- Percentages allocated by largest remainder, so slices always sum to exactly 100.00%
- Donut chart by ticker or by account; holdings list with per-account breakdown and drift
- Voice input: dictate a holding, or several at once and review them as a table before saving
- Read-aloud portfolio summary, with a privacy mode that blurs dollar values
- JSON export/import — the export never carries an API key

## Live prices

Live prices need a free Twelve Data key ([get one](https://twelvedata.com/apikey)).
Without it the app works with manually entered prices.

The free tier allows 8 requests/minute and 800/day, so the app fetches only held
tickers, caches each price for an hour, and refreshes on demand. A rate limit or a
rejected key keeps cached prices rather than blanking the screen.

## Stack

React 19 · TypeScript 5.9 · Vite+ (`vp`) with Oxfmt, Oxlint and Vitest · TanStack DB
over IndexedDB · Recharts · Zod 4 · vite-plugin-pwa

## Running it

```bash
vp install
vp dev                       # http://localhost:5173
sh scripts/gate.sh           # format → lint → types → tests → build + markers
sh scripts/deploy.sh         # gate, build, publish to GitHub Pages
```

## How it is structured

```
src/db/          TanStack DB collections, aggregation, backup/restore
src/services/    Twelve Data client, refresh orchestrator, refresh guard
src/voice/       speech parser (pure) and telemetry hook
src/components/  VoiceControlBar, HoldingModal, BatchReviewModal,
                 AllocationChart, HoldingsList, AccountFilter, SettingsDrawer
src/lib/         formatters and pure slice maths
spec/validated/  hand-validated reference modules
```

Two things are deliberate and worth knowing before changing them:

**The reference is an oracle.** `src/db/aggregate.diff.test.ts` compares the shipped
aggregation against `spec/validated/aggregate.ts` over a seeded corpus. Ordinary unit
tests assert what the author believed; the differential test fails when the port drifts
from the reference, which is the only check that catches a silently wrong rounding or
filtering rule.

**The gate checks reachability, not just correctness.** `scripts/gate.sh` runs
`vp build` and then requires every string in `scripts/bundle-markers.txt` to appear in
the built bundle, and asserts the PWA artifacts exist. A component nobody mounts is
tree-shaken out of the bundle, so a green unit suite can ship a feature that is not in
the app at all — that happened twice here, which is why the check exists.

## Data and privacy

Holdings, prices and settings live in the browser's IndexedDB and localStorage. There
is no server to send them to. The API key stays on the device and is excluded from
every export.

## Status

Built as an experiment in spec-driven, gate-verified agent delivery. The app is
functional; the interesting part is the process — a local gate enforced server-side on
push, a differential oracle, and a bundle-marker canary. No licence is granted; it is
published as a reference, not as a library.
