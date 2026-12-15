# Local Express — Product Design Document

**Version:** 3.0  
**Author:** Alex Sung  
**Status:** Active development  
**Repository:** github.com/alsung/nyc-subway-3d

---

## Local development

You need Node 20+, and for the full stack also Go 1.27 and Docker. `npm run dev` downloads the static GTFS feed on its first run.

**Frontend only, against production.** The map, arrivals and trip planner work with no local API:

```bash
npm install
VITE_API_BASE=https://nyc-subway-api.fly.dev npm run dev   # http://localhost:5173
```

**Full stack.** Postgres runs in Docker on port **5433**; the API applies its migrations on startup.

```bash
cp .env.example .env              # then set JWT_SECRET to the output of: openssl rand -hex 32
docker compose up -d              # Postgres on localhost:5433
(set -a; . ./.env; set +a; cd api && go run .)   # API on http://localhost:8080
npm run dev                       # in another terminal; Vite reads .env itself
```

With `DEV_AUTO_VERIFY=true` (the default in `.env.example`), new email accounts are verified without sending mail, so `RESEND_API_KEY` can stay empty. Without `DATABASE_URL` the API still serves live trains and planning, but sign-in and saved commutes are off.

**Tests.**

```bash
npm test                          # frontend unit tests
cd api && go test ./...           # API tests; the database tests skip without TEST_DATABASE_URL
```

The database tests add and remove their own rows and briefly alter tables, so give them their own database rather than your dev one:

```bash
docker compose exec db createdb -U localexpress localexpress_test   # once
cd api && TEST_DATABASE_URL='postgres://localexpress:localexpress@localhost:5433/localexpress_test?sslmode=disable' \
  go test ./...
```

`npm run arch` regenerates the architecture map in `docs/` after changes to routes or their callers.

---

## Table of Contents

1. [Product Summary](#1-product-summary)
2. [Problem Statement](#2-problem-statement)
3. [Competitive Landscape](#3-competitive-landscape)
4. [Why This Is a 2D Map](#4-why-this-is-a-2d-map)
5. [Use Cases](#5-use-cases)
6. [Architecture Overview](#6-architecture-overview)
7. [Technology Stack](#7-technology-stack)
8. [Phase Roadmap](#8-phase-roadmap)
9. [Phase 1 — Static 3D Map](#9-phase-1--static-3d-map)
10. [Phase 2 — Live Arrivals](#10-phase-2--live-arrivals)
11. [Phase 3 — Live Train Positions](#11-phase-3--live-train-positions)
12. [Phase 4 — Real Trains + Station LOD](#12-phase-4--real-trains--station-lod)
13. [Phase 5 — Go API Server (Fly.io)](#13-phase-5--go-api-server-flyio)
14. [Phase 6 — Performance, Service Alerts + Mobile](#14-phase-6--performance-service-alerts--mobile)
15. [Phase 7 — Map Legibility + Station Detail](#15-phase-7--map-legibility--station-detail-)
16. [Phase 8 — Trip Planner + Car Positioning](#16-phase-8--trip-planner--car-positioning)
17. [Phase 8.5 — Production Operations](#17-phase-85--production-operations)
18. [Phase 9 — User Accounts](#18-phase-9--user-accounts)
19. [Phase 10 — Security Hardening + Monitoring](#19-phase-10--security-hardening--monitoring)
20. [Phase 11 — SEO + Shareable URLs](#20-phase-11--seo--shareable-urls)
21. [Phase 12 — Ask in Plain English](#21-phase-12--ask-in-plain-english)
22. [Phase 13 — Push Notifications and Commute Intelligence](#22-phase-13--push-notifications-and-commute-intelligence)
23. [Phase 14 — Mobile App](#23-phase-14--mobile-app)
24. [Phase 15 — Multi-Modal Routing](#24-phase-15--multi-modal-routing)
25. [Phase 16 — Accessibility Routing](#25-phase-16--accessibility-routing)
26. [Monetization](#26-monetization)
27. [Data Sources](#27-data-sources)
28. [API Reference](#28-api-reference)
29. [Test Strategy](#29-test-strategy)
30. [Deployment](#30-deployment)
31. [Out of Scope](#31-out-of-scope)
32. [Future Ideas](#32-future-ideas)

---

## 1. Product Summary

Local Express (localexpress.nyc) is a browser-based, real-time visualization of the New York City subway system. It renders all 27 lines, 496 stations, and active train positions on a geographically accurate map built with MapLibre GL JS. The map is the primary interface — not a supplementary view bolted onto a list-based app.

It is deliberately a plan view. The project spent its first six phases as a 3D scene and measured its way out of it; section 4 records what was tried, what it cost, and why a flat map turned out to be the better product.

The project solves real rider problems: planning trips, knowing when to leave, knowing which car to board for the fastest exit, understanding how service disruptions cascade through the system, and navigating accessibly. It does all of this on a spatial canvas that shows the full system simultaneously — something no existing app provides.

The long-term goal is to become a standalone transit product for NYC riders — whether independently, through partnership with the MTA, or as part of a team working on urban mobility. The architecture generalizes to any city with GTFS-RT feeds.

---

## 2. Problem Statement

The NYC subway is used by ~3.6 million riders daily. Despite the existence of numerous transit apps, riders consistently face the same unresolved friction:

**Trip planning is app-siloed.** Citymapper and Google Maps give you routes but no spatial context. You can't see the system — only your slice of it.

**Car and exit positioning is a separate lookup.** Exit Strategy NYC solves this well in isolation, but it's disconnected from the trip plan. You look up your route in one app, then switch to another to figure out which car to board. Nobody has combined these into a single flow.

**Delays are communicated as lists.** The MTA app shows a text list of affected lines. Riders cannot see how a signal failure on the F at York Street creates a cascade of delays on adjacent lines. A spatial view makes this immediately legible.

**Accessibility is an afterthought.** Only 28% of stations are ADA compliant. No mainstream app lets you plan a route that only uses working elevators, and real-time elevator outage data is publicly available but rarely surfaced at trip-planning time.

**Weekend service changes are opaque.** Planned work restructures service significantly every weekend. Understanding what's running requires reading paragraph-length alerts rather than seeing the map reconfigure itself.

---

## 3. Competitive Landscape

| App | Strengths | What's missing |
|---|---|---|
| MTA official app | First-party data, live arrivals, service alerts, accessibility mode, trip planning | 2D schematic only, no spatial system view, car positioning limited to LIRR/MNR |
| Citymapper | Car positioning for transfers, multi-modal, step-by-step | No system-wide view, mobile-only |
| Exit Strategy NYC | Best-in-class car/door positioning for all 469 stops, works offline | Static, no live data, no trip planning, iOS-only pricing |
| Google Maps | Familiar UX, multi-modal, widely trusted | No live train positions, no car positioning, no system-wide view |
| AP Transit | 3D visualization, real-time | No trip planning, no car positioning, less polished |
| Transit app | Live arrivals, good nearby view, multi-modal | No system-wide map, no car positioning |
| Subway Now | Live map, clean UI | 2D only, no trip planning, no car positioning |

**The gap this project fills:** a browser-based tool that combines a system-wide geographic view, live GTFS-RT data, trip planning, and car/exit positioning in one interface. Every competitor that shows the whole system draws it as a schematic; every competitor with live data shows it a station at a time. This shows every running train on real geography at once.

---

## 4. Why This Is a 2D Map

This project began as a 3D scene and ran that way through Phase 7. Three.js rendered the routes as tubes above zoom 14, Maplibre drew flat lines below it, and the camera tilted to 56 degrees as you approached. All of that is gone. The reasoning is recorded here because "we tried 3D and it didn't work" is the kind of claim that gets relitigated every year, and because the measurements are more interesting than the conclusion.

**What 3D was supposed to buy.** Exactly one thing that a plan view cannot show: that one line passes beneath another. Everything else — geography, live positions, the shape of the network — a flat map shows at least as well. So the whole case rested on depth being legible.

**Building extrusions.** Prototyped and rejected on frame cost. The measurement was initially wrong in a way worth recording: counting `requestAnimationFrame` ticks reported 119 fps for every configuration, because rAF runs whether or not the map redraws. Counting Maplibre `render` events gave real numbers, and the extrusions were not affordable.

**Platform depth as extrusions.** Blocked outright by the renderer. `fill-extrusion-base` and `fill-extrusion-height` both carry `minimum: 0` in Maplibre's style spec, so a fill extrusion cannot descend below ground. Platforms shipped as flat footprints instead, which is what they still are.

**Tube depth — the measurement that settled it.** OpenStreetMap tags a `level` on 476 of 496 stations, which is enough to give every route a depth at every station and interpolate between them. Before building a renderer, the legibility was worked out analytically:

```
screen separation / tube width  =  sin(pitch) x depth difference / 12 m
```

Both terms scale with pixels-per-meter, so **the ratio is independent of zoom**, and pitch caps at 56 degrees. One level of separation — six meters, the convention used for the depth model — is 41% of a tube's width at zoom 16, at zoom 17 and at zoom 18 alike. There is no camera position from which it reads. Getting one level to clear a full tube width would need roughly 14 meters per level, which puts a four-level station 56 m down and detaches it from its own ground-level marker: the same failure that killed the platform extrusion prototype.

The network-wide count was no kinder. Grouping intersections by place rather than by route pair — 7/E, 7/F, 7/FX and 7X/E at Court Sq are one crossing seen four ways — the entire system has **50 places** where two routes cross at more than 25 degrees with both depths known:

```
depth difference  < 6 m   17 places   invisible
                 6-12 m   17 places   overlapping
                12-18 m    6 places   readable
                 >= 18 m  10 places   clearly separated
```

Sixteen readable crossings, eleven of them elevated-over-underground. A feature that works in sixteen places is not a reason to carry a second renderer.

**What the same data said in favor of flat.** 274 of 1,130 route-km are elevated — about a quarter of the network. That is the one thing depth would have shown well, and it is also the one thing a rider can already see by looking out a window.

**What removing it bought.** One representation of a route instead of two, which retired a whole class of bug: highlighting and filtering each used to reach the tubes or the flat layer and not both, and both failures were silent because the half you touched looked correct at the zoom you were testing at. The `three` dependency left with it — 1.60 MB to 1.12 MB raw, 426 KB to 307 KB gzipped, a 28% cut. Trains became route bullets, which name the line a train belongs to; the boxes they replaced were colored by route and nothing else, so you could see a train but not which one.

**What would change this decision.** A data source giving real depths in meters rather than storey indices, combined with a reason to look at more than sixteen crossings. Neither exists today.

---

## 5. Use Cases

### UC-1: Morning commuter, late for work
Alex opens the app. He types "Penn Station" → "Grand Central." The map highlights the route. Live arrival times show the next 4/5/6 train leaves in 3 minutes. The result tells him: board the **4th car from the front** to exit at the uptown stairs at Grand Central. He makes the train.

### UC-2: Tourist, first time on the subway
A visitor from abroad opens the URL on their phone. They see the whole system at once and immediately understand the geographic relationship between Manhattan, Brooklyn, and Queens. They click Times Square. The popup shows 8 lines, next arrivals for each direction, and the exits at street level.

### UC-3: Rider encountering a service disruption
A signal failure is issued on the A/C/E at Jay St. The user sees affected line segments pulse red on the map. Their saved commute (Fulton St → 72nd St) shows a disrupted route and an alternate via the 2/3. They reroute before leaving the building.

### UC-4: Wheelchair user planning a trip
A rider who uses a wheelchair needs elevator-only navigation. They enable accessibility mode. The map dims all stations without working elevators. Their route is recalculated to avoid the inaccessible 14th St–Union Square (elevator broken) and route via 23rd St instead.

### UC-5: Late night rider on a weekend
It's 1am on Saturday. The user looks at the map and immediately sees that F/G service has been rerouted, the A is running local instead of express, and the L is not running at all. Visual diffs on the map show exactly which stops are being skipped and where shuttle buses replace service.

### UC-6: Developer or engineer exploring the codebase
A backend engineer looks at the GitHub repo to understand how the GTFS-RT protobuf pipeline is built, how the Go API server handles concurrent feed fetches with TTL caching, how the geo projection math works, and how the test suite is structured. The code is their product showcase.

---

## 6. Architecture Overview

The frontend is a static Vite build on Vercel (localexpress.nyc). The API is one Go machine, the Fly app `nyc-subway-api` in ewr, and it stores accounts in the Fly Postgres app `nyc-subway-db`.

**[Open the interactive architecture map](https://alsung.github.io/nyc-subway-3d/)** for every endpoint with its middleware chain, the tables, caches and third parties each handler touches, and every table column and key. The charts below are the service-level summary. `npm run arch` regenerates the map and the charts from the code, and CI fails when either is out of date.

<!-- arch:start -->
<!-- Generated by npm run arch from the code. Edits here are overwritten. -->
**Requests**

```mermaid
flowchart LR
    subgraph web["Browser · Vercel"]
        fe["Web app (Vite, MapLibre)<br/>53 modules"]
    end
    subgraph api["API · nyc-subway-api"]
        r_health["GET /health"]
        r_gtfs["GET /api/gtfs/{file}"]
        r_arrivals["GET /api/arrivals/{stationId}"]
        r_vehicles["GET /api/vehicles"]
        r_alerts["/api/alerts/*<br/>2 routes"]
        r_plan["GET /api/plan"]
        r_auth["/api/auth/*<br/>13 routes"]
        r_features["/api/features/*<br/>2 routes"]
        r_commutes["/api/commutes/*<br/>4 routes"]
        r_metrics["GET /metrics"]
    end
    subgraph mon["Monitoring"]
        x_fly_health["Fly health check<br/>every 15s"]
        x_uptimerobot["UptimeRobot"]
        x_fly_prom["Fly managed Prometheus"]
    end
    subgraph mem["In-memory caches (API)"]
        c_alerts(["Service alerts cache"])
        c_feeds(["Real-time feed cache"])
        c_gtfsFiles(["Static GTFS files"])
        c_features(["Feature flag cache"])
        c_timetable(["RAPTOR timetable"])
    end
    subgraph pg["Postgres · nyc-subway-db"]
        t_commutes[("commutes<br/>PK id")]
        t_refresh_tokens[("refresh_tokens<br/>PK id")]
        t_users[("users<br/>PK id")]
        t_verification_tokens[("verification_tokens<br/>PK id")]
        t_features[("features<br/>PK name")]
    end
    subgraph ext["Third-party services"]
        x_google["Google Identity"]
        x_resend["Resend"]
        x_gforms["Google Forms (feedback)"]
        x_mta_web["mta.info alerts page (planned changes link)"]
        x_stadia["Stadia Maps"]
        x_vercel_analytics["Vercel Web Analytics"]
    end
    x_fly_health -->|checks| r_health
    x_uptimerobot -->|checks| r_health
    fe --> r_arrivals
    fe --> r_vehicles
    fe --> r_alerts
    fe --> r_plan
    fe --> r_auth
    fe --> r_features
    fe --> r_commutes
    x_fly_prom -->|scrapes| r_metrics
    r_health -.-> c_alerts
    r_health -.-> c_feeds
    r_gtfs -.-> c_gtfsFiles
    r_arrivals -.-> c_feeds
    r_vehicles -.-> c_feeds
    r_alerts -.-> c_alerts
    r_plan -.-> c_features
    r_plan -.-> c_feeds
    r_plan -.-> c_timetable
    r_auth -->|writes| t_commutes
    r_auth -->|writes| t_refresh_tokens
    r_auth -->|reads, writes| t_users
    r_auth -->|writes| t_verification_tokens
    r_auth --> x_google
    r_auth --> x_resend
    r_features -->|writes| t_features
    r_features -.-> c_features
    r_commutes -->|reads, writes| t_commutes
    r_commutes -.-> c_features
    fe --> x_gforms
    fe --> x_google
    fe --> x_mta_web
    fe --> x_stadia
    fe --> x_vercel_analytics
    t_refresh_tokens -.->|user_id| t_users
    t_verification_tokens -.->|user_id| t_users
    t_commutes -.->|user_id| t_users
```

**Background jobs**

```mermaid
flowchart LR
    subgraph jobs["Background jobs"]
        j_startFeedRefresher[["startFeedRefresher<br/>every 30s"]]
        j_startAlertsRefresher[["startAlertsRefresher<br/>every 60s"]]
        j_startFeatureCacheRefresher[["startFeatureCacheRefresher<br/>every 60s"]]
        j_startAccountCleanup[["startAccountCleanup<br/>every 1h"]]
        j_loadGTFSStatic[["loadGTFSStatic<br/>at boot"]]
        j_runMigrations[["runMigrations<br/>at boot"]]
        j_loadFeatures[["loadFeatures<br/>at boot"]]
    end
    subgraph ext["Third-party services"]
        x_mta_rt["MTA GTFS-RT feeds"]
        x_mta_alerts["MTA service alerts"]
        x_mta_static["MTA GTFS static (S3)"]
    end
    subgraph mem["In-memory caches (API)"]
        c_feeds(["Real-time feed cache"])
        c_alerts(["Service alerts cache"])
        c_features(["Feature flag cache"])
        c_gtfsFiles(["Static GTFS files"])
        c_timetable(["RAPTOR timetable"])
    end
    subgraph pg["Postgres · nyc-subway-db"]
        t_features[("features<br/>PK name")]
        t_refresh_tokens[("refresh_tokens<br/>PK id")]
        t_users[("users<br/>PK id")]
        t_verification_tokens[("verification_tokens<br/>PK id")]
    end
    x_mta_rt -->|fetches| j_startFeedRefresher
    x_mta_alerts -->|fetches| j_startAlertsRefresher
    x_mta_static -->|fetches| j_loadGTFSStatic
    j_startFeedRefresher -->|fills| c_feeds
    j_startAlertsRefresher -->|fills| c_alerts
    j_startFeatureCacheRefresher -->|fills| c_features
    j_startFeatureCacheRefresher -->|reads| t_features
    j_startAccountCleanup -->|writes| t_refresh_tokens
    j_startAccountCleanup -->|writes| t_users
    j_startAccountCleanup -->|writes| t_verification_tokens
    j_loadGTFSStatic -->|fills| c_gtfsFiles
    j_loadGTFSStatic -->|fills| c_timetable
    j_loadFeatures -->|fills| c_features
    j_loadFeatures -->|reads| t_features
```
<!-- arch:end -->

> **Historical:** [Phase 4 → Phase 5 Architecture](https://claude.ai/code/artifact/e7cddf84-f2a4-4b4d-925c-05fe26bef020) compares the Phase 4 proxy with the Phase 5 API server, including cost and setup time. It predates the move from Cloud Run to Fly.io; see the decision record below.

---

## 7. Technology Stack

| Technology | Layer | Use case |
|---|---|---|
| Maplibre GL JS v5 | Frontend / map | Every pixel of the map: tiles, camera, route lines, station circles, symbol labels, train bullets, queryRenderedFeatures for click |
| `src/core/polyline.js` | Frontend / geometry | Arc-length parameterized lat/lng polylines: `pointAt(u)`, `bearingAt(u)`, `nearestU()`. Replaced Three.js `CatmullRomCurve3` |
| Vite 5 | Build | Dev server with HMR, production bundler via Rollup |
| Vanilla JS (ES modules) | Frontend | All app logic as native ES modules; no framework overhead on a WebGL canvas |
| Vitest | Testing | Unit test runner for all `src/core/` modules; runs in Node, no DOM or browser needed |
| Go 1.27 | Backend | HTTP API server: arrivals, vehicles, trip planning, service alerts |
| log/slog | Backend | Structured JSON logging for each API request |
| sync.RWMutex | Backend | Thread-safe in-memory feed cache; concurrent reads, serialized writes |
| net/http/httptest | Backend testing | In-memory request/response testing without binding a port |
| MTA GTFS static | Data | `stops.txt` → stations, `routes.txt` → colors, `shapes.txt` → route geometry, `trips.txt` → shape-to-route mapping |
| MTA GTFS-RT | Data | 8 protobuf binary feeds updated every ~30s; `TripUpdate` for arrival times, `VehiclePosition` for train locations |
| Vercel | Infrastructure | Static frontend hosting; global CDN, deploys via Vercel's own Git integration |
| Fly.io | Infrastructure | Containerized Go app in `ewr`: the API server (`nyc-subway-api`, one always-on shared-cpu-1x/512MB machine) |
| Fly Postgres (Phase 9) | Database | `nyc-subway-db` in `ewr`: users, refresh and verification tokens, saved commutes, feature flags |
| Google Identity Services (Phase 9) | Auth | Google sign-in button; the API verifies the ID token and issues its own JWT, so there is no third-party auth service |
| Resend (Phase 9) | Email | Verification and password reset emails |
| Claude API (Phase 12) | AI | Tool-use agent layer for natural language transit queries |
| Web Push API (Phase 13) | Notifications | Push notifications for departure alerts and delay warnings via service worker, with no vendor dependency |
| GitHub Actions | CI/CD | Pipeline: JS tests → build → deploy frontend → Go tests → deploy backend |

---

## 8. Phase Roadmap

As of 2026-12-08, Phases 1–11 are complete. The phase numbers here match the GitHub issues (`P10-x`, `P11-x`, label `phase:11`). Phases 12–16 are planned but have no issues yet. Phases 12 and 13 swapped places on 2026-12-08: asking in plain English doesn't need push, and the proactive commute features moved to the push phase, since a message the rider didn't ask for needs push to reach them.

| Phase | Name | Status | Key deliverable |
|---|---|---|---|
| 1 | Static 3D Map | Complete | All lines + stations rendered from GTFS data, 2D/3D toggle, station search, line filter |
| 2 | Live Arrivals | Complete | Real protobuf decoding, next arrivals per station/direction from 8 GTFS-RT feeds |
| 3 | Live Train Positions | Complete | Real vehicle positions from GTFS-RT, interpolated between stops on route curves |
| 4 | Real Trains + Station LOD | Complete | Station complexes, major/minor LOD circles, two-column arrival popup, real train sync |
| 5 | Go API Server (Fly.io) | Complete | Go API server on Fly.io; server-side protobuf parsing, shared in-memory cache, clean JSON endpoints |
| 6 | Performance, Service Alerts + Mobile | Complete | Startup performance, popup state clarity, MTA service alerts, station badges, arrivals redesign, responsive layout, PWA manifest, keyboard access |
| 7 | Map Legibility + Station Detail | Complete | Zoom-driven camera, basemap restraint, routes as flat Maplibre lines, parallel strands, station entrances, platform footprints |
| 8 | Trip Planner + Car Positioning | Complete | RAPTOR-based trip planner with realtime overlay; car positioning recommends front/middle/back based on destination exits |
| 8.5 | Production Operations | Complete | Deep health checks, UptimeRobot monitoring and public status page, feedback link, privacy note, incident template |
| 9 | User Accounts | Complete | Google sign-in and email/password on our own JWT auth, Postgres on Fly, saved commutes, account settings and deletion, feature flags |
| 10 | Security Hardening + Monitoring | Complete | Account deletion fixes, Postgres tests in CI, rate limiting, session and input hardening, CSP, alerts for server errors, disk and memory |
| 11 | SEO + Shareable URLs | Complete | Station and line URLs, pre-rendered station and line pages with a sitemap, real 404s and canonical URLs |
| 12 | Ask in Plain English | Planned | Claude API tool-use agent; trip and service questions asked in plain English, answered from live arrivals, alerts and the trip planner |
| 13 | Push Notifications + Commute Intelligence | Planned | Departure reminders, delay alerts and proactive commute suggestions scoped to saved routes and commute windows (Pro) |
| 14 | Mobile App | Planned | Native shell over the web app; homescreen presence, push notification support, offline schedules |
| 15 | Multi-Modal Routing | Planned | Citibike, bus, and walking legs in the trip planner; street-level routing for first/last mile |
| 16 | Accessibility Routing | Planned | Elevator-aware step-free directions; real-time elevator outage integration |

---

## 9. Phase 1 — Static 3D Map

### Goal
Render the complete NYC subway system — all lines, all stations — in a geographically accurate 3D scene. Work entirely from public GTFS static data. No live feeds required. The app must be usable immediately on load without any server setup.

### Scope
- Parse MTA GTFS static files (`stops.txt`, `routes.txt`, `shapes.txt`, `trips.txt`)
- Project lat/lng coordinates into Three.js XZ world space using cosine-corrected geo projection
- Render each route as a `TubeGeometry` spline along `CatmullRomCurve3` waypoints
- Render each station as a colored `CylinderGeometry` at accurate geographic position
- Smooth 2D ↔ 3D camera toggle with eased tween
- Station search with fly-to camera animation
- Line filter chips (toggle per-line visibility)
- Simulated trains animating along routes (placeholder for Phase 3)
- Embedded fallback data so the app renders with no server needed

### File Structure
```
nyc-subway-3d/
├── index.html
├── package.json
├── vite.config.js
├── vercel.json
├── .gitignore
├── .github/workflows/
│   └── deploy.yml       # test, build, deploy frontend + API
│   └── fly.toml
├── public/
│   └── gtfs/            # MTA GTFS files (downloaded by npm run gtfs in CI)
│       ├── stops.txt
│       ├── routes.txt
│       ├── shapes.txt
│       └── trips.txt
├── src/
│   ├── styles.css
│   ├── main.js          # entry point, wires all modules together
│   ├── core/            # pure logic — no DOM, no Three.js, fully testable
│   │   ├── geo.js           # lat/lng ↔ XZ projection, haversine, downsample
│   │   ├── gtfs-parser.js   # CSV parser + GTFS file parsers + station complexes
│   │   ├── gtfs-loader.js   # fetch GTFS files or fall back to embedded
│   │   ├── rt-loader.js     # fetch vehicles + arrivals from the Go API
│   │   ├── rt-parser.js     # decode protobuf, build arrival index
│   │   └── color.js         # contrast color, hexToRGB
│   ├── data/
│   │   └── embedded.js      # fallback station/route constants
│   ├── scene/           # Three.js + Maplibre — no business logic
│   │   ├── renderer.js      # Maplibre map, Three.js custom layer, station circles
│   │   ├── lines.js         # TubeGeometry per route
│   │   └── trains.js        # InstancedMesh trains + arc-length interpolation
│   └── ui/              # DOM manipulation only
│       ├── camera.js        # orbit controls, tween, setView()
│       ├── filter.js        # line chip toggles
│       ├── popup.js         # two-column station arrival popup
│       └── search.js        # search input + fly-to
└── tests/
    └── unit/
        ├── geo.test.js
        ├── gtfs-parser.test.js
        └── color.test.js
```

### Implementation Details

#### Geo projection (`src/core/geo.js`)
```
geoToXZ(lat, lng):
  x = (lng - CENTER.lng) × SCALE × cos(CENTER.lat × π/180)
  z = -((lat - CENTER.lat) × SCALE)

CENTER = { lat: 40.730, lng: -73.960 }   // midtown Manhattan
SCALE  = 1200                              // ~200×200 Three.js unit canvas
```
The cosine correction on longitude compensates for the fact that degrees of longitude are shorter at 40°N than at the equator (~75km per degree vs 111km). Without this, the map would be horizontally stretched.

#### GTFS parsing (`src/core/gtfs-parser.js`)
Four-stage pipeline:
1. `parseRoutes(routesText)` → `{ [routeId]: { color, name } }`
2. `parseStops(stopsText)` → `{ stations[], childToParent{} }` — keeps `location_type=1` (parent stations) and orphan stops; excludes platforms and entrances
3. `parseShapes(shapesText)` → `{ [shapeId]: [{lat, lng, seq}] }` — sorted by `shape_pt_sequence`
4. `parseTripsToRouteShapes(tripsText, shapePoints)` → `{ [routeId]: [[lat,lng]...] }` — picks the longest shape per route

#### Route rendering (`src/scene/lines.js`)
```
points = coords.map(geoToXZ)                 // project to world space
sampled = downsample(points, 300)            // cap at 300 for GPU budget
curve = CatmullRomCurve3(sampled)            // smooth spline
tube = TubeGeometry(curve, segments, 0.11, 5) // rendered tube
```

#### Camera system (`src/ui/camera.js`)
Orbit camera with spherical coordinates `(θ, φ, r)`. Mouse drag updates θ and φ, scroll wheel updates r. `tweenTo(pos, look)` animates between positions using ease-in-out quadratic over 900ms. `setView('2d')` positions camera at `(0, 75, 0.01)` for top-down; `setView('3d')` at `(-28, 38, 44)` for perspective.

### Test Cases — Phase 1

#### `geo.test.js`
| Test | Assertion |
|---|---|
| Map center projects to (0, 0) | `geoToXZ(40.730, -73.960)` → `{x≈0, z≈0}` |
| East is positive X | lng `-73.9` produces higher x than `-74.0` |
| North is negative Z | lat `40.8` produces lower z than `40.6` |
| Cosine correction applied | 1° longitude produces smaller x than 1° latitude produces z |
| Times Square is west and north of center | x < 0, z < 0 for `(40.7558, -73.9879)` |
| Round-trip inverse projection | `xzToGeo(geoToXZ(lat,lng))` recovers original within 5 decimal places |
| Haversine Times Sq → Grand Central | ~0.8–1.0 km |
| Haversine symmetry | `d(A,B) === d(B,A)` |
| Downsample reduces to ≤ maxPoints+1 | 1000 points → ≤ 301 at maxPoints=300 |
| Downsample preserves first and last point | Always |

#### `gtfs-parser.test.js`
| Test | Assertion |
|---|---|
| `parseCSV` handles UTF-8 BOM | Header row parsed correctly |
| `parseCSV` handles CRLF line endings | Rows parsed correctly |
| `parseCSV` handles quoted fields with commas | Field not split on interior comma |
| `parseCSV` skips blank lines | Row count excludes empty lines |
| `parseRoutes` prefixes color with # | `EE352E` → `#EE352E` |
| `parseRoutes` falls back to `MTA_ROUTE_COLORS` | Blank `route_color` uses hardcoded map |
| `parseStops` includes parent stations (type=1) | `location_type=1` stops in results |
| `parseStops` includes orphan stops | Stops with no parent and `location_type != 2` included |
| `parseStops` excludes platforms (type=0 with parent) | Child platforms excluded |
| `parseStops` excludes entrances (type=2) | Station entrances excluded |
| `parseStops` builds `childToParent` map | `123N → 123` populated |
| `parseShapes` sorts by sequence | Points ordered by `shape_pt_sequence` |
| `parseTripsToRouteShapes` picks longest shape | Route A uses `A_NORTH` (3 pts) over `A_SHORT` (2 pts) |
| `parseGTFS` integration | Returns all three expected keys |
| `MTA_ROUTE_COLORS` covers all major lines | 1,4,A,B,F,G,J,L,N,7,S all present |
| All colors are valid hex | `/^#[0-9A-Fa-f]{6}$/` match |

#### `color.test.js`
| Test | Assertion |
|---|---|
| N/Q/R yellow → `#000` | Bright yellow needs dark text |
| A/C/E blue → `#fff` | Dark blue needs light text |
| 1/2/3 red → `#fff` | Red needs light text |
| White → `#000` | |
| Black → `#fff` | |
| Works without `#` prefix | `'FCCC0A'` same as `'#FCCC0A'` |
| L line gray → `#000` | Light gray needs dark text |
| `hexToRGB('#FFFFFF')` → `{r:255,g:255,b:255}` | |
| `hexToRGB('#000000')` → `{r:0,g:0,b:0}` | |

---

## 10. Phase 2 — Live Arrivals

### Goal
Replace simulated arrival data with real MTA GTFS-RT data. Station popups show actual next arrival times pulled from 8 parallel protobuf feeds every 30 seconds.

### Scope
- Add `gtfs-realtime-bindings` for protobuf decoding in the browser
- Decode all 8 MTA GTFS-RT feeds in parallel via `Promise.allSettled`
- Normalize directional stop IDs (`127N`/`127S` → `127`) for parent station matching
- Build arrival index: `{ [stopId]: [{routeId, direction, minutes, tripId}] }`
- Refresh every 30s; show staleness indicator if feed is >90s old
- Update phase status badge in UI stats bar

### Key Implementation Notes

#### Stop ID normalization
MTA uses directional stop IDs: `127N` = Times Square northbound platform, `127S` = southbound. Parent station ID from `stops.txt` is `127`. The arrival index must be keyed on both the directional and parent IDs.

```js
const parentId = stopId.replace(/[NS]$/, '')
index[stopId] = [...entries]
index[parentId] = [...entries]   // allows lookup by either
```

#### Lazy per-station fetch
```js
const arrivals = await fetch(`/api/arrivals/${stationId}`)
  .then(r => r.ok ? r.json() : [])
```

#### Arrival filtering
Discard arrivals that are: more than 60 seconds in the past, more than 60 minutes in the future, or missing both `arrival.time` and `departure.time`. Sort remaining by seconds away.

### Test Cases — Phase 2

| Test | Type | Assertion |
|---|---|---|
| Stop ID normalization strips N/S suffix | Unit | `'127N'.replace(/[NS]$/, '')` === `'127'` |
| Stop ID normalization leaves non-directional IDs unchanged | Unit | `'A27'` unchanged |
| Arrival index keyed on both directional and parent | Unit | Both `index['127N']` and `index['127']` populated |
| Arrivals sorted by seconds | Unit | Ascending sort on `seconds` field |
| Past arrivals filtered out | Unit | `secondsAway < -60` excluded |
| Far-future arrivals filtered out | Unit | `secondsAway > 3600` excluded |
| `Promise.allSettled` — one feed failure does not fail others | Integration | 7/8 feeds succeed despite one rejection |
| Stale indicator triggers at 90s | Unit | `Date.now() - lastUpdate > 90000` → stale class applied |

---

## 11. Phase 3 — Live Train Positions

### Goal
Replace simulated trains with real vehicle positions from the GTFS-RT `VehiclePosition` feed. Trains are positioned accurately on their routes and move smoothly between GTFS-RT update cycles.

### Scope
- Parse `VehiclePosition` entities from decoded feeds
- Map `routeId` → `CatmullRomCurve3` for position interpolation
- Match vehicle stop ID to nearest point on route curve using arc-length sampling
- Orient train mesh along track tangent
- Switch from individual `BoxGeometry` meshes to `InstancedMesh` for performance
- Display train count in stats bar

### Key Implementation Notes

#### Arc-length-uniform position sampling
GTFS-RT `VehiclePosition` gives a `currentStopSequence` and `stopId`. Trains are positioned on the route curve by finding the arc-length fraction that minimizes distance to the matched stop's geographic coordinates.

```js
// True arc-length sampling (NOT curve.getSpacedPoints which is t-uniform):
for (let i = 0; i <= SAMPLE_COUNT; i++) {
  const pt = curve.getPointAt(i / SAMPLE_COUNT)  // arc-length fraction
  // find closest sample to station coordinates
}
// Convert best arc-length fraction → t parameter for tangent calculation:
const t = curve.getUtoTmapping(bestI / SAMPLE_COUNT)
```

`getSpacedPoints` is t-uniform, not arc-length uniform, and clusters samples near low-curvature segments. `getPointAt` is the correct method.

#### InstancedMesh for performance
~400–600 trains run simultaneously. Individual meshes = 400–600 draw calls per frame. `InstancedMesh` = 1 draw call for all trains of the same line color.

```js
const mesh = new THREE.InstancedMesh(trainGeo, trainMat, MAX_TRAINS)
// Per frame:
trains.forEach((t, i) => {
  matrix.setPosition(t.position)
  matrix.makeRotationY(t.bearing)
  mesh.setMatrixAt(i, matrix)
})
mesh.instanceMatrix.needsUpdate = true
```

One `InstancedMesh` per line color (23 lines = 23 draw calls, not 600).

### Test Cases — Phase 3

| Test | Type | Assertion |
|---|---|---|
| `t` clamped to [0,1] during interpolation | Unit | Progress > 1 does not extrapolate beyond route end |
| Interpolation returns midpoint at progress=0.5 | Unit | Position is halfway between two known stops |
| InstancedMesh count matches active train count | Integration | `mesh.count` === `vehiclePositions.length` |
| Bearing computed from tangent | Unit | `atan2(tangent.x, tangent.z)` matches expected heading |
| Stale vehicle positions discarded | Unit | Positions with `timestamp` > 120s old are excluded |

---

## 12. Phase 4 — Real Trains + Station LOD

### Goal
Make the map legible at every zoom level and ensure every train shown is a real one. Station rendering switches from Three.js geometry to Maplibre native layers. Same-name stations merge into a single dot at low zoom. Arrival data is split into a permanent north/south two-column view.

### Scope
- Replace Three.js `CylinderGeometry` station meshes with Maplibre native `circle` layers
- Two-tier LOD: merged station complexes below zoom 13, individual station circles at zoom 13+
- Major stations (≥3 routes) render larger than minor stations at all zoom levels
- Station complexes: group same-name stations into one centroid dot; popup merges arrivals from all constituent stations
- Arrival popup redesign: permanent two-column north/south split; no direction toggle
- Station name labels at zoom 13+
- Real train positions from GTFS-RT `VehiclePosition` (replacing simulated trains)
- GTFS static files downloaded in CI before build (`npm run gtfs`); removed from gitignore

### Key Implementation Notes

#### Station complex merging (`src/core/gtfs-parser.js`)
```
buildStationComplexes(stations):
  group stations by s.name
  for each group:
    centroid.lat = mean(s.lat for s in group)
    centroid.lng = mean(s.lng for s in group)
    complex = { name, lat, lng, stationIds: [s.id, ...] }
  return complexes[]
```

Complexes are used for the low-zoom source. The `stationGroups` Map derived from complexes provides fast `stationId → siblings[]` lookup for merging arrivals from all platforms of a named station.

#### Maplibre two-tier LOD (`src/scene/renderer.js`)
Two GeoJSON sources, four circle layers:

```
source: 'station-complexes'  (maxzoom 13)
  layer: 'station-complexes-major'  minzoom 10, filter: major == 1
  layer: 'station-complexes-minor'  minzoom 11, filter: major == 0

source: 'stations'           (minzoom 13)
  layer: 'station-circles-major'   filter: major == 1
  layer: 'station-circles-minor'   filter: major == 0
  layer: 'station-labels'          symbol layer
```

`major` is stored as integer (1 or 0) in GeoJSON properties. Integer avoids Maplibre filter type coercion issues that occur when comparing strings to numbers.

#### Merged arrival lookup (`src/main.js`)
Click handler splits `feat.properties.stationIds` (pipe-separated string) to get all constituent IDs. `getArrivals` deduplicates by `tripId` across all sibling station arrival lists and returns a merged, sorted array.

#### Two-column arrival popup (`src/ui/popup.js`)
```
popup layout:
  .popup-line-select      // route pill row
  .popup-directions       // flex row
    .popup-dir-col        // Uptown / N column
    .popup-dir-divider    // 1px separator
    .popup-dir-col        // Downtown / S column
```

Both directions always visible; no toggle button. Each column shows up to 4 arrival times.

### Test Cases — Phase 4

| Test | Type | Assertion |
|---|---|---|
| `buildStationComplexes` groups stations by name | Unit | Two stations named "Times Sq-42 St" → one complex |
| Centroid is average of constituent lat/lng values | Unit | Complex lat/lng equals mean of member station coords |
| `stationIds` array contains all constituent IDs | Unit | Complex with 3 members → `stationIds.length === 3` |
| Major classification correct | Unit | Station with routeCount ≥ 3 → `major: 1` |
| Minor classification correct | Unit | Station with routeCount < 3 → `major: 0` |
| Pipe-separated stationIds round-trips correctly | Unit | `ids.join('|').split('|')` recovers original array |
| Merged arrivals deduplicated by tripId | Unit | Same tripId from two sibling stations appears once |
| Merged arrivals sorted by minutes | Unit | Ascending sort after merge |

---

## 13. Phase 5 — Go API Server (Fly.io)

### Goal
Move all GTFS-RT fetching and protobuf parsing to a dedicated Go API server on Fly.io. The browser receives clean JSON. Every user benefits from a shared server-side cache rather than each fetching independently from MTA.

### Scope
- Go API server deployed to Fly.io
- Background goroutine fetches and parses all 8 GTFS-RT feeds every 30s
- In-memory cache shared across all concurrent users
- Endpoints: `GET /api/arrivals/:stationId`, `GET /api/vehicles`, `GET /api/gtfs/:file`
- Browser JS: remove protobuf decoding; replace with simple `fetch('/api/...')` calls
- CI: `flyctl deploy` job for `api/`
- GTFS static stays baked into the Vercel build (see Design Decisions) — the server keeps its own in-memory copy for future server-side use

### Tickets

| Ticket | Description | Status |
|---|---|---|
| P5-1 | API scaffold — HTTP server, CORS middleware, `/health`, stub routes | ✅ Done |
| P5-2 | Load GTFS static ZIP at startup, serve `GET /api/gtfs/:file` | ✅ Done |
| P5-3 | Background goroutine — refresh 8 GTFS-RT feeds every 30s, decode protobuf server-side (last-known-good per feed) | ✅ Done |
| P5-4 | `GET /api/arrivals/:stationId` — server-side `buildArrivalIndex`, computed per request | ✅ Done |
| P5-5 | `GET /api/vehicles` — server-side `parseVehiclePositions` | ✅ Done |
| P5-6 | Frontend migration — drop `gtfs-realtime-bindings`, fetch JSON from `api/` instead of decoding protobuf in-browser | ✅ Done |
| P5-7 | Deploy `api/` to Fly.io; point the frontend PROD endpoint at `nyc-subway-api.fly.dev` | ✅ Done |
| P5-8 | CI cutover (`api/` tests + Fly deploy, `pull_request` trigger), config cleanup, PR to master | ✅ Done |

Backend (P5-1…P5-5) is complete and verified against live MTA feeds. Remaining work is ordered 6 → 7 → 8 (each depends on the previous) and lands in a single PR to master.

### Key Implementation Notes

#### Background goroutine architecture
```go
func startFeedRefresher(cache *Cache) {
    go func() {
        refresh()            // immediate first fetch
        ticker := time.NewTicker(30 * time.Second)
        for range ticker.C {
            refresh()
        }
    }()
}

func refresh() {
    var wg sync.WaitGroup
    for _, feed := range gtfsFeedURLs {
        wg.Add(1)
        go func(url string) {
            defer wg.Done()
            body, _ := fetchMTAFeed(url)
            parsed := parseGTFSRT(body)  // protobuf decode in Go
            cache.Set(url, parsed)
        }(feed)
    }
    wg.Wait()
}
```

All 8 feeds fetched concurrently in Go goroutines. Cache is populated once at startup and refreshed every 30s — no per-user MTA request.

#### JSON API endpoints
```
GET /api/arrivals/:stationId
  → { stationId, arrivals: [{ routeId, direction, minutes, tripId }], updatedAt }
  Keyed on both directional (127N) and parent (127) IDs; caller gets both directions.

GET /api/vehicles
  → { vehicles: [{ routeId, tripId, stopId, currentStatus, stopTimeUpdate: [{ stopId }] }], updatedAt }
  MTA subway feeds carry no GPS — the client derives each train's position from
  its stop sequence along the route geometry (no lat/lng/bearing exists).

GET /api/gtfs/stops.txt
GET /api/gtfs/shapes.txt
GET /api/gtfs/trips.txt
GET /api/gtfs/routes.txt
  → raw GTFS static file text, loaded from ZIP at server startup

GET /health
  → { status: "ok", lastRefresh: "<ISO timestamp>", feedsLoaded: 8 }
```

#### Frontend changes
```js
// Before (Phase 4):
const feeds = await loadRT()              // 8 protobuf fetches in browser
const index = buildArrivalIndex(feeds)   // protobuf decode in browser JS

// After (Phase 5):
const arrivals = await fetch(`/api/arrivals/${stationId}`).then(r => r.json())
```

Removes `gtfs-realtime-bindings` from the bundle (~180 KB parsed).

#### Fly.io deployment
```yaml
# .github/workflows/deploy.yml
- name: Deploy API → Fly.io
  run: cd api && flyctl deploy --remote-only --ha=false
  env:
    FLY_API_TOKEN: ${{ secrets.FLY_API_TOKEN }}
```

`--ha=false` is load-bearing, not an optimization: the feed cache lives in-process,
so a second machine would poll MTA independently and serve inconsistent data.
Exactly one instance is a correctness requirement of this design.

#### Cost
One always-on `shared-cpu-1x` / 512 MB machine in `ewr`: **~$3.32/month**. Traffic
barely moves this — the server's floor is set by the always-on background refresher,
not by request volume, and each response is served from memory (`/api/vehicles`
gzips to ~14 KB). The same box comfortably serves hundreds of concurrent users.

#### Why not Cloud Run (decision record)
Cloud Run was the original plan and was abandoned during P5-7. Its execution model
allocates CPU **only during request processing** — but this server's whole design is a
background goroutine that must tick every 30s whether or not anyone is asking. Making
that work requires `--no-cpu-throttling` plus `--min-instances=1`, and Cloud Run then
rejects fractional CPU outright:

```
ERROR: spec.template.spec.containers.resources.limits.cpu: Invalid value specified
for cpu. Total cpu < 1 is not supported with cpu always allocated (unthrottled).
```

That forces a full always-on vCPU: **~$46/month versus ~$3.32 on Fly.io** for identical
behavior. Cloud Run is an excellent fit for request-scoped handlers; it is a poor fit
for a long-lived in-memory cache with a background refresher. Fly.io sells exactly what
this architecture wants — a small always-on VM.

GCP was then still the intended home for Firebase Auth and FCM. Phase 9 chose our own
JWT auth and Postgres on Fly instead, and push will use the Web Push API, so nothing in
this project runs on GCP.

### Design Decisions & Trade-offs

Phase 5 involved several deliberate choices where the obvious approach wasn't the one we took. Recording them here so the reasoning survives.

#### Decode once server-side (the whole premise)
Previously every browser fetched all 8 GTFS-RT protobuf feeds and decoded them client-side with `gtfs-realtime-bindings` (~180 KB). Moving the fetch + decode to one Go server means MTA is hit once per 30s regardless of how many users are connected, every client gets clean JSON, and the library leaves the bundle. The trade-off is a server to run and pay for — ~$3.32/month for one always-on Fly.io machine.

#### Last-known-good per feed (vs. all-or-nothing per cycle)
The old client rebuilt its entire view every cycle, inserting `null` for any feed that failed — so a single flaky feed made that line's trains blink out. The server instead updates only the feeds that succeed each cycle and keeps the previous data for any that failed (each with its own `fetchedAt`). A transient failure degrades gracefully to slightly-stale data rather than disappearing trains. This is strictly more resilient than the behavior it replaced.

#### Arrivals computed per request (vs. precomputed on refresh)
`minutes-until-arrival` is relative to *now*. If the server computed it once per 30s refresh and served that for the whole window, every countdown would be up to 30s wrong. So `/api/arrivals/:id` builds the index fresh on each request using `time.Now()`. The cost — rebuilding an in-memory index per request — is microseconds at personal scale, not worth caching.

#### Lazy per-station arrivals (Option B) — the main UX trade-off
When wiring the frontend to the API, the browser needed a way to get arrivals. Two options:

- **Option A — global index.** Add an "all stations" endpoint, fetch the full arrival index every 30s, keep the popup lookup synchronous (instant, in-memory).
- **Option B — lazy per-station.** The 30s loop fetches only `/api/vehicles` (needed for the 3D trains). A station's arrivals are fetched on demand when its popup opens, behind a brief "Loading…" state.

|  | Option A — Global | Option B — Lazy *(chosen)* |
|---|---|---|
| Popup arrivals appear | Instantly (already in memory) | ~50–150 ms later, warm (behind loading state) |
| Backend work | Needs a **new** all-stations endpoint | **None** — uses `/api/arrivals/:id` as built |
| Bandwidth | Ships the entire index (~100–300 KB) every 30s to every client, viewed or not | Only fetches a station's arrivals when someone opens it |
| Popup code | Synchronous | Async (ripples to 3 call sites) |
| Cold-start risk | None on popup | Would apply if the machine scaled to zero — avoided by `min_machines_running = 1` |

**We chose Option B.** It needs no additional backend work, and it leans into the whole point of the migration — a shared server cache that *saves* bandwidth. Shipping every station's arrivals to every client every 30s, when a user only ever looks at one station at a time, works against that goal. The one downside — a network round-trip on popup open — is made effectively invisible by opening the popup *immediately* in a loading state and filling the arrival rows when the fetch resolves (~50–150 ms warm; imperceptible). The only real risk — a 1–3 s cold-start stall after idle — is not inherent to Option B; it is a deploy setting, resolved in P5-7 by never scaling the machine to zero (`min_machines_running = 1`), which the background feed refresher requires anyway.

A station *complex* spans several GTFS IDs (Times Sq = `127` + `725` + `R16` …), so a popup fetches each member ID in parallel and merges the results deduped by `tripId` — one round-trip regardless of how many platforms the complex has.

#### Vehicles carry only `stopId`, and default to STOPPED_AT
MTA's subway feeds publish **no GPS** — position is derived client-side from a train's stop sequence along the route geometry. So `/api/vehicles` serializes each `stopTimeUpdate` as just `{stopId}` (the only field the renderer reads), keeping the payload lean even though each of ~700 vehicles carries its whole remaining stop list. And when a vehicle's `current_status` is absent, the server defaults it to `STOPPED_AT` to match the original frontend behavior — deliberately *not* the protobuf spec's own default of `IN_TRANSIT_TO`, so trains render exactly as they did before.

### Test Cases — Phase 5

| Test | Type | Assertion |
|---|---|---|
| `GET /api/arrivals/:id` returns JSON array | Integration | Response has `Content-Type: application/json` |
| Arrivals sorted ascending by minutes | Unit | First element has lowest `minutes` value |
| Cache serves data if MTA unreachable | Unit | Stale cache entry returned on fetch error |
| Background goroutine refreshes on 30s interval | Unit | `time.NewTicker(30 * time.Second)` invoked |
| Concurrent requests hit cache, not MTA | Integration | 100 concurrent GET /api/arrivals → 1 MTA request |
| `/api/gtfs/stops.txt` returns station data | Integration | Response contains `stop_id` in first 100 bytes |
| `/health` includes `lastRefresh` timestamp | Unit | Field present and parseable as RFC3339 |
| `GET /api/vehicles` returns stop sequence | Unit | Each vehicle object has a `stopTimeUpdate` array |

---

## 14. Phase 6 — Performance, Service Alerts + Mobile

### Goal
Three threads: make the app load fast, make it honest about what it knows (service
alerts and empty states), and make it usable on a phone.

### Scope
- **Startup performance** — stop blocking the UI on third-party map tiles; measured 2.1s → 0.26s to interactive
- **Popup state clarity** — distinguish *loading* / *no trains scheduled* / *request failed* / *data delayed*
- **Service alerts** — ingest MTA's alerts feed; badge affected stations, explain disruptions in the popup, and provide a full alerts view
- **Mobile** — responsive layout, touch gestures, PWA install
- Lighthouse score target: ≥90 Performance, ≥95 Accessibility, 100 PWA

### Tickets

| Ticket | Description | PR |
|---|---|---|
| P6-1 | Startup performance — don't block `init()` on `map.on('load')`; lower initial pitch and animate to 3D after load; re-measure | PR 1 |
| P6-2 | Popup state clarity — replace the ambiguous `—` with distinct loading / no-service / error / stale states | PR 2 |
| P6-3 | Alerts backend — fetch `camsys/subway-alerts` on its own interval, cache, expose `GET /api/alerts` | PR 3 |
| P6-4 | Alerts UI (subtle) — badge on affected stations, disruption detail in the popup, enriching P6-2's empty state | PR 3 |
| P6-5 | Alerts view — dedicated full-breakdown panel reachable from top-level navigation | PR 3 |
| P6-6 | Responsive layout — chip bar, search, popup → bottom sheet | PR 4 |
| P6-7 | Touch gestures — pinch-zoom, two-finger rotate | PR 4 |
| P6-8 | PWA manifest, icons, Lighthouse pass | PR 4 |

P6-1 comes first: it is the largest user-visible win and independent of everything else.
P6-2 precedes the alerts work because the generic states stand on their own, and the
alert data then enriches them — instead of "No trains scheduled," an affected station
can say *why*.

**Deferred to a follow-up:** map-level treatment of alerts (recoloring or pulsing
affected line segments). Deliberately not in the initial pass — with 142 active alerts
observed in a single sample, map-wide highlighting risks becoming visual noise. Revisit
once the subtle treatment shows how dense real alert data actually is.

### Key Implementation Notes

#### Installability and audit scores (P6-8)

Lighthouse against production, before and after:

| Category | Before P6-8 | After P6-8 | After the perf work |
|---|---|---|---|
| Performance | 45 | 48 | **56** |
| Accessibility | **100** | **100** | **100** |
| Best Practices | **100** | **100** | **100** |
| SEO | 82 | **100** | **100** |

All three columns are measured against production. An earlier draft reported an
"after" Performance figure from a local `vite preview` run, where it read 42 — a
different environment, not a comparable number.

The third column follows the station-matching optimisation described below.

**SEO** was two concrete failures. There was no meta description, and `robots.txt`
returned **200 `text/html`** — the SPA rewrite in `vercel.json` serves `index.html`
for any path that is not a real file, so crawlers were parsing 1.4 KB of markup as
robots syntax. That is the same catch-all that once served the app shell for missing
GTFS files and kept a broken data pipeline invisible for weeks. Both `robots.txt` and
`sitemap.xml` became real files in `public/`. Phase 11 later moved the sitemap into the
build, which writes `dist/sitemap.xml` with every station and line page (#155), and
removed the catch-all rewrite, so a missing path now gets a real 404 (#119).

**Performance is 45 and is not being chased.** The breakdown is FCP 0.9 s and CLS
0.018 — both good — against a Total Blocking Time of **3,690 ms**. That is the main
thread parsing and executing 1.57 MB of Three.js and MapLibre and then building the
3D scene. Lighthouse has no concept of "this is a WebGL application," and the only
real fix is code-splitting the 3D engine or moving scene construction off the main
thread. That was treated as a separate project and has since been done, though
not in the way this paragraph predicted — see "Where the blocking time actually
went" below. The one cheap win available here was taken:
`preconnect` for the tile and API origins, which Lighthouse measured at 316 ms and
300 ms of avoidable handshake wait.

**Two startup numbers, and they measure different things.** `scripts/measure-startup.mjs`
reports ~436 ms; Lighthouse reports 7.4 s Time to Interactive. Both are correct. The
first is when the search box exists and accepts input; the second is when the main
thread is quiet enough to *guarantee* responsiveness. Cite the first as "time to first
interaction," not as TTI.

**Icons are generated, not hand-drawn.** `scripts/build-icons.mjs` renders every PNG
from two committed SVGs using Playwright's Chromium — already a devDependency — so the
binaries in `public/` are reproducible rather than opaque. There are two source
drawings because one asset does not scale: `icon.svg` carries three crossing routes
through an interchange dot, which collapses into a smudge at favicon size, so
`favicon.svg` reduces the same idea to a symmetric X with a larger dot. The maskable
variant is inset 20%, since Android crops it to whatever shape the launcher uses.

#### Where the blocking time actually went

The section above assumed the 3.7 s of blocking came from bundle size, and that
the fix was code-splitting Three.js and Maplibre. **That assumption was wrong,
and measuring it was what proved so.**

Lighthouse's own attribution: **`parse = 5 ms`, `eval = 3,678 ms`.** Nothing to
win from splitting — the code is not slow to *load*, it is slow to *run*.

Instrumenting each startup phase under the same 4× CPU throttle Lighthouse uses:

| Phase | Before | After |
|---|---|---|
| GTFS fetch + parse | 457 ms | 458 ms |
| waiting on map load | 1,166 ms | 1,129 ms |
| `buildLineMeshes` | 54 ms | 51 ms |
| **`buildStationTByRoute`** | **1,264 ms** | **171 ms** |
| `buildSimulatedTrains` | 3 ms | 3 ms |
| `addStationLayer` | 8 ms | 9 ms |
| **total to scene ready** | **3,389 ms** | **2,195 ms** |

**One function was 37% of startup.** It matched every station against every
sampled point on every curve — 29 routes × 496 stations × 2001 samples, close to
29 million `Math.hypot` calls — and recomputed each station's local coordinates
inside the route loop.

Three changes, none of them structural:

1. **Hoist the coordinate conversion.** It depends only on the station: 14,384
   calls become 496.
2. **A bounding box per curve**, grown by the match radius. A station outside it
   skips the 2001-point scan entirely, and a route passes near a few dozen of 496
   stations. This is where the time went. It is **exactly equivalent, not an
   approximation**: the original discards its result unless the nearest sample is
   within the radius, and a station outside the grown box has none by construction.
3. **Compare squared distances.** `Math.hypot` pays for overflow-safe scaling
   these values never need — measured **3.4× slower** on this loop.

The function had no test coverage, so ten characterisation tests were written
against the original first. Equivalence was then checked against the real feed:
both implementations agree on all 29 routes and all **1,522 station-`t` entries**
exactly.

Production result: Lighthouse TBT **1,570 → 850 ms**, Performance **48 → 56**,
and `scene` over the real network 2,005 → 1,727 ms. Time to first interaction is
unchanged at ~476 ms, because that path was never blocked by this work.

**What remains is not ours.** The residual ~1.1 s is network wait on Stadia tiles
plus library initialisation. Performance will not approach 90, and that is not
the goal — the goal was that the main thread stop blocking for over a second on
work that takes a tenth of that.

#### Startup performance (P6-1)
Profiling with the Chrome DevTools Protocol showed the app is **not** CPU-bound: 82.8% of
the time to interactive was spent idle, with all JS execution totalling ~600 ms
(`gtfs-parser.js` 73 ms, `three.js` 64 ms). The blocker is that `init()` waits on
Maplibre's `load` event, which does not fire until the style and initial tiles arrive
from Stadia. The opening camera (`pitch: 56`) compounds this by pushing the horizon back
and enlarging the visible tile set.

The fix is ordering, not optimisation: render the search, filter chips, and popup shell
immediately, and let the map fill in behind them. Starting at a low pitch and animating
to the 3D view after load reduces the initial tile burst on top of that.

> **Withdrawn measurement.** An earlier draft of this section cited a 17,128 ms
> production baseline. It does not reproduce — measuring the same deployment with the
> same markers gives 2,113 ms. The original figure was most likely captured while
> Stadia was returning 401s on tiles, which stalls the pre-P6-1 code indefinitely
> because every UI element sat behind `map.on('load')`. It has been removed rather
> than corrected in place, since nothing about the run is trustworthy.

**Three changes shipped:**

1. `createMap` is called *before* `await loadAndParseGTFS()`, so Stadia's tile fetch
   overlaps the GTFS download instead of queueing behind it.
2. The search box, filter chips, and popup are built as soon as GTFS resolves. Only the
   Three.js scene waits on the map's `load` event. Chip toggles made before the line
   meshes exist are recorded in a `filterState` map and applied once they are — state
   rather than a queue, so it stays idempotent.
3. The map opens at `pitch: 0` and eases to the 3D view after load (`introToThreeD`).
   The animation sets pitch and bearing only, never `center`, so it cannot pull the map
   away from a station the user selected while it was still loading; it defers past any
   in-flight `flyTo`, and is skipped entirely if the user moved the camera by hand.

**Measured on the real deployments**, same harness, same network. "Interactive" is the
search input hitting the DOM; "scene ready" is the first successful RT refresh.

Two comparisons, because they answer different questions:

| | Interactive | Scene ready | Reqs before interactive |
|---|---|---|---|
| Production, pre-P6-1 | 2,113 ms | 3,061 ms | 35 |
| P6-1, before the GTFS fix | 263 ms | 1,991 ms | 6 |
| **Production today (P6-1 + real GTFS)** | **468 ms** | **2,005 ms** | 13 |

**8.0× (2,113 → 263 ms)** isolates the ordering change. Both of those builds predate the
GTFS static-data fix below, so neither downloaded the 6.4 MB payload — an equal footing
that measures the reorder and nothing else.

**4.5× (2,113 → 468 ms)** is what users actually get. Today's build is faster *and* doing
strictly more work: it downloads the full station dataset the old build was silently
skipping. Median of 9 cold-cache runs, range 452–567 ms.

The gap between 263 ms and 468 ms is the honest cost of that data. Loading a real map of
the subway is worth 200 ms.

A local test under 10 Mbps throttling shows where the next bottleneck is: interactive
went 9,876 ms → 7,687 ms, a much smaller ~22% win, because once the ordering is fixed
**interactive is gated on the 6.4 MB GTFS download** — and the map, now fetching in
parallel, competes with it for the same bandwidth. That is the case for precomputing
GTFS into compact JSON at build time (deferred ticket); it is the only change that moves
the constrained number much further.

Three things about measuring this that cost real time and are worth writing down:

- **Stadia serves tiles keyless from `localhost` but 401s from a deployed origin.** Local
  testing structurally cannot catch a missing `VITE_STADIA_API_KEY`. Any measurement that
  matters has to run against a deployed URL.
- **The style JSON returns 200 even when every tile 401s**, so `map.on('load')` still
  fires and the map reports itself loaded while rendering nothing. It is a silent
  failure, which is exactly why the withdrawn baseline above went unnoticed for so long.
- **A three-run median hid a 2.8× outlier.** The first sample of this build read 621 ms
  on runs of 460 / 621 / 1,741 ms; nine runs put it at 468 ms with a 452–567 ms range.
  Over a real network with a multi-megabyte download, three samples is not a measurement.

#### GTFS static data was missing from every deployment (fixed 2026-08-11)
Until this date the deployed app served **45 stations out of ~496**. `/gtfs/*.txt` was
absent from the deployment, the SPA rewrite answered those paths with `index.html` at
HTTP 200, and `gtfs-loader` fell back to the embedded dataset — producing a map that
looked plausible while being roughly 9% of the network.

The cause was two independent deploy pipelines. The GitHub Actions workflow ran
`npm run gtfs` and deployed with `vercel deploy --prebuilt`; Vercel's Git integration
separately built the same commit using `vercel.json`'s `buildCommand`, never ran the
download, and won the production alias. The same commit produced two deployments that
differed: one served `stops.txt` as 63,371 bytes of CSV, the other as 777 bytes of HTML.

The fix moves the download into npm's `prebuild` hook, so it runs inside whichever build
produces the deployed output. `scripts/verify-build.mjs` now fails the build if
`dist/gtfs` is missing, truncated, or contains markup, and the app shows a banner rather
than silently degrading. **Collapsing the two pipelines into one is still outstanding.**

#### Service alerts (P6-3)
MTA publishes a dedicated GTFS-RT alerts feed at
`https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/camsys%2Fsubway-alerts`. It is
public, requires no key, and decodes with the protobuf bindings the API server already
depends on — no new dependencies.

Verified against the live feed: 142 `Alert` entities, ~370 KB. The eight real-time feeds
already fetched contain essentially no alerts (0–1 per feed), so this data is genuinely
additional rather than something already being discarded.

Each alert carries human-readable `headerText` plus `informedEntity` entries that name a
route, a stop, or both:

```
header:   "[7][7X] trains are running with delays in both directions.
           The last stop on some Flushing-bound [7][7X] is 111 St or Mets-Willets Point."
informed: routeId="7"  stopId=""      ← route-level
informed: routeId=""   stopId="705"   ← station-level
```

Stop IDs are parent station IDs (`705`, no N/S suffix), so they key directly against the
existing arrival index with no normalization. Alerts refresh on a slower interval than
train positions (~60s) — they change far less often and the payload is roughly five times
larger than a single real-time feed.

#### Alerts UI — subtle pass (P6-4)
At the station level, an affected station carries a small badge on its map circle, and
the popup explains the disruption in words rather than leaving an unexplained gap. This
is what turns P6-2's generic "No trains scheduled" into something actionable: a rider
looking at Times Sq during a Broadway-line suspension should read *why* there are no
trains, not be left guessing whether the app is broken.

#### Alerts view (P6-5)
The app currently has no routing; everything renders into one view. Rather than adding a
second HTML entry point — which would duplicate the shell and reload Three.js and
Maplibre — the alerts breakdown is an overlay panel over the warm map, addressed by URL
hash (`#alerts`) so it stays linkable and the browser back button behaves. No router
dependency.

The alert data is re-rendered in-app rather than linking out to MTA's own status page.
Linking out sends the reader away and discards the one thing this project can do that a
text list cannot: show a disruption spatially.

```
┌──────────────────────────────────────┬──────────────────────┐
│                                      │  SERVICE ALERTS   ✕  │
│                                      ├──────────────────────┤
│        3D map stays visible          │ ①②③④⑤⑥⑦ⒶⒸⒺⒷⒹⒻⓂ    │  status strip
│        and interactive               │ ⒿⓏⓁⓃⓆⓇⓌⒼ           │  tinted by severity
│                                      ├──────────────────────┤
│   ● affected stations pulse          │ ⚠ SUSPENDED (2)      │
│     when an alert is selected        │ ┌──────────────────┐ │
│                                      │ │ ⓃⓆⓇⓌ Manhattan  │ │
│                                      │ │ Broadway line     │ │  click → map flies
│                                      │ │ 14 stations       │ │  and highlights
│                                      │ └──────────────────┘ │
│                                      │ ⏱ DELAYS (5)         │
│                                      │ 🔧 PLANNED WORK (9)  │
└──────────────────────────────────────┴──────────────────────┘
```

**Line status strip** — a compact grid of route bullets, each tinted by its worst active
severity (good service / delays / suspended). Scannable at a glance, and doubles as a
filter: selecting a bullet narrows the list to that route.

**Grouped by severity, not chronology** — Suspended, then Delays, then Planned work. What
is broken belongs at the top; a 3am weekend track replacement should not outrank a
suspended trunk line.

**Selecting an alert drives the map** — the view flies to the affected corridor, unaffected
lines dim, and affected stations pulse. This is the feature worth building: it makes the
"see the whole system" thesis concrete, and it is precisely what MTA's own status page
cannot do.

**Entry point** — a button beside the 2D/3D controls showing a live count tinted by worst
active severity (`⚠ 12`), fading to neutral gray when nothing is wrong. It doubles as an
ambient system-health signal without anything being opened. A drawer rather than a
full-page takeover, because keeping the map visible is what makes the map-driving
behavior work at all; on small viewports it becomes a bottom sheet, aligning with P6-6.

**Density caveat** — a single sample of the live feed carried 142 active alerts, most of
them routine planned work. Without severity grouping and route filtering the panel
degenerates into a wall of text nobody reads, so planned work should collapse by default.
Worth validating against real data once P6-3 lands and the actual distribution is visible.

### Key Implementation Notes — Mobile

#### PWA manifest
```json
{
  "name": "NYC Subway 3D",
  "short_name": "Subway 3D",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#07071a",
  "theme_color": "#07071a",
  "icons": [{ "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" }]
}
```

#### Responsive popup
Below 640px viewport width, the popup switches from a floating card to a bottom sheet with a drag handle. Arrival columns stack vertically instead of side-by-side. The route pill row scrolls horizontally.

#### Performance targets
- Time to Interactive: < 3s on 4G
- Map frame rate: ≥ 58fps during pan on a mid-range Android device
- JS bundle: < 600 KB gzipped (Phase 5 removed the protobuf library: 414 KB gzipped as of P5-6)

---

## 15. Phase 7 — Map Legibility + Station Detail ✅

### Goal

Make the subway the subject of its own map, and make the 3D view earn its place
rather than being a toggle. Phase 6 finished the app's *behavior*; this phase is
about what a visitor sees in the first three seconds.

### Why this comes before the trip planner

The default view was audited by rendering it and looking at it. At city zoom the
camera is pitched, so New Jersey — Hackensack, Passaic, Clifton — occupies the
top third of the screen while the subway compresses into the middle. Highway
shields (`95`, `278`, `495`, `GSP`) compete with the subject. Every station is an
identical white dot, and the route lines are dim threads: you cannot tell the 1
from the L.

A trip planner inside an app that reads as bare gets judged as bare. This phase
is also mostly deletion, which makes it cheap relative to its effect.

### What the mockups established

Four frames were rendered against the live app with style changes applied at
runtime, rather than drawn:

1. **Current** — pitched overview, basemap and subway at equal visual weight.
2. **Flat + basemap suppressed** — shields, POIs and out-of-city labels hidden,
   roads at 25% opacity, pitch zeroed.
3. **Routes as the subject** — the same, plus routes drawn as flat lines in their
   own colors, interchanges enlarged, local stops reduced to ticks.
4. **Street zoom, tilted** — tube geometry running under the Midtown grid.

**The finding that changed the plan: restraint alone does almost nothing.** Frame
2 was expected to carry most of the improvement and did not — quieting the
basemap just made a dim map dimmer. The subway only becomes legible in frame 3,
when the routes themselves become the boldest thing on screen. Suppression is
necessary but not sufficient.

### Two representations, swapped by zoom

Frame 3 draws routes as **Maplibre line layers**, not the Three.js tubes, and the
tubes are hidden to render it. That is the architecture, not a shortcut:

| Zoom | Camera | Routes | Why |
|---|---|---|---|
| below ~14 | flat | Maplibre line layers | Tube geometry degrades to a thread at distance; flat lines stay crisp |
| above ~14 | tilted | Three.js tubes | Tubes show depth and stacking; flat lines cannot |

This is what makes the 3D feel intentional. Tilt at overview zoom costs
legibility and buys nothing; tilt on approach is the thing nothing else on the
web does. Pitch becomes a function of zoom rather than a button.

### Scope

**Overview treatment**
- Zoom-driven pitch; the 2D/3D buttons become an override rather than the mechanism
- Hide highway shields, POIs, airport and out-of-city place labels; roads to ~25% opacity
- Routes as Maplibre line layers below the tube threshold, 2.2–5px, real route colors
- Station hierarchy: interchanges as anchors, single-line stops as ticks

**Close treatment**
- ~~**Building extrusions**~~ — **built, measured and cut.** The tubes still
  float over a flat grid, which is a real loss, but extrusions cost roughly 40%
  of the frame rate in their cheapest shippable form. See "Buildings versus
  legibility" below for both findings: the color result, which was worth
  keeping, and the frame-rate result, which ended it.
- **Complex-aware labels.** At street zoom "Times Sq-42 St" currently renders
  three times, once per platform, because each is a separate GTFS station. The
  popup already collapses complexes; the label layer does not.

**Station entrances**
- Render entrances and exits at street zoom from MTA's own dataset

### Buildings versus legibility

Extrusions were mocked before being specified, and the first attempt made the map
worse. At `fill-extrusion-opacity: 0.72` on a mid-gray `#2a2d34`, the translucent
massing sits on top of the tubes and desaturates them: the blue 8 Avenue trunk
and the red 7 Avenue trunk both lose most of their color. The 3D got better and
the subject got worse — which is the wrong trade for a subway map.

Four variants were rendered from the same camera:

| Opacity | Color | Result |
|---|---|---|
| 0.72 | `#2a2d34` | Buildings dominate; the red trunk nearly vanishes into the massing |
| 0.40 | `#2a2d34` | Lines recover somewhat, but the buildings go *milky* — the skyline reads as fog rather than towers |
| **0.55** | **`#15171c`** | **Towers keep their silhouette and the lines keep their saturation** |
| 0.12 | `#15171c` | Buildings nearly gone; every line at full strength |

**The color matters more than the opacity, and that was not the expected
result.** The obvious lever is transparency, and lowering it only replaced one
problem with another: a light-gray extrusion at low alpha becomes a haze over
everything instead of receding. A dark material absorbs light rather than
scattering it back at the camera, so at `#15171c` the buildings hold their shape
at *higher* opacity than the gray ones could manage while the route colors stay
clean. Anyone tuning this later will reach for opacity first, as this attempt
did; the fix is the color.

**Opacity is therefore a state, not a constant.** Roughly 0.55 while browsing,
dropping toward 0.12 when a route or line is selected — context when scanning,
clarity when following something. That is the same dimming behavior Phase 8's
route highlighting needs, so building it here is earlier work rather than extra
work.

### Buildings versus frame rate — why they were cut

The color work solved legibility. It did not survive the frame-rate
measurement, taken while dragging Midtown at zoom 15.2 and pitch 55 — the exact
camera the feature exists to serve — by counting Maplibre `render` events:

| Buildings | 4× CPU throttle | unthrottled |
|---|---|---|
| none | 27.0–27.5 fps | 36.0–37.4 fps |
| `render_height > 60` | 17.0–17.5 fps | 21.1–21.8 fps |
| `render_height > 25` | — | 16.4 fps |
| every building | 8.0 fps | 10.6 fps |

Height filtering was the planned mitigation and is not enough. The most
aggressive filter — Manhattan's genuine towers and nothing else — still costs
**~40%**, and drawing them all costs **~70%**. Those ratios held across repeat
runs and across throttling, which is what marks this as GPU work rather than
main-thread work.

**The baseline is the actual finding.** With no extrusions at all the map does
not reach 60 fps while panning; it sits in the thirties. Three.js and Maplibre
share one WebGL context and one frame, so the app is GPU-bound *before*
buildings are added. Extrusions are not paying an ordinary cost — they are
spending headroom that was already gone. No `fill-extrusion` setting fixes that,
which is why tuning was abandoned rather than continued.

The implementation is not in the tree. It was about 65 lines, and it worked;
rebuilding it is an afternoon if the budget ever changes.

**Measuring this correctly required two attempts.** The first counted
`requestAnimationFrame` callbacks, which fire at the display's refresh rate
whether or not the map repainted — it reported 119 fps for every configuration,
including ones that were visibly stuttering. A rAF counter measures the monitor,
not the app.

### Follow-up: the shared WebGL context

The thirty-something baseline is the open question this phase found and did not
answer. Three.js and Maplibre share a context, so the custom layer may be
forcing GL state changes that break Maplibre's batching — a cost paid on every
frame at every zoom, not only when buildings are on.

This is the highest-leverage frontend performance work left, and it gates
buildings: at a 60 fps baseline the `height > 60` filter would land near 36 and
become shippable. It is an investigation with an uncertain payoff rather than a
ticket — profile a single frame's GL calls first, then decide whether there is
anything to reclaim.

### Station entrances — what the data supports, and what it does not

The original idea was an X-ray of station interiors: elevators, stairs, exits,
concourses. The data was checked before scoping, and it supports about half of
that.

MTA publishes **2,120 entrance records across 485 stations, every one with
coordinates**, keyed on `gtfs_stop_id` — the same key `stations.json` already
uses, so it joins directly:

| Type | Count |
|---|---|
| Stair | 1,629 |
| Easement — Street | 164 |
| Station House | 112 |
| **Elevator** | **102** |
| Easement — Passage | 57 |
| Escalator | 18 |
| Stair/Escalator | 10 |
| Ramp | 10 |
| Underpass / Walkway / Overpass / other | 18 |

It also carries `entry_allowed` and `exit_allowed`, so **exit-only stairs are
marked** — genuinely useful, and something the major mapping apps surface poorly.

**What MTA does not publish: internal layout.** No floor plans, no mezzanines,
nothing that says "this stair connects the uptown platform to the mezzanine."
That ruled a cutaway out of *this* dataset, and the entrance points are what it
does support: standing on the street, which stair do I take, and is it an
entrance? At street zoom a station becomes six to twelve labeled points instead
of one dot.

An earlier version of this section went further and said a station interior
"cannot be built from open data." That was wrong, and the correction matters
enough to leave visible rather than quietly edit away.

### OpenStreetMap has some of what MTA does not

The standard way to get station interiors would be **GTFS-Pathways**
(`pathways.txt` plus `levels.txt`), which OTP2 consumes for platform-to-platform
routing. MTA's subway feed is ten files and neither is among them, so OTP2 offers
nothing here that RAPTOR will not already do.

OpenStreetMap does carry station geometry, and a spike fetched all of it —
1,341 platform ways, 2,475 indoor ways and 4,079 stop_area relations across the
five boroughs — to find out how much.

**Platform geometry is complete.**

| | |
|---|---|
| stations with at least one platform polygon | **496 / 496** (150 m radius) |
| stations with a `level` value | 476 / 496 |
| platforms attached to a station | 972 |
| asset size | 222 kB raw, **55 kB gzipped** |

**Interior mapping is not.** `indoor=yes` turns out to mean furniture — the 100
"indoor ways" first counted at Huguenot were 98 benches. Filtering to structural
features only (`corridor`, `room`, `area`, `level`, `wall`):

| | |
|---|---|
| structural indoor ways system-wide | 739, of 2,475 raw |
| complexes with any | 84 / 445 |
| complexes with real interior detail (10 or more) | **2** — Grand Central, 34 St-Herald Sq |

An earlier draft of this section claimed full indoor mapping existed at the major
complexes. It does not. That claim came from sampling seven stations with
bounding boxes about 550 m wide, which swept in neighboring buildings, and from
counting `indoor=yes` furniture as structure. Both mistakes inflated the result
in the same direction, which is the kind of agreement that should have prompted a
check rather than confidence.

### Depth is not in the data

`level` is a storey index within a station, not a distance below the street:

| Station | `level` | actual |
|---|---|---|
| 191 St | −2 | deepest in the system, about 55 m |
| Clark St | −2 | deep |
| Wall St | −1, −2 | shallow |
| Grand Central-42 St | −1, −2, −4 | deep, multi-level |

191 St and Wall St share a value because both have two floors. There is no
absolute-depth tag to fall back on: `layer` (1,761 occurrences) is a drawing-order
hint, and `ele` appears exactly once.

Elevated track is the part that reads correctly — Smith-9 Sts at `4` genuinely is
the highest station in the system, Queensboro Plaza `2,3`, Coney Island `2`.

### What this supports, and what it does not

Not an X-ray of station interiors. What the data supports is **real platform
geometry stacked by level at every station** — actual shapes, orientation, count,
and internal ordering, so the shuttle reads as sitting above the 7. With the
entrances already drawn, that is substantially more than a dot, it uses the third
dimension for something only the third dimension shows, and unlike the building
extrusions above the cost is trivial: about ten polygons, one station at a time.

It cannot show corridors, cannot say which stair reaches which platform, and
cannot show that 191 St is deep.

**Licensing is an open question.** OSM is ODbL. Extracting and redistributing a
platforms asset creates a derivative database carrying attribution and
share-alike obligations that the MTA feed does not. The basemap already credits
OpenStreetMap, so this is probably fine — but it needs reading properly before
anything ships.

**Live elevator outages are a separate feed.** The existing `subway-alerts` feed
was searched across 190 alerts and carries essentially none — one passing mention
of an entrance closure. MTA publishes ADA outages separately, and that feed must
be verified before the UI claims an elevator is out of service. Showing a
wheelchair user a working elevator that is broken is worse than showing nothing.

### What shipped

| PR | |
|---|---|
| #43 | Overview treatment — zoom-driven camera, basemap restraint, routes as Maplibre line layers, station hierarchy |
| #44 | One station size at every zoom; fixed `setPitch` cancelling an in-flight `flyTo` |
| #45 | Station complexes grouped by MTA `complex_id` rather than name — 38 wrongly merged stations to 0 |
| #46 | Building extrusions measured at 40–70% of frame rate and cut; findings recorded above |
| #47 | Corridor detection — where routes share a right-of-way |
| #48 | Co-running routes drawn as parallel strands |
| #49 | Street entrances for the selected station |
| #50 | A route became several polylines (plumbing, no behavior change) |
| #51 | Every branch of a route drawn — 51 stations with no line reaching them, to 0 |

Complex-aware labels landed inside #43 rather than as their own ticket.

### The branches were not in the plan

#50 and #51 exist because the parallel strands exposed them. Drawing one shape
per route had left **51 stations with no line reaching them** — every stop on the
A's Rockaway branch, the 5's White Plains Rd, the 2's Nostrand Av, the W's Sea
Beach, the N/Q's Second Avenue, the R's 4 Av locals. They still rendered as dots,
so the map looked complete while missing track, and a Rockaway-bound A could not
be positioned at all because there was no curve to put it on.

Selecting a *different* single shape does not fix it: the most-frequent pattern
is usually a short-turn, and the M's busiest shape is 9.5 km against the line's
29.6. The fix was to stop selecting one — a greedy cover that keeps adding shapes
while they contribute new ground. 29 polylines became 38, and all 496 stations
now match a route.

### Resolved

- **Tube appearance at street zoom** — resolved by removing Three.js entirely.
  Routes are Maplibre line layers at every zoom; there are no tubes and no
  zoom-14 handoff.
- **The shared WebGL context** — moot. With the Three.js custom layer gone,
  Maplibre owns the sole WebGL context. The frame-rate baseline improved and
  no longer gates buildings (buildings remain cut for their own cost).
- **Platform geometry in 3D** — shipped as flat fill polygons. The 3D form was
  measured and cut: at true scale the vertical range is ~15px at zoom 16.4,
  and exaggerating the depth scatters platforms across the map.

### Moved to Phase 16

- **Live elevator outages** — belongs with accessibility routing, where the
  outage data drives step-free trip planning rather than existing in isolation.

---

## 16. Phase 8 — Trip Planner + Car Positioning

### Goal
User inputs origin and destination. The app computes time-dependent transit itineraries from the GTFS timetable — offering both the fastest journey and the one with fewest transfers — highlights the route on the map, and recommends which car to board based on exit position at the destination. Walking legs and multimodal comparison (Citibike) are staged after; see the plan below.

### Status — complete

| PR | |
|---|---|
| #54 | Timetable loaded into memory — 218 patterns over 20,621 trips and 989 platforms, 9.9 MB retained |
| #55 | RAPTOR — a Pareto set over arrival time and transfers |
| #56 | `GET /api/plan` with a realtime overlay |
| #57 | Fix: the overlay shipped doing nothing (see below) |
| #58 | Search parameterised so a page can hold more than one box |
| #59 | The trip planner UI |
| #72 | Car positioning — board front/middle/back for destination exits |

A rider can open the app, name two stations, and get an itinerary planned partly on live train predictions. The last ride leg recommends which part of the train to board based on exit proximity at the destination. Measured in production: 218 patterns, 20,621 trips, 989 platforms, 7 services, **881 ms** to build the timetable at startup and roughly **11 ms** per query.

**Remaining from this phase's original scope:**

- **Direction in the turn-by-turn panel.** Legs name the line and the destination stop, not "uptown" or "Manhattan-bound". The station popup already resolves direction labels from MTA's editorial dataset, so this is reuse rather than new work.

### Scope

- ~~Extend the GTFS download to include `stop_times.txt`, `transfers.txt` and the calendar files~~ — done, parsed and discarded rather than served
- ~~Implement RAPTOR in the Go API~~ — done, bicriteria over arrival time and transfers
- ~~Use live GTFS-RT predictions inside the realtime horizon~~ — done, keyed on platform and route
- ~~Highlight route segments on the map~~ — done, both representations
- ~~Fly camera to frame the route~~ — done, flat
- ~~Show turn-by-turn panel: line, stops, transfer instructions~~ — done, except direction
- ~~Recommend front/middle/back of train based on destination exit~~ — done, PR #72
- ~~Car positioning data as static JSON~~ — done, `public/car-positions.json`

### Key Implementation Notes

#### Why not a station graph with Dijkstra

The obvious approach — build a graph of stations, weight edges by travel time, run
Dijkstra — **cannot express the thing that dominates a real journey: waiting.** A
fixed edge weight says "Bedford Av to 1 Av takes 3 minutes." It cannot say the L
runs every 4 minutes at rush hour and every 20 at midnight, and it cannot say you
just missed one. Transit routing is *time-dependent*, and a static-weight graph
throws that away.

The algorithms designed for this take a timetable directly rather than a graph.

#### Staged plan

Multimodal routing is three separate problems with very different costs. Each
stage ships something usable on its own.

| Stage | Scope | New infrastructure |
|---|---|---|
| **1. Transit-only** | subway + transfers, time-dependent | none — runs in the existing Go API |
| **2. Walking legs** | door-to-station, station-to-door | none initially; OSM only if needed |
| **3. Citibike + true multimodal** | compare modes on time and cost | OTP2 as a separate service |

Stage 1 answers most of what a rider actually wants and needs no new service.
Deferring stages 2 and 3 keeps the "do we need a second host" decision until
there is evidence rather than a guess.

#### Stage 1 — RAPTOR in Go

[RAPTOR](https://www.microsoft.com/en-us/research/wp-content/uploads/2012/01/raptor_alenex.pdf)
(Round-bAsed Public Transit Optimized Router) works directly on the timetable with
no preprocessing. It proceeds in rounds, where round *k* finds the best journeys
using exactly *k* trips, which makes it naturally **bicriteria**: it produces a
Pareto set over arrival time *and* number of transfers. That maps directly onto
what riders ask for — "fastest" and "fewest changes" are different answers, and
RAPTOR yields both from one run.

```
improve(round k):
  for each route touching a stop improved in round k-1:
      board the earliest trip catchable at that stop
      ride it, improving arrival times at every downstream stop
  apply footpath transfers between nearby stops
```

**Data required.** The download script currently extracts 4 of the 10 GTFS files.
Routing additionally needs:

| File | Size | Purpose |
|---|---|---|
| `stop_times.txt` | 34.8 MB | every stop event of every trip — the timetable itself |
| `transfers.txt` | small | station-to-station transfer rules and minimum times |
| `calendar.txt`, `calendar_dates.txt` | small | which services run on which dates |

**Measured, not assumed.** A Go prototype was written first; the shipped
implementation was then measured on a developer machine and again in production:

| | prototype | shipped, local | shipped, on Fly |
|---|---|---|---|
| build time | 547 ms | **227 ms** | **881 ms** |
| retained | 10.8 MB | **9.9 MB** | — |
| allocated during build | — | 270 MB | — |
| trips / platforms / patterns | 20,621 / 989 / **218** | same | same |

So the 512 MB machine is not a constraint, and the parse is a one-off cost at
startup alongside the GTFS download the API already performs, comfortably inside
the 30 s health-check grace period `fly.toml` already grants for it. **218
patterns is the number that matters for RAPTOR** — the algorithm scans routes per
round, and 218 is small enough that round count, not route count, dominates.
Queries measure about 3 ms locally and 11 ms on Fly.

**Fly runs roughly 3.4× slower than a developer machine** on this work — one
shared CPU with `GOMAXPROCS=1`, also decoding eight protobuf feeds every 30
seconds. Any timing measured locally should be read with that multiplier before
anyone calls it acceptable.

An earlier draft of this section reported a 92.6 MB "peak heap". That number was
meaningless: reading `HeapAlloc` immediately after a build measures whether the
collector happened to run, and the identical code reported 150.6 MB on the next
run. Cumulative `TotalAlloc` is deterministic and reads 270 MB across repeated
runs.

The API already downloads and extracts the GTFS ZIP, keeping 4 of 10 files, so
this extends existing machinery rather than adding a pipeline. The 34.8 MB of raw
`stop_times` should be parsed and discarded rather than retained in `gtfsFiles`
alongside the served text.

#### Three traps the data revealed

Checked before scoping, because each one fails silently rather than loudly:

1. **Times exceed 24:00.** The maximum arrival time in the feed is `28:02:00`, and
   **18,876 rows sit at or past midnight**. Parsing these as clock times drops the
   entire late-night network without erroring. They must stay as seconds from the
   service day's start.
2. **`transfers.txt` and `stop_times.txt` disagree on granularity.** Stop times use
   platforms (`101N`, `101S`); transfers use parent stations (`101`). A
   station-level transfer has to be expanded to the platform pairs it connects, or
   no transfer ever matches anything.
3. **150 of 613 transfers cross stations** — `127 → 725` (Times Sq 1/2/3 to the 7),
   `112 → A09`. These are the out-of-system walks that make journeys work, and they
   are a different case from a same-station platform change.

Only **7 service IDs** exist (Weekday, Saturday, Sunday and holiday variants) with
**6 exception dates**, so calendar handling is genuinely simple.

#### The realtime angle

Most trip planners route on the published schedule. This project already
maintains a live arrival index built from GTFS-RT, which means the router can use
**predicted** departure times rather than scheduled ones for the near horizon —
so a delayed train produces a different itinerary, not just a different countdown.

Realtime covers only currently-active trips, roughly the next 30–60 minutes, so
the design has to fall back to schedule beyond that horizon and be explicit in the
UI about which is which.

#### What production taught us

Two bugs reached production. Neither errored, both returned answers that looked
right, and both were found by probing behavior rather than by trusting a green
deploy.

**Every plan was nearly shifted four hours.** The timetable's times are seconds
from local midnight in New York; the server runs UTC on Fly. Reading `time.Now()`
directly would have offset every query by the UTC offset. It was invisible during
development because a developer machine in New York already agrees with the feed,
and it was caught only by asking what the *server's* clock would do. The fix is
`feedLocation()`, plus embedding the timezone database in the binary — the
runtime image is debian-slim and ships none, so `LoadLocation` would have failed
in production and silently succeeded everywhere else.

**The realtime overlay shipped doing nothing at all.** Same root cause, in the
file written alongside the fix for the first one. `buildDepartureIndex` anchored
midnight to the server's zone, so live predictions sat four hours from the
schedule they were meant to correct, every computed delay exceeded the clamp that
rejects implausible shifts, and every one was discarded. `/api/plan` kept
returning correct-looking itineraries with every leg marked `scheduled` and a
sixteen-second-old feed sitting unused.

The lesson is not about timezones. Fixing the path in front of you rather than
auditing every instance of the same conversion is what let the second bug exist.
The audit is now recorded in `api/timezone.go`: three places in the package turn
a wall clock into a service-day offset, and every other `time.Now()` measures a
duration or compares epoch seconds, neither of which cares about the zone.

Both are guarded by tests that construct both zones themselves rather than
depending on the machine's, so CI's UTC runner exercises them.

#### Two assumptions worth watching

**Trips do not overtake within a service.** RAPTOR's inner loop binary-searches
for the earliest catchable trip instead of scanning a pattern's trips, which is
only correct if a later-departing trip never arrives earlier. Measured across the
feed: **0 of 20,228 adjacent same-service pairs**.

The same check *across* services reports 3,067 apparent overtakes, because a
Saturday trip and a weekday trip share a pattern and never run on the same day.
So the search runs once per service running that day, and the earliest result
wins. Until #199 it ran once over all of a pattern's trips and skipped the ones
not running afterwards. Checked at every departure time and one second after,
on a Wednesday, Saturday and Sunday of the December 2026 feed, 138,492 of
3,377,658 lookups returned a train that had already left, a later train than
the first one catchable, or none. In plans, a 01:07 request from Grand Central
boarded a 6 train that left at 01:06:30. The weekly feed check
(`feed-check.yml`) now asserts both halves: no overtaking within a service, and
every lookup matching a full scan of the pattern.

Taking the earliest departure across services is only the fastest train if
services that run on the same day don't overtake each other either. The regular
feed never runs two services on one day, so that holds trivially, and the feed
check fails if it stops holding. The supplemented feed (#130) runs several at
once, and in December 2026 one L train passed another during a 60-second dwell
at Union Square.

**Live trip ids share no format with static ones.** Measured at **0% exact
overlap** across 746 trip updates: the feed writes `070550_N..S34R` where
`trips.txt` writes `BSP26GEN-R097-Weekday-00_070200_R..S71R`. A suffix join
recovers 73.3% and leaves 22.5% with no static counterpart — the live-only
reroute variants. That is why the departure index keys on `(platform, route)`
rather than on trip: it needs no join and reaches every running train, at the
cost of not knowing which scheduled trip a prediction describes.

The consequence is honest but real: a train that falls behind *after* you board
does not shift the rest of the journey. Every leg reports `realtime` or
`scheduled` so the UI never implies precision it does not have.

#### Alternatives considered

**Connection Scan Algorithm (CSA)** — scans a single array of connections sorted
by departure time. Simpler to implement than RAPTOR and
[comparable in performance on small to medium networks](https://naviqore.github.io/documentation/raptor.html),
which the ~500-station subway certainly is. Its basic form optimises arrival time
only; bicriteria variants exist but are more involved. **A reasonable fallback if
RAPTOR proves fiddly**, at the cost of losing the free transfer-count dimension.

**Transfer Patterns / Trip-Based Routing** — faster at query time, but both
require substantial preprocessing. Aimed at networks far larger than one subway
system; not worth the build complexity here.

**Self-hosted OpenTripPlanner 2** — the complete answer, and the only one that
gets Citibike (via GBFS) and real pedestrian routing (via OSM). It is a JVM
service that builds an in-memory graph from OSM + GTFS, so it needs its own
sizing and its own host; it will not share the 512 MB machine. Deferred to
stage 3, where its cost is justified by capability nothing else provides.

**Hosted routing APIs** — mostly a dead end. Mapbox Directions has no transit at
all. Google Directions does, but their terms have historically restricted
displaying Google-sourced results on a non-Google map, which would be
disqualifying for a MapLibre app — verify against current terms before relying on
it. [Navitia.io](https://www.navitia.io/) is the most viable of these: an
open-source engine with a hosted API and permissive terms. Set against all of
them: the Stadia incident showed what a silent third-party failure costs, and
routing is the core of the product rather than a basemap.

#### Car positioning data (`src/data/car-positions.json`)
```json
{
  "127S_downtown": {
    "optimal_car": "front",
    "car_number": "1-2",
    "exit": "42 St / 8 Ave exit",
    "notes": "Board front 2 cars for direct access to A/C/E mezzanine"
  }
}
```

Data sourced from Exit Strategy NYC documentation and MTA station layout diagrams. Keyed by `stopId + direction`.

#### Route highlighting
When a route is selected:
1. All non-route line tubes: `material.opacity → 0.1`, `emissiveIntensity → 0.05`
2. Route segments: `material.opacity → 1.0`, `emissiveIntensity → 0.8`
3. Camera tweens to a position that frames the bounding box of all route stations
4. Station meshes on the route pulse gently

### Test Cases — Phase 8

| Test | Type | Assertion |
|---|---|---|
| Single-hop journey | Unit | Adjacent stations on one line resolve with zero transfers |
| Journey requiring a transfer | Unit | Uses a transfer when no direct service exists |
| Pareto set is genuinely Pareto | Unit | No returned journey is beaten on both arrival time and transfers |
| Departure time changes the answer | Unit | Same origin/destination at 08:00 and 02:00 differ — the property a static graph cannot express |
| Just-missed departure waits | Unit | Query one second after a departure returns the following trip |
| Service calendar respected | Unit | A weekday-only trip is not used for a Sunday query |
| Realtime beats schedule inside the horizon | Unit | A delayed trip in GTFS-RT shifts the itinerary |
| Falls back to schedule beyond the horizon | Unit | Query hours ahead uses scheduled times, and says so |
| Unreachable destination | Unit | Returns an empty Pareto set rather than an error |
| Car position lookup | Unit | `stopId + direction` resolves to expected `optimal_car` |

---

## 17. Phase 8.5 — Production Operations

### Goal
Harden the system for real users. Deep health checks that distinguish a running server from one serving stale data, external uptime monitoring, a public status page, a feedback channel, a privacy note, and an incident response process.

### Status — complete (2026-10-10)

| PR | Issue | |
|---|---|---|
| #77 | — | Error screen when initial load fails (map timeout, WebGL unavailable) |
| #78 | — | Lock CORS, add server timeouts, cap rate limiter |
| #85 | #79 | Deep health endpoint — 503 on stale data |
| — | #80 | External uptime monitor and status page: UptimeRobot watches the API and the frontend, status page at localexpress.nyc/status |
| #87 | #81 | Feedback link in the app |
| #87 | #82 | Privacy note |
| #86 | #83 | Incident post-mortem template |
| #86 | #84 | Update README with Phase 8.5 |

### Scope

- ~~Deep health endpoint: `/health` returns 503 when feeds are stale, missing, or empty~~ — done
- ~~CORS locked to `localexpress.nyc` + localhost~~ — done
- ~~Server read/write/idle timeouts~~ — done
- ~~Rate limiter map capped at 10,000 entries~~ — done
- ~~Stadia Maps API key restricted to production domain~~ — done
- ~~Fatal error screen on init failure~~ — done
- ~~External uptime monitor (Better Stack or UptimeRobot)~~ — done, UptimeRobot
- ~~Public status page~~ — done
- ~~Feedback link in the app~~ — done
- ~~Privacy note~~ — done
- ~~Incident post-mortem template and process~~ — done

---

## 18. Phase 9 — User Accounts

### Goal
Introduce persistent, server-side user identity. Users sign in to save commutes, preferences, and notification settings that follow them across devices. This is the foundation for the Pro subscription tier and push notifications.

### Status — complete (2026-10-15)

| Issue | PRs | |
|---|---|---|
| #88 P9-1 | #95 | Postgres on Fly, migration framework, API spec |
| #89 P9-2 | #96, #97 | JWT auth (register, login, refresh) and Google sign-in |
| #90 P9-2b | #98 | Email verification and password reset through Resend |
| #91 P9-3 | #99 | Feature flags with tier gating |
| #92 P9-4 | #100, #101 | Frontend auth client, sign-in modal, verify and reset pages |
| #93 P9-5 | #102, #103 | Saved commutes, backend and UI |
| #94 P9-6 | #108, #109 | Account settings: display name, password change, account deletion |

The scope below is the original plan. What shipped differs in two places: saved commutes are capped at 20 per user for everyone while every feature is free, and notification preferences, default zoom and preferred direction wait for Phase 13 and Pro.

### Scope
- OAuth sign-in (Google as the initial provider)
- Auth state persisted in browser; JWT sent with API requests
- The API server validates tokens on protected endpoints
- Saved commutes: origin, destination, label, notification preferences
- Maximum 5 saved commutes per free user, unlimited for Pro
- "My Commute" shortcut in the UI: one tap to show saved route arrival times
- Settings page: notification preferences, default zoom, preferred direction
- Account tier (free vs. Pro) stored server-side and enforced on both client and API

### Key Implementation Notes

#### Auth flow
```
User clicks "Sign in"
→ OAuth popup (Google)
→ Provider returns ID token (JWT)
→ Browser includes token in Authorization header on /api/* requests
→ API middleware validates token, extracts uid
→ Requests scoped to that user's data
```

#### Data model
Postgres on Fly, created by `api/migrations/` (001–005):
```
users                 id, email, display_name, avatar_url, password_hash, provider,
                      email_verified, tier ('free' | 'pro'), created_at, updated_at, deleted_at
                      (email unique among accounts that are not deleted)
refresh_tokens        id, user_id → users, token_hash, expires_at, created_at
verification_tokens   id, user_id → users, token_hash, kind, expires_at, created_at
commutes              id, user_id → users, origin_stop_id, origin_name,
                      dest_stop_id, dest_name, label, created_at
features              name, required_tier, description
```

#### Anonymous → authenticated migration
Users who saved preferences in `localStorage` are prompted to sign in. On sign-in, local data is migrated to the server and local storage is cleared.

### Decisions
- **Auth: our own JWT auth in the Go API**, not Firebase Auth, Auth0 or Clerk. Google sign-in only supplies an ID token, which the API verifies before issuing its own short-lived access token and a rotating refresh token.
- **Storage: Postgres on Fly.io**, not Firestore. It keeps the backend in one stack and in one region with the API.

---

## 19. Phase 10 — Security Hardening + Monitoring

### Goal
Make the accounts from Phase 9 safe before any traffic push: account deletion that really deletes, tests against a real Postgres in CI, rate limits a forged header can't get around, sessions and inputs that fail closed, a Content Security Policy, and alerts for the failures UptimeRobot can't see. Scoped by an engineering review on 2026-10-16.

### Status — complete (2026-11-03)

| Issue | PR | |
|---|---|---|
| #110 P10-0 | #121 | Account deletion releases the email, deletes commutes right away, and purges hourly with a heartbeat metric |
| #111 P10-1 | #122 | Postgres service in CI, auth handler regression tests |
| — | #123 | Generated architecture map (`npm run arch`), CI check for a stale map or an unknown outside host, enforced Go skip list |
| #112 P10-2 | #125 | Rate limiting by `Fly-Client-IP`, so a forged `X-Forwarded-For` can't escape it; LRU eviction; separate limits for password endpoints; JSON 429s |
| #126 P10-3a | #128 | Single-use refresh token rotation, cross-tab refresh lock, revoke on sign-out |
| #127 P10-3b | #132 | JWT secret fails closed, body and field limits, 72-byte password cap, atomic password reset, email timeout and send metric |
| #114 P10-4 | #135 | Enforced CSP and security headers in `vercel.json`, one shared `API_BASE`, local development docs |
| #120 P10-5 | #137 | Alerts for server errors, database disk and API memory; three dashboard panels; and a fix that lets the metrics check open alert issues at all |

#113 (P10-3) was split into #126 and #127.

### Deferred
- **#115, before Pro billing launches:** Google sign-in taking over unverified email signups, and feature flags that fail closed on unknown names. Neither has any effect while every feature is free.
- **Static schedule age:** moved to #130, which adds it together with reloading the schedule while the API runs.

---

## 20. Phase 11 — SEO + Shareable URLs

### Goal
Give search engines and people something to link to. Before this phase the site was one indexable URL with no body text, and the `vercel.json` catch-all returned 200 for any path. Generic map searches can't be won, so the plan targets long-tail searches for individual stations and lines, with a page for each. Distribution (Reddit, Show HN) brings the first visitors. Phase 10 had to ship first, so that traffic arrives to rate limits, a CSP and working alerts.

### Status — complete

| Issue | | Notes |
|---|---|---|
| #116 P11-0 | Search Console + Bing baseline | Manual. Search Console and Bing verified and the sitemap submitted on 2026-12-04. The baseline numbers come from the Performance report. |
| #117 P11-1 | Station and line URLs with deep linking | Station slugs include the complex id (`/station/611-times-sq-42-st`), because 55 complex names repeat. |
| #118 P11-2 | Pre-rendered station and line pages + generated sitemap | Split into #153 (line stop order), #154 (station and line panels) and #155 (pre-built pages, sitemap and the home panel). 445 station pages and 26 line pages. Line stop order comes from `stop_times.txt`, extracted at build time and never copied into `public/`. |
| #160, #161, #164 | Line focus, next-train times, station dot size | A selected line lights up its stops, Next stops rows show the next train, and station dots grow with zoom and have a 44px tap area. |
| #119 P11-3 | Real 404s, canonical URLs, noindex auth pages | Removes the catch-all rewrite, so it must merge after #118. Old and id-only station links are forwarded to their page from the 404. |
| #152 | Trip From/To fields on Escape and blur | The fields go back to the station they picked instead of closing the trip panel. |
| #174 P11-4 | Googlebot loads the data files | robots.txt blocked `/gtfs/`, so Google rendered the fallback map. The data files are now allowed and carry an `X-Robots-Tag: noindex` header instead. |

### Design constraint
A station page shows the same text a visitor sees on the map. The panel sits on the left on desktop and in a bottom sheet on phones, on the pre-built page and in the app alike, so the text stays visible. Showing it to crawlers while hiding it from visitors is cloaking.

---

## 21. Phase 12 — Ask in Plain English

### Goal
Add a natural language interface powered by Claude API tool use. Users can ask questions like "What's the fastest way from Astoria to the West Village right now?" and receive a reasoned, real-time answer that accounts for live arrivals, service alerts, and the user's saved commutes. This is the headline Pro feature — expensive to run (LLM inference per query), clearly premium, and genuinely useful.

### Scope
- Claude API integration with tool use (function calling)
- Tool definitions that expose the app's data layer to the model
- Chat input UI accessible from the main map view
- Agent response displays reasoning and highlights the recommended route on the map
- Answers only what the rider asks. Messages the rider didn't ask for (late-train warnings, reroutes) need push and belong to Phase 13

### Tool Definitions

```js
const tools = [
  {
    name: "get_arrivals",
    description: "Get next train arrivals at a station by name or ID",
    input_schema: {
      properties: {
        station_name: { type: "string" },
        route_id: { type: "string", description: "Optional — filter by route" }
      }
    }
  },
  {
    name: "plan_route",
    description: "Find the best route between two stations",
    input_schema: {
      properties: {
        origin: { type: "string" },
        destination: { type: "string" },
        depart_at: { type: "string", description: "ISO 8601 datetime, defaults to now" }
      }
    }
  },
  {
    name: "get_service_status",
    description: "Get current service alerts and delays for a line or all lines",
    input_schema: {
      properties: {
        route_id: { type: "string", description: "Optional — omit for all lines" }
      }
    }
  },
  {
    name: "highlight_route",
    description: "Highlight a route segment on the map",
    input_schema: {
      properties: {
        station_ids: { type: "array", items: { type: "string" } },
        route_id: { type: "string" }
      }
    }
  }
]
```

### Agent Architecture
```
User query → Claude API (tool use)
  → tool_use: get_arrivals("14 St-Union Sq")
  → tool_result: [{ route: "4", minutes: 2 }, { route: "6", minutes: 5 }]
  → tool_use: plan_route("14 St-Union Sq", "72 St")
  → tool_result: { legs: [...], totalMinutes: 18, optimalCar: "front 3 cars" }
  → final text response + highlight_route side effect → map update
```

The `highlight_route` tool is the bridge between the AI layer and the map: Claude decides which route to show, and the tool call triggers the existing map highlight function.

---

## 22. Phase 13 — Push Notifications and Commute Intelligence

### Goal
Alert users before their train arrives and when their commute is disrupted, even when the app is not open in the foreground. Smart notifications — filtered, timed, and contextualized to the rider's saved routes — are a core Pro feature. This phase also carries the proactive commute intelligence planned with the agent: it reuses Phase 12's tools to tell the rider about their commute before they ask.

### Scope
- Push notifications via service worker (web) and native push (mobile, Phase 14)
- Notification types: departure reminder ("Your 6 train leaves 14th St in 3 min"), delay alert ("Your A train is running 12 min late")
- User sets notification preferences per saved commute: alert window (e.g., 5/10/15 min before scheduled departure), delay threshold
- The API server schedules notification dispatch based on GTFS-RT data
- Free users see alerts in-app; Pro users get push notifications before they leave
- Proactive commute intelligence (Pro): "Your usual 8:42am 4 train is running 8 minutes late — you have time for coffee"
- Context-aware suggestions: "Take the express, it's running ahead of schedule"
- Proactive rerouting when delays hit a saved route
- The proactive messages reuse Phase 12's `get_arrivals`, `plan_route` and `get_service_status` tools to word the alert and suggest the alternative

### Key Implementation Notes

#### Notification dispatch
A scheduled job on the API server (every refresh cycle) checks:
1. For each Pro user with notifications enabled, load their saved commutes
2. For each commute, check GTFS-RT arrivals at the origin station
3. If next arrival is within the user's alert window, send push notification
4. Deduplicate: track `{ tripId, notifiedAt }` to avoid repeat alerts for the same trip

#### Delay alerting
Compare current `TripUpdate.arrival.delay` against the user's delay threshold. If threshold exceeded for a trip on the user's commute route, dispatch a delay alert notification.

### Open questions
- ~~Push delivery: Web Push API (no vendor dependency) vs. FCM (better reliability, adds Google dependency).~~ Decided: Web Push API, the same no-vendor choice as the auth stack. Mobile native push requires APNs for iOS regardless.
- Notification frequency capping: riders don't want 10 alerts on a bad morning. Need a per-commute cooldown or digest mode.

---

## 23. Phase 14 — Mobile App

### Goal
Give riders a homescreen icon, reliable push notifications, and offline access. The web app already works on mobile browsers; this phase adds the native shell that unlocks platform capabilities the browser restricts.

### Scope
- Native shell wrapping the existing web app (Capacitor or similar)
- iOS and Android distribution via App Store and Google Play
- Native push notification integration (APNs, FCM)
- Offline schedule access: downloaded timetables usable in subway dead zones (Pro)
- Background location for proactive departure alerts (Pro, opt-in)

### Open questions
- Capacitor vs. React Native vs. PWA-only: Capacitor preserves the existing codebase. React Native would require a rewrite but produces a more native feel. A well-tuned PWA with Web Push may be sufficient for Android but iOS restricts background execution and push.
- App Store review: transit apps are straightforward, but the review process adds release cycle overhead.

---

## 24. Phase 15 — Multi-Modal Routing

### Goal
Extend the trip planner beyond subway-only trips. Riders rarely take a single mode — they walk to a station, ride, then walk or bike the last mile. Multi-modal routing closes the gap between "the subway gets you close" and "you've arrived."

### Scope
- Walking legs with real street-level routing (not straight-line distance)
- Citibike integration: bike-share as a first/last-mile option, using Citibike's GBFS feed for real-time dock availability
- Bus legs using MTA Bus Time GTFS-RT feeds
- Ferry legs (NYC Ferry publishes GTFS)
- The RAPTOR core stays subway-focused; walking and biking legs are pre/post-transit and connect to the nearest suitable station

### Open questions
- Walking routing requires a street graph (OpenStreetMap data + a routing engine like OSRM or Valhalla). Hosting one adds infrastructure cost. An alternative: use a third-party walking API for the short legs only.
- Citibike dock availability changes by the minute. Showing "12 bikes available" at plan time vs. arrival time is a data freshness problem.

---

## 25. Phase 16 — Accessibility Routing

### Goal
Let riders who need step-free access plan trips confidently. Only 28% of NYC subway stations are ADA accessible, and elevator outages are common. No mainstream app combines real-time elevator status with trip planning.

### Scope
- Elevator-aware routing: trip planner avoids stations without working elevators
- Real-time elevator/escalator outage data from MTA's equipment status feed
- Accessible route alternatives: when the planned route's elevator goes out, suggest the next best step-free path
- Elevator status alerts for saved routes (Pro): "The elevator at 14th St-Union Sq is out of service; here's your next best route"
- Visual distinction on the map: accessible stations marked, out-of-service elevators flagged

### Design note
Basic accessible routing (plan a step-free trip) should be free. The premium layer is proactive alerting — notifications when an elevator on your saved route goes down, with an automatic reroute suggestion. Charging for basic accessibility information would be ethically wrong.

### Open questions
- MTA publishes elevator/escalator status through their API, but the data format and update frequency need investigation.
- The car positioning spike (Phase 8) already mapped platform entrances, including elevator entrances. 65% of elevators sit in an outer third of their platform — strong car-positioning signal for accessibility.

---

## 26. Monetization

### Free tier
The free product must be good enough to build a daily habit. It is the acquisition funnel.

- Live train map with real-time positions
- Basic trip planning (A to B, next departure)
- Service alerts and line status
- Station search
- Line filtering
- Express/local distinction

### Pro tier
Features that add personal, ongoing value on top of a working product. Target: $4/month or $30/year.

| Feature | What it does | Why it's Pro |
|---|---|---|
| AI route assistant | Natural language trip planning, context-aware suggestions, proactive rerouting | LLM inference cost per query |
| Smart notifications | Push alerts scoped to saved routes and commute times, contextualized and timed | Requires user accounts + push infrastructure + per-user computation |
| Commute analytics | Historical reliability scores, average trip duration by day/time, delay frequency | Requires data aggregation over weeks of real-time feeds |
| Multi-stop planning | Plan routes with 3+ stops (school → office → gym) | Combinatorial routing cost; free gets A-to-B |
| Offline schedules | Download timetables for use in subway dead zones | Storage and delivery infrastructure |
| Historical patterns | "The 2/3 at this station is usually 3 minutes late at this time" | Requires long-term data collection and analysis |
| Elevator status alerts | Proactive rerouting when an elevator on a saved route goes down | Per-user monitoring; basic accessible routing stays free |

### Market signal
Citymapper Pro: $5/month. Transit Royale: $3/month. The transit app market supports a $3–5/month price point for features that save commute time daily.

---

## 27. Data Sources

| Source | URL | Format | Update frequency | Auth required |
|---|---|---|---|---|
| GTFS Static (subway) | `http://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip` | ZIP (CSV files) | A few times per year | None |
| GTFS-RT 1/2/3/4/5/6/7/S | `https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs` | Protobuf | ~30s | None |
| GTFS-RT A/C/E | `.../nyct%2Fgtfs-ace` | Protobuf | ~30s | None |
| GTFS-RT B/D/F/M | `.../nyct%2Fgtfs-bdfm` | Protobuf | ~30s | None |
| GTFS-RT G | `.../nyct%2Fgtfs-g` | Protobuf | ~30s | None |
| GTFS-RT J/Z | `.../nyct%2Fgtfs-jz` | Protobuf | ~30s | None |
| GTFS-RT N/Q/R/W | `.../nyct%2Fgtfs-nqrw` | Protobuf | ~30s | None |
| GTFS-RT L | `.../nyct%2Fgtfs-l` | Protobuf | ~30s | None |
| GTFS-RT SIR | `.../nyct%2Fgtfs-si` | Protobuf | ~30s | None |
| Service Alerts | `.../camsys%2Fsubway-alerts` | Protobuf | ~30s | None |
| Elevator/Escalator | `.../nyct%2Fgtfs-elevator-escalator` | Protobuf | ~5min | None |
| Supplemented GTFS | `https://rrgtfsfeeds.s3.amazonaws.com/gtfssupplemented.zip` | ZIP (CSV) | Hourly | None |
| NYC Ferry GTFS | `https://nycferry.connexionz.net/rtt/public/utility/gtfs.aspx` | ZIP (CSV) | Periodic | None |
| CitiBike GBFS | `https://gbfs.lyft.com/gbfs/2.3/bkn/en/station_status.json` | JSON | ~30s | None |
| MTA Ridership by Car | NY State Open Data | CSV | Historical | None |

---

## 28. API Reference

### Phase 4 — Go Proxy (Fly.io) — retired 2026-08-12

Removed in the Phase 6 cleanup. Nothing has called it since the frontend moved to
the JSON API in P5-6; kept here as a record of the Phase 1–4 architecture.

```
GET /proxy?url=<encoded-mta-feed-url>
GET /health

Response headers:
  X-Cache: HIT | MISS
  Content-Type: application/x-protobuf
  Access-Control-Allow-Origin: *
```

The proxy only forwards to `api-endpoint.mta.info` and `rrgtfsfeeds.s3.amazonaws.com`. All other target URLs return 403.

### Phase 5+ — Go API Server (Fly.io)

```
GET /api/arrivals/:stationId
  → [{ routeId, direction, minutes, tripId }, ...]

GET /api/vehicles
  → [{ vehicleId, routeId, lat, lng, bearing, stopId, timestamp }, ...]

GET /api/gtfs/stops.txt
GET /api/gtfs/shapes.txt
GET /api/gtfs/trips.txt
GET /api/gtfs/routes.txt
  → raw GTFS static file text (loaded from ZIP at server startup)

GET /health
  → { status: "ok", lastRefresh: "<RFC3339>", feedsLoaded: 8 }

Response headers:
  Content-Type: application/json (or text/plain for /api/gtfs/*)
  Access-Control-Allow-Origin: *
  X-Cache: HIT | MISS
```

### Frontend Modules (public API surface)

```js
// src/core/geo.js
geoToXZ(lat, lng) → { x, z }
xzToGeo(x, z)    → { lat, lng }
haversineKm(a, b) → number
downsample(points, maxPoints) → points[]

// src/core/gtfs-parser.js
parseCSV(text)                  → Object[]
parseRoutes(text)               → { [routeId]: RouteInfo }
parseStops(text)                → { stations: Station[], childToParent: {} }
parseShapes(text)               → { [shapeId]: ShapePoint[] }
parseTripsToRouteShapes(t, s)   → { [routeId]: [lat,lng][] }
parseGTFS(stops, routes, shapes, trips) → GTFSData
buildStationComplexes(stations) → Complex[]

// src/core/color.js
contrastColor(hex) → '#000' | '#fff'
hexToRGB(hex)      → { r, g, b }
```

---

## 29. Test Strategy

### Principles
- **Only `src/core/` is unit-tested.** Scene and UI code depends on Three.js and the DOM — both require a browser to run meaningfully. Tests live in `tests/unit/` and run in Node via Vitest with zero DOM setup.
- **Go backend is fully unit-tested** using `net/http/httptest`. No live network calls in tests.
- **Integration tests** (Phase 2+) use fixture protobuf binaries checked into `tests/fixtures/` — real snapshots of MTA feeds captured at a point in time.
- **No mocks for core logic.** Functions in `src/core/` take plain data in and return plain data out. Mocking is never needed.

### Running tests
```bash
# JavaScript unit tests
npm test                    # run once
npm run test:watch          # watch mode
npm run test:coverage       # with V8 coverage report

# Go backend tests
cd api && go test ./...
cd api && go test ./... -v      # verbose
cd api && go test ./... -race   # race detector

# CI (runs automatically on every push and PR)
# See .github/workflows/deploy.yml
```

### Coverage targets
| Module | Target |
|---|---|
| `src/core/geo.js` | 100% |
| `src/core/gtfs-parser.js` | 100% |
| `src/core/color.js` | 100% |
| `api/` (handler logic) | >90% |
| `api/routing.go` (Phase 8 — RAPTOR) | 100% |

Scene and UI modules are excluded from coverage requirements — they are tested manually and via visual inspection.

---

## 30. Deployment

### Branches and releases

`master` is production: Vercel deploys it to localexpress.nyc and the Deploy
workflow deploys the API to Fly.io. Changes reach it on one of two tracks.

| | Small update | Big feature |
|---|---|---|
| For | A bug fix, a small API change, docs | Several tickets, or anything not safe to ship halfway |
| Branch from | `master` | `phase-N`, cut from `master` |
| PR into | `master`, squash-merged | `phase-N`, squash-merged |
| Reaches production | When its PR merges | When the phase PR merges into `master` |

```bash
# Start a phase
git checkout master && git pull
git checkout -b phase-11 && git push -u origin phase-11

# Each ticket in it
git checkout phase-11 && git pull
git checkout -b <ticket-slug>
gh pr create --base phase-11
gh pr merge <N> --squash --delete-branch

# After a small update lands on master mid-phase
git checkout phase-11 && git pull && git merge origin/master && git push

# Land the phase
gh pr create --base master --head phase-11 --title "Phase 11: …" --body "Closes #118, closes #119"
gh pr merge <N> --merge --delete-branch
```

- The phase PR is merged with a merge commit, not a squash, so each ticket stays
  its own commit on `master` and can be reverted on its own.
- GitHub closes issues from "Closes #N" only on merges into `master`, so the
  phase PR lists every issue in the phase.
- A phase branch is merged once, then deleted; the next phase gets a new one.
  The old `phase-6` branch outlived its squash merges and diverged after each.
- Pushes to `phase-*` run the tests, and Vercel deploys the branch to a fixed
  preview URL. Once the phase PR is open, each push runs the tests twice (the
  push run and the pull_request run), each in its own concurrency group so
  neither cancels the other (#191). The preview calls the production API and has no street map
  (Stadia tiles are limited to localexpress.nyc).
- Rulesets protect `master` (PRs only, the three test jobs must pass, no force
  pushes or deletion) and `phase-*` (no force pushes).

### Frontend (Vercel)

Vercel's Git integration owns frontend deploys. Every push builds on Vercel using
`vercel.json`'s `buildCommand`; `master` goes to production, every other branch to a
preview URL. No GitHub Actions job is involved.

```bash
# One-time setup (only needed for manual deploys)
npm i -g vercel
vercel link   # creates .vercel/project.json

# Manual deploy — normally unnecessary
npm run build
vercel deploy --prod
```

> The workflow used to deploy the frontend *as well*, and the two pipelines silently
> diverged — see "GTFS static data was missing from every deployment" in section 13.
> There is deliberately only one frontend deploy path now.

`vercel.json` configures:
- Build command: `npm run build`
- Output directory: `dist/`
- A `/status` redirect to the uptime page, and rewrites for `/verify` and
  `/reset-password` only. Every other path is a real file, a pre-built station
  or line page, or the 404 page (#119)
- `trailingSlash: false`
- The CSP and security headers, and `X-Robots-Tag: noindex` on the data files (#174)
- Asset cache headers: `Cache-Control: public, max-age=31536000, immutable` for hashed chunks

### Go Proxy — Phase 4 (Fly.io) — retired 2026-08-12

The `proxy/` directory, its CI job, and the `nyc-subway-proxy` Fly app were removed in
the Phase 6 cleanup. The frontend has talked to the Go API server since P5-6.

For the record, it ran on region `ewr` (Newark), 256 MB memory, auto-stop when idle, and
a `GET /health` check every 15s.

### Go API Server — Phase 5 (Fly.io)

```bash
# One-time setup
flyctl apps create nyc-subway-api

# Manual deploy (from the repo root)
cd api && flyctl deploy --remote-only --ha=false

# Automatic: push to master triggers GitHub Actions → deploy.yml
```

`api/fly.toml` configures: region `ewr`, 512 MB memory, `min_machines_running = 1`
with `auto_stop_machines = 'off'`, and a `GET /health` check every 15s with a 30s
grace period.

Key settings and why:

- **Never scales to zero** — the background goroutine refreshes the GTFS-RT feeds
  every 30s, so a stopped machine serves stale data.
- **30s health-check grace period** — `main()` downloads and unzips the 5.6 MB GTFS
  static ZIP before it starts listening; a shorter grace kills the machine at boot.
- **512 MB** — measured peak RSS is ~51 MB; the headroom is cheap insurance against an
  OOM restart, which would dump the cache and re-download the ZIP.

Always deploy with `--ha=false`. The cache is in-process, so a second machine would
poll MTA independently and serve inconsistent data depending on which one a request
lands on.

### GitHub Secrets Required

| Secret | Phase | Source |
|---|---|---|
| `FLY_API_TOKEN` | 5+ | `fly tokens create org <slug>` — org-scoped, so it can deploy `nyc-subway-api` |
| `FLY_METRICS_TOKEN` | 8+ | `fly tokens create readonly -o personal` — read-only, used only by the metrics check |

The `VERCEL_TOKEN`, `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID` secrets are no longer used;
Vercel's Git integration authenticates itself. They can be deleted from the repository.

---

## 31. Out of Scope

These features are intentionally excluded from current phases:

| Feature | Reason excluded |
|---|---|
| Ticket purchasing / OMNY integration | Requires MTA partnership; not buildable independently |
| LIRR / Metro-North | Different GTFS feeds, different fare structure, different rider problems. Revisit if multi-city expansion (Phase 15+) proves the architecture generalizes. |
| Real-time crowding data via computer vision | Requires hardware access to MTA cameras; not publicly available |

Previously excluded, now planned:

| Feature | Moved to |
|---|---|
| Native iOS / Android app | Phase 14 — Mobile App |
| Bus routing | Phase 15 — Multi-Modal Routing (as one mode among several) |
| Walking directions | Phase 15 — Multi-Modal Routing (first/last-mile legs) |
| Paid subscription | Section 26 — Monetization |

---

## 32. Future Ideas

Unscheduled ideas worth exploring. Not yet scoped or ticketed.

| Idea | What it would be | Open questions |
|---|---|---|
| Public bathrooms layer | A toggleable map overlay of NYC public restrooms, in the style of the station entrances layer: one GeoJSON source with name, hours and accessibility. | Data source. Google Maps' terms restrict copying its content onto a non-Google map, so a shared Maps list can only be a cross-check. Official sources to check first: NYC Open Data and restrooms inside stations. |
| Historical train-car explorer | An explore page or subdomain (e.g. `explore.localexpress.nyc`) of interactive 3D simulators of subway cars through history, grouped by owner: IRT, BMT, IND, then the R-type contracts. Visitors can take each car apart: internals, labels, exploded views, a turntable, assemblies, power and data. | Built with the `/teardown` skill, one self-contained page per car class. Needs sourced specs for each class and licensing checks for diagrams and photos. Start with one well-documented car to size the effort. Overlaps with Phase 11 SEO. |
