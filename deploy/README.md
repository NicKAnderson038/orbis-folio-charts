# Orbis Folio Charts

A privacy-first, offline-capable portfolio allocation tracker. Installable PWA, all
data on your device — no accounts, no backend, no analytics.

## Live app

**https://nickanderson038.github.io/orbis-folio-charts/**

<img src="qr.png" alt="QR code linking to the Orbis Folio Charts app" width="240" height="240" />

Scan to open it on a phone. On iOS/Android use "Add to Home Screen" to install it as
an app; it then works offline (the service worker caches the app shell).

## What it does

- Tracks holdings across three account types — taxable, Roth IRA, traditional IRA
- Allocates percentages by largest-remainder so the slices always sum to exactly 100.00%
- Donut chart by ticker or by account, holdings list with per-account breakdown and drift
- Voice input: dictate a holding ("add five shares of VOO in my Roth"), or several at once and review them as a table before saving
- Read-aloud portfolio summary, with a privacy mode that blurs dollar values
- JSON export/import, including a restore that never carries an API key

## Live prices — free API key

Live prices need a free Twelve Data key. Without one the app still works; you just
type prices by hand.

1. **[Get a free Twelve Data API key](https://twelvedata.com/apikey)** (no card)
2. Copy the key
3. In the app: **Settings → Twelve Data API key → Save key**
4. Press **Refresh**

The free plan allows 8 requests/minute and 800/day, so the app fetches only tickers
you actually hold, caches each price for an hour, and refreshes on demand — the
freshness pill (`PRICES CURRENT` / `N PRICES STALE`) tells you whether anything is
due. A rejected key or a rate limit keeps the cached prices rather than blanking the
screen.

## Data and privacy

- Holdings, prices and settings live in **your browser's IndexedDB/localStorage**. There is no server to send them to.
- Live prices require your own [Twelve Data API key](https://twelvedata.com/apikey), entered in Settings. It is stored only on your device and is **excluded from every export**.
- Without a key the app still works — you enter prices by hand.

## About this repository

This repository contains only the **built site** (static assets) that GitHub Pages
serves. The source, its specification and its test suite are kept private.

Built with Vite+/Vite, React 19, TanStack DB, Recharts and Zod.

## Licence

Source not published; the deployed site is provided as-is for personal use.
