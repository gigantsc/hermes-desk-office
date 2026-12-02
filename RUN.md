# Running Hermes Desk Office

## Prerequisites

- **Node.js** `>= 22.12` (uses built-in `node:sqlite`)
- **npm**
- **Hermes Agent** installed locally (optional if running `npm run demo`)

## Installation

```bash
git clone https://github.com/gigantsc/hermes-desk-office.git
cd hermes-desk-office
npm install
```

## Development

Run the backend + Vite HMR dev server on `http://127.0.0.1:4747`:

```bash
npm run dev
```

Or run in demo mode with simulated agents:

```bash
npm run demo
```

## Production Build & Start

```bash
npm run build
npm start
```

Open `http://127.0.0.1:4747`.

## Verification & Tests

```bash
npm run typecheck
npx vitest run server/sources/hermes/hermes.test.ts
```
