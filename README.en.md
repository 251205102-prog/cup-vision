# CUP VISION

[日本語](README.md) | **English**

CUP VISION is a browser game about following shuffled cups and spotting the winning one. It includes CPU play, VISION TOWER, and online matches.

[Official game](https://cup-vision.unkn0wn-games.workers.dev/) · [Contributing](CONTRIBUTING.md#english)

## Build and test locally

**Requirements:** Git and Node.js (24 LTS recommended, including npm). The repository has no root npm manifest. The build uses Node.js built-ins and checked-in files. Only the test suite needs separately installed packages.

### 1. Clone and build

```sh
git clone https://github.com/251205102-prog/cup-vision.git
cd cup-vision
node build.cjs
```

This generates `dist/index.html`. **The normal build contains the official Supabase endpoint. Opening or serving `dist` manually is not an isolated local test.** Start with the automated suite below to avoid using official databases or accounts.

### 2. Install test dependencies and Chromium

Windows PowerShell:

```powershell
$deps = Join-Path ([System.IO.Path]::GetTempPath()) ('cup-vision-test-' + [guid]::NewGuid())
npm install --prefix $deps @electric-sql/pglite@0.6.3 playwright@1.56.1
$env:NODE_PATH = Join-Path $deps 'node_modules'
node (Join-Path $deps 'node_modules/playwright/cli.js') install chromium
```

macOS / Linux (bash or zsh):

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" @electric-sql/pglite@0.6.3 playwright@1.56.1
export NODE_PATH="$deps/node_modules"
node "$deps/node_modules/playwright/cli.js" install chromium
```

If Playwright reports missing system libraries on Linux, see its [system prerequisites](https://playwright.dev/docs/browsers#install-system-dependencies). If you already have a compatible Chromium binary, supply its absolute path in `CHROMIUM`.

### 3. Run the tests in the same terminal

```sh
node --test --test-concurrency=2 'tests/*.cjs'
node tests/browser/online.cjs 820 1400
node tests/browser/online.cjs 390 0
```

The browser suite blocks external requests and plays four rounds with two local tabs and a PGlite test database. Its arguments are viewport width and transport delay in milliseconds. Each command exits with status 0 on success. For real-device or network testing, use a separate Supabase project, a separate host, and test-only accounts. Verify the **generated browser endpoint, publishable key, and HTTPS/WSS Content Security Policy destinations** all target staging before opening the build. A separate URL alone does not isolate the backend.

## Repository map

- `index.html`, `vision.css`: game and UI
- `cpu.js`, `tower.js`, `motion.js`: CPU matches, tower, and cup movement
- `build.cjs`: writes static assets to `dist/`
- `tests/`: automated and browser tests
- `supabase_*.sql`: schema and migrations; do not apply them to the official production project
- [Maintainer reference (Japanese)](MAINTAINERS.md): release history and operator procedures

## Licensing

The project license is pending. A publicly visible repository is not itself permission to modify or redistribute its contents. Vendored [PeerJS](vendor/peerjs.LICENSE) and [Supabase JavaScript](vendor/supabase.LICENSE) retain their existing licenses. Artwork and brand permissions are being reviewed separately.
