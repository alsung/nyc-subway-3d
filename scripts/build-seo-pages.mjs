// scripts/build-seo-pages.mjs
// Pre-built pages for every station and line, the home page's panel, and the
// sitemap (#155).
//
// The app is one HTML page that draws everything with JavaScript, so a crawler
// that reads /station/636-jay-st-metrotech without running it finds an empty
// map. This writes a real page for each station and line: the app's own
// index.html with that page's title, description and canonical URL, and its
// panel already open and filled in. The panel comes from core/place-card.js,
// the same code the app draws it with, so a visitor and a crawler read the same
// text, and the app takes the panel over when it loads (popup.js, line-panel.js).
//
// Runs after `vite build` and before verify-build.mjs, from the data the build
// just copied into dist/, so the pages describe exactly what ships. Vercel
// serves /station/<slug> from dist/station/<slug>/index.html, and any address
// with no file from dist/404.html, with a 404 status (#119). This writes that
// page too: a way back to the map, every line, and the list of real pages its
// script uses to send an old or trimmed station link on to the right one.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseStops, parseRoutes, buildStationComplexes } from '../src/core/gtfs-parser.js';
import { buildStationMeta, complexIdIndex } from '../src/core/station-meta.js';
import { parseEntrances, indexByComplex, entranceCount } from '../src/core/entrances.js';
import {
    escapeHtml, stationModel, lineModel, stationPanelElementHtml, linePanelElementHtml, searchHomeElementHtml,
    homeLinesHtml,
} from '../src/core/place-card.js';
import {
    SITE, HOME, stationPageMeta, linePageMeta, stationJsonLd, lineJsonLd, sitemapXml,
} from '../src/core/page-meta.js';

const DIST = 'dist';

// Where index.html marks the panel's place, inside #ui.
const PANEL_MARKER = /<!-- place-panel:[\s\S]*?-->/g;

// Where index.html marks the home panel's place, just after the search bar.
// Only the home page fills it; every other page has it removed, so a station
// page carries one heading, its station's.
const HOME_MARKER = /<!-- search-home:[\s\S]*?-->/g;

// What feed ids and colors must look like before they go into file paths and
// style attributes. MTA's feed matches all three today. Anything else fails the
// build, rather than writing a page outside dist/ or styling every line link
// with whatever the field held (phase 11 review).
const ROUTE_ID = /^[A-Za-z0-9]+$/;
const COMPLEX_ID = /^\d+$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

/** The feed's ids and colors that can't safely go into a page's path or style. */
export function feedProblems({ routeMap, lineIds, complexIds }) {
    const problems = [];
    for (const [id, route] of Object.entries(routeMap)) {
        if (!ROUTE_ID.test(id)) problems.push(`route id ${JSON.stringify(id)}`);
        for (const key of ['color', 'textColor']) {
            if (!COLOR.test(route[key])) problems.push(`route ${id} ${key} ${JSON.stringify(route[key])}`);
        }
    }
    for (const id of lineIds) if (!ROUTE_ID.test(id)) problems.push(`line id ${JSON.stringify(id)}`);
    for (const id of complexIds) if (!COMPLEX_ID.test(id)) problems.push(`complex id ${JSON.stringify(id)}`);
    return problems;
}

/**
 * Where a page's file goes, which must be inside the output folder. Paths come
 * from feed ids, so this is the last guard before a write.
 */
export function pageFile(dist, path) {
    const root = resolve(dist);
    const file = resolve(root, `.${path}`, 'index.html');
    if (!file.startsWith(root + sep)) throw new Error(`${path} would be written outside ${dist}/`);
    return file;
}

/**
 * Whether a built page carries this panel open: there, a place panel, and not
 * hidden. Reads the class list as words, whatever order the classes are in.
 */
export function panelIsOpen(html, panelId) {
    const classes = new RegExp(`id="${panelId}" class="([^"]*)"`).exec(html)?.[1].trim().split(/\s+/);
    return Boolean(classes?.includes('place-panel') && !classes.includes('hidden'));
}

// Replaces a pattern that must be in the html exactly once. A template that has
// lost one fails the build, rather than shipping pages that are quietly wrong.
function swapOnce(html, pattern, replacement, what) {
    const found = html.match(pattern)?.length ?? 0;
    if (found !== 1) throw new Error(`index.html has ${found} ${what}, expected exactly one`);
    // A function, so a "$" in a station name is never read as a pattern.
    return html.replace(pattern, () => replacement);
}

/**
 * One page: the app's index.html with this page's head and its panel open.
 *
 * Every tag it replaces must be in the template exactly once. A template that
 * has lost one fails the build, rather than shipping 471 pages that all claim
 * to be the home page.
 *
 * @param {string} template dist/index.html
 * @param {{title: string, description: string, path: string, jsonLd: object, panelHtml: string}} page
 */
export function renderPage(template, page) {
    const url = `${SITE}${page.path}`;
    const attr = escapeHtml;
    let html = template;
    const swap = (pattern, replacement, what) => { html = swapOnce(html, pattern, replacement, what); };
    swap(/<title>[^<]*<\/title>/g, `<title>${escapeHtml(page.title)}</title>`, '<title> tags');
    swap(/<meta name="description" content="[^"]*" \/>/g,
        `<meta name="description" content="${attr(page.description)}" />`, 'description tags');
    swap(/<link rel="canonical" href="[^"]*" \/>/g, `<link rel="canonical" href="${attr(url)}" />`, 'canonical links');
    swap(/<meta property="og:title" content="[^"]*" \/>/g,
        `<meta property="og:title" content="${attr(page.title)}" />`, 'og:title tags');
    swap(/<meta property="og:description" content="[^"]*" \/>/g,
        `<meta property="og:description" content="${attr(page.description)}" />`, 'og:description tags');
    swap(/<meta property="og:url" content="[^"]*" \/>/g, `<meta property="og:url" content="${attr(url)}" />`, 'og:url tags');
    // JSON inside a script element ends at the first "</script", so "<" is
    // written as its escape. Search engines read the data; the browser doesn't
    // run it, so the site's script-src policy doesn't apply.
    const json = JSON.stringify(page.jsonLd).replace(/</g, '\\u003c');
    swap(/<\/head>/g, `<script type="application/ld+json">${json}</script>\n</head>`, '</head> tags');
    swap(PANEL_MARKER, page.panelHtml, 'place-panel markers');
    swap(HOME_MARKER, '', 'search-home markers');
    return html;
}

/**
 * The home page: the app's index.html with the home panel under the search bar.
 * Its head already describes the home page, so only the panel goes in.
 *
 * @param {string} template dist/index.html
 * @param {string} panelHtml from searchHomeElementHtml
 */
export function renderHome(template, panelHtml) {
    return swapOnce(template, HOME_MARKER, panelHtml, 'search-home markers');
}

export const NOT_FOUND_TITLE = 'Page not found | Local Express';
export const NOT_FOUND_HEADING = 'Page not found';

/**
 * The 404 page (#119), which Vercel serves for any address with no file.
 *
 * It uses the map's stylesheet, so it looks like the site and costs nothing
 * more when the visitor goes on to the map, but not the map's script: a page
 * that isn't there doesn't need to load the subway. It isn't built from
 * index.html for the same reason, and has no canonical link or share card,
 * since it is never the page anyone should land on. noindex covers /404.html
 * itself, the one address that serves it with a 200.
 *
 * @param {{cssHref: string, scriptSrc: string, linesHtml: string,
 *   pagePaths: {stations: Record<string, string>, lines: string[]}}} page
 */
export function renderNotFound({ cssHref, scriptSrc, linesHtml, pagePaths }) {
    const attr = escapeHtml;
    // As with the structured data above: "<" escaped so a path can't close
    // the script element, and the browser doesn't run JSON, so script-src
    // doesn't apply. src/not-found.js reads it.
    const json = JSON.stringify(pagePaths).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(NOT_FOUND_TITLE)}</title>
    <meta name="robots" content="noindex" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />
    <link rel="icon" href="/favicon-16.png" sizes="16x16" type="image/png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <meta name="theme-color" content="#0a0a1a" />
    <link rel="stylesheet" crossorigin href="${attr(cssHref)}" />
    <script type="application/json" id="page-paths">${json}</script>
    <script type="module" crossorigin src="${attr(scriptSrc)}"></script>
</head>
<body>
    <main class="auth-page not-found-page">
        <div class="auth-page-card">
            <h1>${escapeHtml(NOT_FOUND_HEADING)}</h1>
            <p>There's nothing at this address. It may be a typo, or a link to a page that has moved.</p>
            <a class="auth-page-link" href="/">Open the live map</a>
            ${linesHtml}
        </div>
    </main>
</body>
</html>
`;
}

/**
 * The two files vite build made that the 404 page loads: the map's stylesheet,
 * read from dist/index.html, and the page's own script, from dist/assets.
 * Either missing, or more than one, fails the build.
 *
 * @param {string} template dist/index.html
 * @param {string[]} assetFiles the names in dist/assets
 */
export function notFoundAssets(template, assetFiles) {
    const styles = [...template.matchAll(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)">/g)];
    if (styles.length !== 1) throw new Error(`index.html has ${styles.length} built stylesheets, expected exactly one`);
    const scripts = assetFiles.filter(name => /^not-found-[\w-]+\.js$/.test(name));
    if (scripts.length !== 1) throw new Error(`dist/assets has ${scripts.length} not-found scripts, expected exactly one`);
    return { cssHref: styles[0][1], scriptSrc: `/assets/${scripts[0]}` };
}

/** Every station and line page, from the data in a build's output folder. */
export function buildPages(read) {
    const { stations } = parseStops(read('gtfs/stops.txt'));
    const routeMap = parseRoutes(read('gtfs/routes.txt'));
    const meta = buildStationMeta(JSON.parse(read('stations.json')));
    const entrances = indexByComplex(parseEntrances(JSON.parse(read('entrances.json'))));
    const lineOrder = JSON.parse(read('line-order.json'));

    // The same grouping and lookups main.js builds, so a page's panel matches
    // the one the app draws for the same station.
    const complexOf = complexIdIndex(meta);
    const complexById = new Map(buildStationComplexes(stations, complexOf)
        .filter(c => c.complexId)
        .map(c => [String(c.complexId), c]));
    const problems = feedProblems({ routeMap, lineIds: Object.keys(lineOrder), complexIds: [...complexById.keys()] });
    if (problems.length) throw new Error(`the feed has values a page can't use: ${problems.join('; ')}`);
    const stationById = new Map(stations.map(s => [s.id, s]));
    const lookups = {
        complexOf: (id) => complexById.get(String(complexOf.get(id))),
        nameOf: (id) => stationById.get(id)?.name,
    };

    const stationPages = [...complexById.values()].map(complex => {
        const model = stationModel(complex, {
            meta, lineOrder, ...lookups,
            entrances: entranceCount(entrances.get(String(complex.complexId))),
        });
        const head = stationPageMeta(complex, model, routeMap);
        return { ...head, jsonLd: stationJsonLd(complex, head), panelHtml: stationPanelElementHtml(model, routeMap) };
    });
    const linePages = Object.keys(lineOrder).map(lineId => {
        const model = lineModel(lineId, { lineOrder, routeMap, ...lookups });
        const head = linePageMeta(lineId, model, routeMap);
        return { ...head, jsonLd: lineJsonLd(head), panelHtml: linePanelElementHtml(model, routeMap) };
    });
    // Links every line that has a page, so a crawler on the home page reaches
    // all of them, and through their stop lists every station.
    const homePanelHtml = searchHomeElementHtml(routeMap, Object.keys(lineOrder), { landing: true });
    // The 404 page's way on: the same Lines section, and every page by the
    // complex id its address starts with, in the same order as the pages.
    const notFoundLinesHtml = homeLinesHtml(routeMap, Object.keys(lineOrder));
    const pagePaths = {
        stations: Object.fromEntries([...complexById.keys()].map((id, i) => [id, stationPages[i].path])),
        lines: linePages.map(p => p.path),
    };
    return { stationPages, linePages, homePanelHtml, notFoundLinesHtml, pagePaths };
}

/** Titles or paths that more than one page claims. */
export function duplicates(pages, key) {
    const seen = new Map();
    for (const page of pages) seen.set(page[key], (seen.get(page[key]) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([value]) => value);
}

function main() {
    const read = (name) => {
        const path = join(DIST, name);
        try {
            return readFileSync(path, 'utf8');
        } catch {
            throw new Error(`${path} is missing. Did vite build run, after the prebuild download?`);
        }
    };
    const template = read('index.html');
    const { stationPages, linePages, homePanelHtml, notFoundLinesHtml, pagePaths } = buildPages(read);
    const pages = [...stationPages, ...linePages];

    // Two pages with one title compete for the same searches; two with one
    // path overwrite each other. Neither happens with today's data.
    for (const key of ['path', 'title']) {
        const dupes = duplicates(pages, key);
        if (dupes.length) throw new Error(`pages share a ${key}: ${dupes.join('; ')}`);
    }

    // Every file is checked before the first is written.
    const files = pages.map(page => [pageFile(DIST, page.path), page]);
    for (const [file, page] of files) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, renderPage(template, page));
    }
    const assets = notFoundAssets(template, readdirSync(join(DIST, 'assets')));
    writeFileSync(join(DIST, '404.html'), renderNotFound({ ...assets, linesHtml: notFoundLinesHtml, pagePaths }));
    // Last, because every page above was built from this file as it came out of
    // vite build.
    writeFileSync(join(DIST, 'index.html'), renderHome(template, homePanelHtml));
    writeFileSync(join(DIST, 'sitemap.xml'), sitemapXml([HOME.path, ...pages.map(p => p.path)]));

    console.log(`✓ pre-built ${stationPages.length} station pages, ${linePages.length} line pages, the home panel `
        + `and the 404 page, and a sitemap of ${pages.length + 1} URLs`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        main();
    } catch (err) {
        console.error(`\nPre-built pages failed: ${err.message}\n`);
        process.exit(1);
    }
}
