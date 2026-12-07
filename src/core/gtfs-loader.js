// src/core/gtfs-loader.js
// Fetches MTA GTFS static files from /gtfs/ and falls back to embedded data
// if any file is missing or the fetch fails.

import { parseGTFS } from './gtfs-parser.js';
import { buildStationMeta } from './station-meta.js';
import { parseEntrances, indexByComplex } from './entrances.js';
import { EMBEDDED_STATIONS, EMBEDDED_ROUTES, EMBEDDED_SHAPES } from '../data/embedded.js';

// Exported so the vercel.json tests can check every file crawlers need (#174).
export const GTFS_FILES = ['stops.txt', 'routes.txt', 'shapes.txt', 'trips.txt'];
const GTFS_BASE  = '/gtfs';

export async function loadGTFS() {
    // fetch all four GTFS files in parallel via Promise.allSettled
    const results = await Promise.allSettled(
        GTFS_FILES.map(f => fetch(`${GTFS_BASE}/${f}`))
    );

    // if any fetch fails, returns non-ok, or returns HTML (Vite SPA fallback), use embedded data
    for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.status === 'rejected' || !r.value.ok) {
            console.warn(`[gtfs-loader] failed to load ${GTFS_FILES[i]} — using embedded data`);
            return null;
        }
        const ct = r.value.headers.get('content-type') ?? '';
        if (ct.includes('text/html')) {
            console.warn(`[gtfs-loader] ${GTFS_FILES[i]} returned HTML — using embedded data`);
            return null;
        }
    }

    // all four succeeded — resolve text content in parallel
    // null signals to the caller that it should fall back to embedded data
    const [stops, routes, shapes, trips] = await Promise.all(
        results.map(r => r.value.text())
    );
    return { stops, routes, shapes, trips };
}

// True when the last loadAndParseGTFS() call fell back to the embedded dataset.
// The fallback yields 45 stations against the real feed's ~496, so a map built
// from it looks plausible while being roughly 9% of the network — worth telling
// the user about rather than only logging. See showEmbeddedDataWarning.
export let usingEmbeddedData = false;

/**
 * Per-station borough and direction labels, from MTA's Subway Stations dataset.
 *
 * Deliberately not fatal, and deliberately not bundled with the GTFS load
 * above: without it the popup's direction tabs fall back to "Northbound" and
 * "Southbound", which is worse but still usable, whereas without GTFS there is
 * no map at all. Different severities should not share a failure path.
 */
export async function loadStationMeta() {
    try {
        const res = await fetch('/stations.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // The SPA rewrite answers 200 with index.html for anything missing, so
        // the content type is the only thing that distinguishes a real file
        // from the app shell. This is the failure that once hid a broken GTFS
        // pipeline for weeks.
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('text/html')) throw new Error('got HTML, not JSON');
        return buildStationMeta(await res.json());
    } catch (err) {
        console.warn(`[gtfs-loader] station metadata unavailable (${err.message}) — direction tabs will use compass headings`);
        return buildStationMeta([]);
    }
}

/**
 * Street entrances, grouped by the complex they serve.
 *
 * Degrades to an empty index rather than failing the page: entrances are an
 * enrichment, and a map with no entrance dots is still a working map. Same
 * content-type guard as the metadata above, for the same reason — the SPA
 * rewrite answers 200 with index.html for a file that is not there.
 */
export async function loadEntrances() {
    try {
        const res = await fetch('/entrances.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('text/html')) throw new Error('got HTML, not JSON');
        return indexByComplex(parseEntrances(await res.json()));
    } catch (err) {
        console.warn(`[gtfs-loader] entrance data unavailable (${err.message}) — station entrances will not be drawn`);
        return new Map();
    }
}

/**
 * Each line's stations in order and its hours, written by build-line-order.mjs
 * during the download (#153, #154).
 *
 * Degrades to no lines rather than failing: without it the station panel loses
 * its next stops and hours tags, and everything else works as before. Same
 * content-type guard as above.
 */
export async function loadLineOrder() {
    try {
        const res = await fetch('/line-order.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('text/html')) throw new Error('got HTML, not JSON');
        const lines = await res.json();
        if (!lines || typeof lines !== 'object' || Array.isArray(lines)) throw new Error('not an object of lines');
        return lines;
    } catch (err) {
        console.warn(`[gtfs-loader] line order unavailable (${err.message}) — stations will show no next stops or hours`);
        return {};
    }
}

export async function loadAndParseGTFS() {
    // call loadGTFS()
    const raw = await loadGTFS();

    // if result is null: call buildFromEmbedded() and return it
    if (raw === null) {
        usingEmbeddedData = true;
        return buildFromEmbedded();
    }

    usingEmbeddedData = false;
    // if result is non-null: call parseGTFS(stops, routes, shapes, trips) and return it
    // both branches return the same shape: { stations, childToParent, routeMap, lineRoutes }
    return parseGTFS(raw.stops, raw.routes, raw.shapes, raw.trips);
}

// Renders a dismissible banner explaining that the map is incomplete. Every
// Vercel deployment before 2026-08-11 shipped without the GTFS files and fell
// back silently; a console.warn nobody reads is not an adequate signal that
// most of the subway is missing.
export function showEmbeddedDataWarning(container) {
    const banner = document.createElement('div');
    banner.id = 'data-warning';
    banner.innerHTML = `
        <span>Showing a limited map — live station data failed to load, so only major stations are displayed.</span>
        <button class="data-warning-close" aria-label="Dismiss">×</button>
    `;
    banner.querySelector('.data-warning-close')
        .addEventListener('click', () => banner.remove());
    container.appendChild(banner);
    return banner;
}

function buildFromEmbedded() {
    // routeMap: reduce EMBEDDED_ROUTES into { [id]: route } keyed by route id
    const routeMap = EMBEDDED_ROUTES.reduce((map, route) => {
        map[route.id] = route;
        return map;
    }, {});

    // lineRoutes: EMBEDDED_SHAPES is already { [routeId]: [[lat, lng], ...] } — use directly
    // childToParent is empty — embedded stations are parents only, no platform children
    // construct a { stations, childToParent, routeMap, lineRoutes } object
    return {
        stations: EMBEDDED_STATIONS,
        childToParent: {},
        routeMap,
        lineRoutes: EMBEDDED_SHAPES,
    };
}
