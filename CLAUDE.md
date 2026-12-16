# CLAUDE.md

## Project

Local Express (localexpress.nyc) is a live 2D map of the NYC subway. Trains
move on the map from MTA's real-time feeds. Station panels show arrivals,
alerts, next stops and which car to board. A trip planner runs RAPTOR in Go.
Accounts save commutes. Every station and line also has a pre-built page for
search engines.

`README.md` is the product design doc: architecture, stack, every phase's
decisions and the roadmap (Phase 12 asking in plain English, 13 push and
commute alerts, 14 mobile app, 15 multi-modal, 16 accessibility). It runs past
2,400 lines, so read the section you need from its table of contents.

One repo, two deployables:

| | Frontend | API |
|---|---|---|
| Code | `src/`, `index.html`, `scripts/`, `public/` | `api/` |
| Stack | Vanilla JS ES modules, MapLibre GL 5, Vite 5, Vitest | Go 1.27, standard `net/http`, pgx, golang-migrate, Prometheus |
| Hosting | Vercel serves the static `dist/` and builds every push | Fly.io app `nyc-subway-api` (ewr), one machine, deployed from `master` by GitHub Actions |
| Data | MTA GTFS static, downloaded into `public/` at build time | MTA GTFS-RT polled into memory; Fly Postgres `nyc-subway-db` for accounts |

No framework, TypeScript or CSS preprocessor, by choice (README §7). The
frontend's only runtime dependencies are `maplibre-gl` and `@vercel/analytics`.

## Commands

```bash
npm install
npm run dev                  # Vite on :5173; downloads GTFS into public/ on first run
VITE_API_BASE=https://nyc-subway-api.fly.dev npm run dev   # frontend only, production API
npm test                     # Vitest in Node (no DOM)
npx vitest run tests/unit/slugs.test.js                    # one file
npm run build                # GTFS (prebuild) → vite build → build-seo-pages → verify-build
npm run arch                 # regenerate docs/architecture.{json,html} and README's diagram
node scripts/build-architecture.mjs --check                # what CI runs
npm run gtfs                 # force a fresh GTFS download

cp .env.example .env         # then set JWT_SECRET (openssl rand -hex 32)
docker compose up -d         # Postgres 16 on localhost:5433
(set -a; . ./.env; set +a; cd api && go run .)             # API on :8080, migrates at boot
cd api && go test ./...      # database tests skip without TEST_DATABASE_URL
./scripts/go-test-ci.sh      # CI's run: fails if skipped tests differ from api/testdata/allowed-skips.txt
```

Without `DATABASE_URL` the API still serves trains, arrivals and planning;
sign-in and commutes are off. README "Local development" has the test database
setup.

## Where code lives

### Frontend: `src/`

- `main.js` is the bootstrap and the only place panels meet. `init()` creates
  the map, loads GTFS and the data files in parallel, builds every panel and
  wires them together. It owns URL routing (`syncFromUrl`, `pushState`,
  `popstate`) and which panel covers which. When the station or line data
  fails to load, `keepsPrebuilt` leaves a pre-built page's panel in place
  instead of taking it over, and Back or Forward into one reloads it (#176,
  #181).
- `core/` is pure logic with no DOM and no MapLibre, and holds almost every
  test target: GTFS parsing, URLs (`slugs.js`), arrivals, alert text, train
  motion, car position, line order, trip paths, page metadata. `place-card.js`
  and `page-meta.js` return HTML strings, and the build scripts import them too.
- `ui/` holds DOM components. Each exports `buildX(container, …, handlers)`,
  which creates its elements, wires its own listeners and returns a small handle
  (`{ panel, dismiss }`, `{ input, setValue, clear }`). `verify-page.js` and
  `reset-password-page.js` are separate pages that `init()` loads with
  `import()`.
- `scene/` holds MapLibre sources and layers: `renderer.js` (the map, stations,
  route lines, trip path), `train-layer.js` (animated trains), `entrances.js`,
  `platform-layer.js`, `hit-test.js` (tap targets).
- `data/embedded.js` is fallback data so the map draws with no network.
- `not-found.js` is the 404 page's script, a second Rollup entry in
  `vite.config.js`. It imports nothing on purpose; its header says why.
- `styles.css` is the one stylesheet.
- `index.html` is the shell. Its `<!-- search-home: -->` and
  `<!-- place-panel: -->` comments mark where the page build inserts HTML.

### Static data: `public/`

`scripts/download-gtfs.sh` writes `public/gtfs/*.txt`, `stations.json`,
`entrances.json` and `line-order.json`. It runs before `dev` and `build`, skips
when the files exist, and git ignores them all. It writes `line-order.json`
last, so that file marks a complete run: once a refresh has downloaded the new
zip, it deletes `line-order.json` first, and a refresh that fails partway
downloads everything again on the next run (#180). Committed data:
`platforms.json` (OpenStreetMap), `car-positions.json`, icons, manifest,
`robots.txt`.

`robots.txt` blocks nothing the app loads. Googlebot obeys it for the files a
page fetches too, so a blocked data file makes Google render the fallback map
(#174). `vercel.json` keeps the data files out of search results instead, with
an `X-Robots-Tag: noindex` header on `/gtfs/` and on every `.json` file.

### Build and ops scripts: `scripts/`

- `build-seo-pages.mjs` runs after `vite build`. It writes
  `dist/station/<slug>/index.html`, `dist/line/<id>/index.html`, the home
  panel, `dist/404.html` and `dist/sitemap.xml`, all from `core/place-card.js`
  and `core/page-meta.js`.
- `verify-build.mjs` fails the build if data or pages are missing.
- `build-architecture.mjs` reads routes, handlers, tables, jobs and outside
  hosts from the code and generates the architecture map.
- `check-metrics.mjs` holds the API's alert rules (CI runs it every 30 min).
- `measure-startup.mjs` is the Playwright startup probe.
- `build-*-fixture.mjs` regenerate `tests/fixtures/`.
- A script that tests import runs its main code only behind
  `if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)`,
  so an import doesn't run it and a folder path with a space still works
  (#180).

### API: `api/`

One flat Go `package main`. Files are grouped by area, each with its
`_test.go` beside it.

- `main.go` registers routes with method patterns (`"GET /api/plan"`) and the
  middleware chain (metrics → CORS → rate limit → body limit → gzip), then
  starts the background refreshers.
- `feeds.go`, `vehicles.go`, `arrivals.go`, `departures.go`: GTFS-RT polled
  every 30s into an in-memory cache.
- `alerts.go`: the service alert cache.
- `gtfs.go`, `timetable.go`, `raptor.go`, `plan.go`: the static feed, the
  timetable, the RAPTOR router and `GET /api/plan`.
- `auth.go`, `auth_handlers.go`, `google.go`, `email.go` (Resend): accounts.
  The API issues its own JWTs; Google sign-in is verified server-side.
- `commute_handlers.go`, `feature_handlers.go`: saved commutes and feature
  flags.
- `store.go` is the interface and `pg_store.go` the pgx version. `db.go` embeds
  `migrations/*.sql` and applies them at boot. A new migration takes the next
  number and needs both `up` and `down` files.
- `openapi.yml` is the API spec.
- Exactly one Fly machine (`--ha=false`): the caches live in the process, so a
  second machine would poll MTA on its own and serve different data.

### Everything else

- `tests/unit/` has one test file per module, and `tests/fixtures/` their data.
- `docs/phase-12-plan.md` is the engineering plan for Phase 12 (README §21):
  the agent's shape, budgets and failure handling, evals and tickets. Read it
  before starting that phase.
- `docs/architecture.{json,html}` are generated. Don't edit them by hand.
  `pages.yml` publishes the HTML to GitHub Pages.
- `vercel.json`: the CSP and security headers, rewrites for `/verify` and
  `/reset-password`, `trailingSlash: false`, asset caching, `/status`.
- `.github/workflows/`:
  - `deploy.yml`: JS tests and the architecture check, startup probes, Go
    tests against a Postgres service, and the Fly deploy on `master`.
  - `metrics-check.yml`: every 30 min.
  - `feed-check.yml`: MTA feed invariants, weekly.
  - `govulncheck.yml`: known vulnerabilities in the API's Go code, on PRs,
    master pushes and weekly. Not a required check.
  - `pages.yml`: publishes the architecture map.
- `incidents/` holds incident write-ups, from `template.md`.
- `AGENTS.md` is Codex's instructions. It points here and adds only Codex's
  role (see Codex below), so conventions live in this file alone.
- `grafana/` holds the API dashboard.

## Patterns and rules

- **Pure core, thin DOM.** Tests run in Node with no DOM (no jsdom). Put
  decisions in `core/` or in an exported pure helper, like `filterStations` or
  `idsFor` in `ui/search.js`. Test those, and check the DOM wiring in a browser.
- **CI has no GTFS data.** A test that reads `public/gtfs/` or `stations.json`
  uses `describe.skipIf(!data)`. Confirm it on a copy of only the tracked files.
- **One source for panel HTML.** The app and the pre-built pages both render
  station and line panels from `core/place-card.js`. Change it there.
- **URLs** are `/station/<complexId>-<slug>` and `/line/<routeId>` in lower
  case. Only `core/slugs.js` builds or parses them, and the app reads only the
  id.
- **CSP.** `script-src 'self'` plus Google sign-in. No inline scripts and no
  `on*=` attributes in markup, which production blocks silently;
  `tests/unit/no-inline-handlers.test.js` fails on them. Attach handlers with
  `addEventListener`. A new outside host goes in the CSP in `vercel.json`.
- **The API base URL** comes only from `core/config.js`.
- **One Escape closes one thing (#145).** A keydown listener calls
  `preventDefault()` only when it used the key, and returns early on
  `e.defaultPrevented`.
- **Feature flags.** `hasFeature(name)` in `core/features.js` reads
  `/api/features`, backed by the Postgres `features` table. Pro features gate
  on these and are all free during development.
- **Previews** call the production API. Stadia serves tiles only to
  localexpress.nyc, so on a preview the map never finishes loading and the
  error screen covers the page after the 20 s load timeout. Panels work before
  then. Check the map itself on a local build or in production.
- **Local serving differs from Vercel.** macOS paths are case-insensitive and
  Vercel's are not, so `/line/G` works locally and is a 404 in production.
- **Comments** say what a function is for and why, at a high level, often with
  the ticket (`#152`). No step-by-step comments inside function bodies.
- **American English** in code, comments, tests and PRs.

## When you change…

| Change | Also |
|---|---|
| A route, handler, migration, background job, outside host or `vercel.json` header | `npm run arch`, and commit `docs/architecture.{json,html}` and `README.md`. CI fails if they're stale. |
| Station or line panel content | Edit `core/place-card.js`. The build regenerates every page. |
| A static data file's format | Its script under `scripts/`, plus `scripts/verify-build.mjs` |
| A Go test that now skips, or no longer does | `api/testdata/allowed-skips.txt` |
| A new outside origin | The CSP in `vercel.json` |
| A new data file the app fetches | Nothing if it's under `/gtfs/` or a `.json`; otherwise a noindex rule in `vercel.json`. `tests/unit/vercel-config.test.js` checks it. |
| Anything this file describes: a command, directory, pattern, dependency or workflow step | Update `CLAUDE.md` in the same PR |

## Git workflow

- `master` is production. It's protected: PRs only, and the three test jobs
  must pass.
- **Small fixes** branch from `master` and squash-merge into it.
- **Big features** use a `phase-N` branch:
  - Ticket PRs use `--base phase-N` and squash-merge.
  - The phase PR merges into `master` with a merge commit.
  - Its body lists `Closes #…` for every issue, since GitHub only closes issues
    on merges into `master`.
  - Before it merges, check `CLAUDE.md` against everything the phase changed.
- Every PR body has a Testing section: automated, manual happy path, each
  degraded state, regression.
- Before a ticket PR or small fix merges, `/codex review` checks it against its
  base. Before a phase PR merges, `/review` covers the whole phase (see Codex).
- No `Co-Authored-By`, `Claude-Session` or "Generated with Claude Code" lines
  in commits or PR bodies.
- README "Branches and releases" has the commands.

## gstack

Installed: the core skills (`/review`, `/qa`, `/gstack-ship`, `/plan-eng-review`
and the rest) plus `/browse`, `/health`, `/test-audit` and `/codex`. `/cso` and
`/investigate` no longer exist; for a security audit, ask for one in plain words.

Use `/browse` for all web browsing. Never use `mcp__claude-in-chrome__*` tools
directly. Its headless Chromium has no WebGL, so the app shows its "Something
went wrong loading the map" screen there. For checks that need the map, drive a
build with Playwright from `node_modules` (it has WebGL), as
`scripts/measure-startup.mjs` does.

## Codex

Codex is a second reviewer and plan critic, a different model checking Claude's
work. By default it doesn't build: Claude Code writes the code and runs the
tests, builds and browser checks. The exception is a ticket handed to Codex on
purpose (Parallel work below), which follows `AGENTS.md`'s Building rules.
Codex reads `AGENTS.md`, which sends it here and adds its own rules. Everything Codex finds is a recommendation; Claude
checks each finding against the code before acting on it, and the user decides.

| Stage | Command | What it does |
|---|---|---|
| Plan | `/codex <the plan, or a question about it>` | Before the user approves pseudocode, Codex lists the assumptions the plan rests on and checks them against the code and the real data. |
| Ticket PR | `/codex review` | After the handoff and before the merge, Codex reviews the branch against its base (`phase-N`, or `master` for a small fix). `/codex challenge` is the adversarial version, for risky changes. |
| Phase PR | `/review` | gstack's review runs Codex as one of its reviewers on the whole phase diff before it merges into `master`. |
| Parallel work | T3 Code `delegate_task` to Codex | Optional: one ticket in its own worktree while Claude does another. Same rules: pseudocode first, and the user runs git. |

`/codex` runs `codex exec` from this Claude thread, so it shows in T3 as a
shell command with its output, not as a thread of its own. A delegated task gets
its own Codex thread in T3. Codex runs on the user's ChatGPT plan.
