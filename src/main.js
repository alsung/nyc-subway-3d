// src/main.js
// Application entry point. Wires every module together:
// GTFS data → Maplibre map → UI controls → RT refresh loop.
// No business logic lives here — only coordination.

import 'maplibre-gl/dist/maplibre-gl.css';
import { createMap, addStationLayer, setStationAlerts, addRouteLines, addTripPathLayer, applyBasemapRestraint } from './scene/renderer.js';
import { addEntranceLayer, setEntrancesFor } from './scene/entrances.js';
import { addPlatformLayer, setPlatformsFor } from './scene/platform-layer.js';
import { setLineVisibility, highlightLine, clearLineHighlight, dimAllLines, showTripPath, highlightStations, onLitLine } from './scene/lines.js';
import { nearestWithin, targetSize, POINTER_TARGET_PX } from './scene/hit-test.js';
import { linesByStation, reversedAt } from './core/line-order.js';
import { entranceCount } from './core/entrances.js';
import { addTrainLayer, buildRouteIndex, createTrainState, syncTrains, setTrainVisibility, setTrainsEnabled, startTrainLoop } from './scene/train-layer.js';
import { flyToStation, fitPadding } from './ui/camera.js';
import { buildLinesPanel } from './ui/lines-panel.js';
import { buildPopup, showPopup, showPopupLoading, hidePopup, setStationNames, setStationPanel } from './ui/popup.js';
import { buildSearch } from './ui/search.js';
import { buildSearchHome, PHONE_QUERY } from './ui/search-home.js';
import { buildTripPlanner } from './ui/trip-planner.js';
import { tripPathFeatures } from './core/trip-path.js';
import { buildAlertsPanel } from './ui/alerts-panel.js';
import { loadAndParseGTFS, loadStationMeta, loadEntrances, loadLineOrder, usingEmbeddedData, showEmbeddedDataWarning } from './core/gtfs-loader.js';
import { stationModel, lineModel } from './core/place-card.js';
import { HOME, stationPageMeta, linePageMeta } from './core/page-meta.js';
import { setPageHead } from './ui/page-head.js';
import { loadPlatforms, loadCarPositions } from './core/rt-loader.js';
import { buildStationComplexes } from './core/gtfs-parser.js';
import { buildCorridors } from './core/corridors.js';
import { complexIdIndex, buildSearchEntries, searchEntryLabel, routeCountByStation } from './core/station-meta.js';
import { fetchVehicles, fetchArrivals, fetchAlerts } from './core/rt-loader.js';
import { mergeArrivalResults } from './core/arrivals.js';
import { alertedStationIds } from './core/station-alerts.js';
import { readPref, writePref } from './core/prefs.js';
import { tryRestoreSession } from './core/auth.js';
import { loadFeatures } from './core/features.js';
import { loadCommutes } from './core/commutes.js';
import { stationPath, parseStationPath, parseLinePath, lineRouteIds } from './core/slugs.js';
import { buildLinePanel } from './ui/line-panel.js';
import { alertsForTrunk } from './core/alert-status.js';
import { buildAuthButton } from './ui/auth-button.js';
import { buildAuthModal } from './ui/auth-modal.js';
import { buildSettingsModal } from './ui/settings-modal.js';
import { inject as injectAnalytics } from '@vercel/analytics';

const RT_REFRESH_MS = 30_000;
const RT_STALE_MS   = 90_000;

// Bootstraps the entire application. Startup is ordered so nothing waits on a
// dependency it doesn't actually have: the map begins fetching tiles before the
// GTFS download starts, and the search / filter / popup UI renders as soon as
// GTFS resolves rather than waiting for the map's tiles to finish arriving.
// Only the map layers themselves are gated on the map's 'load' event.
function showFatalError() {
    const el = document.createElement('div');
    el.id = 'fatal-error';
    el.innerHTML = `
        <p>Something went wrong loading the map.</p>
        <button type="button">Reload</button>
    `;
    // A listener, not onclick="": the CSP's script-src 'self' blocks inline
    // handlers, so the attribute did nothing in production.
    el.querySelector('button').addEventListener('click', () => location.reload());
    document.body.appendChild(el);
}

const MAP_LOAD_TIMEOUT_MS = 20_000;

async function init() {
    const path = window.location.pathname;
    if (path === '/verify') {
        const { renderVerifyPage } = await import('./ui/verify-page.js');
        return renderVerifyPage();
    }
    if (path === '/reset-password') {
        const { renderResetPasswordPage } = await import('./ui/reset-password-page.js');
        return renderResetPasswordPage();
    }

    // Page-view analytics. Cookieless, and a no-op outside Vercel deployments,
    // so local development is unaffected. Fired before the awaits below because
    // it is fire-and-forget: a visitor who leaves during the GTFS download
    // still counts, which matters when the number being measured is traffic.
    injectAnalytics();

    // Restore a previous session from the stored refresh token and load feature
    // flags. Both are fire-and-forget: a failed restore means anonymous usage,
    // and a failed feature load means hasFeature returns false for everything.
    tryRestoreSession().then(loadFeatures).then(loadCommutes).catch(() => {});

    // Created first so Maplibre's tile requests overlap the GTFS download below
    // rather than queueing behind it.
    const map = createMap(document.getElementById('map'));
    const mapLoaded = Promise.race([
        new Promise(resolve => map.on('load', resolve)),
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Map style timed out')), MAP_LOAD_TIMEOUT_MS)),
    ]);

    // Fetched together: both files are small and independent of the GTFS
    // parse, and serialising them behind it would delay the UI for data that
    // only labels tabs and marks entrances.
    const [{ stations, routeMap, lineRoutes }, stationMeta, entrancesByComplex, platformsByComplex, carPositions, lineOrder] = await Promise.all([
        loadAndParseGTFS(),
        loadStationMeta(),
        loadEntrances(),
        loadPlatforms(),
        loadCarPositions(),
        loadLineOrder(),
    ]);

    // Arrivals name their destination by GTFS id; the popup needs a name.
    setStationNames(new Map(stations.map(s => [s.id, s.name])));

    // Grouped by MTA's complex id, not by station name. Name grouping merged
    // the six separate "86 St" stations — 21.8 km apart — into one, which made
    // the popup show a rider on the Upper West Side trains departing Bay Ridge.
    const complexOf = complexIdIndex(stationMeta);
    const complexes = buildStationComplexes(stations, complexOf);

    // Search lists complexes, not the 496 GTFS stations: four of those are
    // named "Times Sq-42 St", one per platform group. Each entry carries the
    // lines it serves and its borough, because 55 names are still duplicated
    // after collapsing and borough alone resolves only nine of them.
    const searchEntries = buildSearchEntries(complexes, stationMeta);

    // For /station/<complex id> URLs, in both directions.
    const complexById = new Map(complexes
        .filter(c => c.complexId)
        .map(c => [String(c.complexId), c]));
    const complexOfStation = (station) => {
        const id = station ? complexOf.get(station.id) : null;
        return id ? complexById.get(String(id)) : undefined;
    };
    // Fast stationId → sibling IDs lookup derived from complexes
    const stationGroups = new Map();
    for (const c of complexes) {
        for (const id of c.stationIds) stationGroups.set(id, c.stationIds);
    }

    // Attaches a station's complex siblings. Every entry point runs a station
    // through this before it is stored, because a station that reaches the
    // popup knowing only its own id loses the other platforms' metadata: the
    // direction labels for the 7 and the shuttle at Times Sq live on records
    // the 1/2/3 id has never heard of. A click on one platform's dot at street
    // zoom carries only that platform, so it is widened too, and the arrivals,
    // their labels and the panel all cover the same complex.
    // Only an MTA complex is used. Without stations.json the groups fall back
    // to station names, and the six "86 St" stations would become one.
    const withComplex = (station) => ({
        ...station,
        stationIds: (complexOf.get(station.id) && stationGroups.get(station.id))
            || station.stationIds || [station.id],
    });

    // Entrances belong to the complex, so a station opened from search and the
    // same station clicked on the map resolve to the same set. A station with
    // no entrance data simply clears the layer rather than leaving the previous
    // station's dots on screen.
    const stationById = new Map(stations.map(st => [st.id, st]));

    // What the station panel says about a station beyond its arrivals (#154):
    // borough, entrances, and each line's neighbors and hours. Built once per
    // station opened, from the same core/place-card.js the pre-built pages use.
    const complexForStation = (id) => complexById.get(String(complexOf.get(id)));
    const stationPanelModel = (station) => {
        const complex = complexOfStation(station)
            ?? { name: station.name, stationIds: station.stationIds ?? [station.id] };
        return stationModel(complex, {
            meta: stationMeta,
            lineOrder,
            entrances: entranceCount(entrancesByComplex.get(String(complex.complexId))),
            complexOf: complexForStation,
            nameOf: (id) => stationById.get(id)?.name,
        });
    };

    const showEntrances = (station) => {
        const complexId = station ? complexOf.get(station.id) : null;
        setEntrancesFor(map, complexId ? entrancesByComplex.get(complexId) : null);
        setPlatformsFor(map, complexId ? platformsByComplex.get(complexId) : null);
    };

    // ── UI — built immediately; none of it depends on the map's layers ──

    // Assigned once the map loads. Everything that touches trains must
    // null-check it, since the UI below is live before the layers exist.
    let trainState = null;
    // Whether the route layer exists yet. The line helpers are no-ops without
    // it, but the filter state still has to be replayed once it does.
    let layersReady = false;
    // Where routes share track, from buildCorridors once the map loads. The
    // trip path needs it to sit on each route's strand.
    let corridors = null;
    // Chip toggles made before the layers exist are recorded here and applied
    // once they do. Storing state rather than queueing events keeps it idempotent.
    const filterState = new Map();

    // Whether live trains are drawn. Remembered across visits: a reader who
    // turned them off wanted a quieter map, and making them turn it off again
    // every visit would be its own kind of noise. Defaults on — the live network
    // is the thing this map is for.
    let trainsOn = readPref('trains', true) !== false;

    // RT state — shared between the refresh loop and click/search handlers.
    let lastStation = null;
    // Surfaced alerts, for the station rings and the popup's disruption band.
    // Starts empty so a popup opened before the first response simply shows no
    // alerts rather than waiting on one.
    let alerts = [];
    // False until the first alerts response, so the line panel can tell "no
    // alerts" from "not loaded yet" and never claims good service it can't see.
    let alertsLoaded = false;
    let consecutiveFailures = 0;

    if (usingEmbeddedData) showEmbeddedDataWarning(document.getElementById('ui'));

    // Alerts are independent of the map and the 3D scene, so the panel is built
    // with the rest of the UI rather than behind the map-load gate. It fetches
    // nothing until opened, beyond a single summary call to set its status dot.
    const statusButton = document.getElementById('btn-status');
    buildAlertsPanel(
        document.getElementById('ui'), routeMap, stations, statusButton,
        // Tapping an affected station closes the panel and takes the map there.
        // Routed through the hash so the URL and the panel stay in agreement.
        (station) => {
            window.location.hash = '';
            openStation(station);
        },
    );
    statusButton.addEventListener('click', () => {
        // Route through the hash so the panel, the URL and the back button stay
        // in agreement; the panel itself listens for the change.
        window.location.hash = window.location.hash === '#alerts' ? '' : 'alerts';
    });

    const popup = buildPopup(document.getElementById('ui'));

    // ── Station and line URLs (#117) ──
    //
    // An open station is /station/611-times-sq-42-st and a highlighted line is
    // /line/g, so either can be linked, shared and indexed. The query string
    // and the #lines / #alerts hash are carried through every change, so the
    // hash panels keep working on top of either.

    // The page's head follows what's open (#155): a station's or a line's
    // title, description and canonical URL, or HOME's when nothing is. HOME is
    // a constant rather than the title the page loaded with, since a pre-built
    // station page loads with the station's.
    const allRouteIds = Object.keys(routeMap);
    // The line a /line URL is showing, or null.
    let activeLine = null;
    // The trip planner's open itinerary, or null.
    let activeTrip = null;
    // The home panel under the search bar (#155). Built further down, after
    // followPanelLink, which opens its line links; anything that opens a
    // station, a line or the trip planner closes it.
    let searchHome = null;

    // Marks a history entry this page pushed for a station. Closing the popup
    // steps back over a marked entry; on any other (a link the visitor arrived
    // on, or a #alerts / #lines entry the hash panels added) it replaces the
    // URL instead. Kept on the entry rather than in a variable because the
    // browser restores it on Forward, and because hash changes add entries of
    // their own between ours and the current one.
    const PUSHED = { localExpress: 'station' };
    const isPushedEntry = () => history.state?.localExpress === PUSHED.localExpress;

    // A replace keeps the entry's state, so a second station opened over a
    // pushed one is still stepped back over in one press.
    const setPath = (path, mode) => {
        const url = `${path}${window.location.search}${window.location.hash}`;
        if (mode === 'push') history.pushState(PUSHED, '', url);
        else history.replaceState(history.state, '', url);
    };
    // Back to the bare map. Clears the mark, since the entry is no longer a
    // station of ours.
    const replaceWithHome = () => {
        history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
    };

    // On a phone the station and line panels, Status and Lines are all bottom
    // sheets in the same place, so the one opened last is the only one shown.
    // Status and Lines open from the hash; closeHashSheet takes it off the
    // current entry, and the hashchange it sends closes them as Back would.
    // It goes by what is showing as well as by the hash, since Back to a
    // station from a sheet changes the path too, and then no hashchange comes.
    const onPhone = () => Boolean(window.matchMedia?.(PHONE_QUERY)?.matches);
    const SHEET_HASHES = ['#alerts', '#lines'];
    const hashSheetOpen = () => onPhone() && SHEET_HASHES.includes(window.location.hash);
    const sheetShowing = () => ['alerts-panel', 'lines-panel']
        .some(id => document.getElementById(id)?.classList.contains('hidden') === false);
    const closeHashSheet = () => {
        if (!onPhone()) return;
        if (hashSheetOpen()) history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
        else if (!sheetShowing()) return;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    };

    // Sets the route dimming from what is on screen: an open trip dims every
    // route under its own path, a line view dims all but its line, and
    // otherwise nothing is dimmed. Re-run after anything changes the dimming
    // (a popup's route bullet), so the trip and the line view outlast it.
    // Stations follow the lines (#160): a line view lights its own stops and
    // dims the rest; a trip leaves them alone, which #150 will change.
    const applyHighlight = () => {
        if (activeTrip) {
            dimAllLines(map);
            highlightStations(map, null);
        } else if (activeLine) {
            const ids = lineRouteIds(activeLine, allRouteIds);
            highlightLine(map, ids);
            highlightStations(map, ids);
        } else {
            clearLineHighlight(map);
            highlightStations(map, null);
        }
    };

    // Draws the open trip's ridden stretches and walks, or clears them. Waits
    // for the layers, and runs again once they exist.
    const drawTrip = () => {
        if (!layersReady) return;
        showTripPath(map, activeTrip
            ? tripPathFeatures(activeTrip, { lineRoutes, corridors, stationById, routeMap })
            : []);
        applyHighlight();
    };

    const fitLine = () => {
        const coords = lineRouteIds(activeLine, allRouteIds)
            .flatMap(id => (lineRoutes[id] ?? []).flat());
        if (coords.length < 2) return;
        const lats = coords.map(c => c[0]);
        const lngs = coords.map(c => c[1]);
        map.fitBounds(
            [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
            // A short line (the 42 St Shuttle is under a kilometer) would
            // otherwise zoom to street level and lose where it is. The padding
            // keeps the line beside the panel on desktop and above the sheet on
            // a phone (#154, as #146 did for trips).
            { padding: panelFitPadding('line-panel'), maxZoom: 15, duration: 900 },
        );
    };

    const showLine = (routeId) => {
        searchHome?.close();
        // After the same-line check: tapping Status or Lines changes the hash,
        // which runs this again for the line already showing.
        if (activeLine === routeId) return;
        closeHashSheet();
        activeLine = routeId;
        const model = lineModel(routeId, {
            lineOrder, routeMap,
            complexOf: complexForStation,
            nameOf: (id) => stationById.get(id)?.name,
        });
        linePanel.show(model);
        syncTripBack();
        updateLineStatus();
        applyHighlight();
        fitLine();
        setPageHead(linePageMeta(routeId, model, routeMap));
    };

    // A pre-built line panel the app kept, because the data to take it over
    // is missing, has no activeLine but still closes.
    const clearLine = () => {
        if (!activeLine && !lineShown()) return;
        activeLine = null;
        linePanel.hide();
        applyHighlight();
        setPageHead(HOME);
    };

    // ✕, Escape and "‹ Trip" on the line panel: back to the bare map, as the
    // chip it replaced did.
    const closeLine = () => {
        clearLine();
        if (parseLinePath(window.location.pathname, allRouteIds)) replaceWithHome();
    };

    const linePanel = buildLinePanel(document.getElementById('ui'), routeMap, closeLine);
    // The line panel is showing, whether the app opened it (activeLine) or it
    // is a pre-built page's panel kept when the data failed to load.
    const lineShown = () => !linePanel.element.classList.contains('hidden');

    // The line's alerts in effect now, refreshed with every alerts response.
    const updateLineStatus = () => {
        if (!activeLine) return;
        linePanel.setStatus(alertsLoaded ? alertsForTrunk(alerts, lineRouteIds(activeLine, allRouteIds)) : null);
    };

    // Every way into a station goes through here: a map click, search, the
    // alerts panel and a /station URL. lastStation is set before the popup
    // opens so openStationPopup's race guard holds.
    //
    // history: 'push' adds an entry, so Back closes the popup. Picking a second
    // station while one is open replaces that entry instead, so Back still
    // closes the popup in one press. 'none' is for syncing from the URL, which
    // is already right.
    function openStation(station, { history: mode = 'push' } = {}) {
        searchHome?.close();
        closeHashSheet();
        const wasOpen = lastStation !== null && !popup.classList.contains('hidden');
        clearLine();
        lastStation = withComplex(station);
        showEntrances(lastStation);
        flyToStation(map, lastStation);
        const model = stationPanelModel(lastStation);
        setStationPanel(popup, model, routeMap);
        syncTripBack();
        openStationPopup(lastStation);

        const complex = complexOfStation(lastStation);
        setPageHead(stationPageMeta(complex, model, routeMap));
        // Without the station data a station gets no URL: the ids it has may
        // not be MTA's. The address bar leaves the page it was on instead, so
        // it never names a station other than the one showing.
        const path = complex && !stationDataMissing() ? stationPath(complex) : null;
        if (!path) {
            if (mode !== 'none' && isPlacePath(window.location.pathname)) {
                history.pushState(null, '', `/${window.location.search}${window.location.hash}`);
            }
            return;
        }
        if (mode === 'none' || window.location.pathname === path) return;
        setPath(path, mode === 'push' && !wasOpen ? 'push' : 'replace');
    }

    // Closes the popup without touching the URL, for when the URL already
    // moved on (the Back button).
    const closeStation = () => {
        hidePopup(popup);
        setEntrancesFor(map, null);
        setPlatformsFor(map, null);
        lastStation = null;
        setPageHead(HOME);
        applyHighlight();
    };

    // ✕ and Escape step back over a station entry we pushed, so Back and ✕ do
    // the same thing. toTrip is for "‹ Trip" and the Trip button: stepping back
    // there would land on whatever opened the station, and a line it was opened
    // from would reopen over the trip, so the URL goes home instead.
    // A pre-built panel the data couldn't place counts as open too.
    // The station panel is showing, whether the app opened it or it is a
    // pre-built page's panel kept when the data failed to load.
    const stationShown = () => !popup.classList.contains('hidden');

    const dismissPopup = ({ toTrip = false } = {}) => {
        const wasOpen = lastStation !== null || stationShown();
        closeStation();
        if (wasOpen && parseStationPath(window.location.pathname)) {
            if (isPushedEntry() && !toTrip) history.back();
            else replaceWithHome();
        }
    };

    // Station data failed to load: no stations.json, or the GTFS files fell
    // back to the few stations built into the app. Pre-built pages then know
    // more than the app does.
    const stationDataMissing = () => complexById.size === 0 || usingEmbeddedData;
    // Without line-order.json the app would draw a line page's stops and hours
    // as empty, so line pages stay pre-built then too. Station pages don't:
    // the app's live arrivals matter more than the Next stops rows it can't
    // fill.
    const lineDataMissing = () => stationDataMissing() || Object.keys(lineOrder).length === 0;
    const isPlacePath = (path) => Boolean(parseStationPath(path)) || path.startsWith('/line/');
    // Whether this station or line URL belongs to its pre-built page, which
    // the app leaves alone.
    const keepsPrebuilt = (path) => (parseStationPath(path)
        ? stationDataMissing()
        : path.startsWith('/line/') && lineDataMissing());

    const stationOfComplex = (complex) => ({
        id: complex.stationIds[0], name: complex.name,
        lat: complex.lat, lng: complex.lng, stationIds: complex.stationIds,
    });

    // Brings the page into line with the address bar: on first load, and on
    // Back and Forward (fromHistory).
    const syncFromUrl = ({ fromHistory = false } = {}) => {
        const path = window.location.pathname;

        // Without the station data, station and line URLs belong to their
        // pre-built pages, which know more than the app does: the app never
        // takes one over. On first load the pre-built panel simply stays, over a
        // Status or Lines sheet in the hash, as a station the app opens does. When
        // Back or Forward returns to one while the app shows something else,
        // the page is loaded again, since the app can't rebuild a panel it has
        // no data for. Only Back and Forward reload, so a reload can't repeat.
        if (keepsPrebuilt(path)) {
            const pageShown = parseStationPath(path) ? stationShown() : lineShown();
            if (fromHistory && (lastStation || activeLine || !pageShown)) window.location.reload();
            if (!fromHistory && pageShown) closeHashSheet();
            return;
        }

        const complexId = parseStationPath(path);
        if (complexId) {
            const complex = complexById.get(complexId);
            if (!complex) {
                // A station id the data doesn't have. Vercel answers an address
                // with no page with the 404 page (#119), so this is a page the
                // build wrote that the data, newer than the page, no longer
                // has. The panel is closed even when nothing is open yet,
                // since a pre-built page arrives with its panel open.
                closeStation();
                replaceWithHome();
                return;
            }
            if (complexOfStation(lastStation) !== complex) {
                openStation(stationOfComplex(complex), { history: 'none' });
            }
            // A link with an old or trimmed name still opens; the address bar
            // is corrected to the current name.
            const canonical = stationPath(complex);
            if (path !== canonical) setPath(canonical, 'replace');
            return;
        }

        if (lastStation || stationShown()) closeStation();

        const routeId = parseLinePath(path, allRouteIds);
        if (routeId) showLine(routeId);
        else {
            clearLine();
            if (path.startsWith('/line/')) {
                // A line the data doesn't have. As with a station above, a
                // pre-built page for it arrives with the panel open.
                linePanel.hide();
                setPageHead(HOME);
                replaceWithHome();
            }
        }
    };
    window.addEventListener('popstate', () => syncFromUrl({ fromHistory: true }));

    popup.querySelector('.popup-close').addEventListener('click', () => dismissPopup());

    // A station or line opened while the trip planner is open covers it (#154):
    // one left panel at a time on desktop, one sheet on a phone. "‹ Trip" in the
    // panel's header steps back to the trip, which is still there underneath.
    const tripOpen = () => {
        const panel = document.getElementById('trip-panel');
        return Boolean(panel && !panel.classList.contains('hidden'));
    };
    const placeOpen = () => !popup.classList.contains('hidden') || !linePanel.element.classList.contains('hidden');
    const backButtons = [popup, linePanel.element].map(panel => panel.querySelector('.place-back'));
    const syncTripBack = () => backButtons.forEach(b => b.classList.toggle('hidden', !tripOpen()));
    backButtons[0].addEventListener('click', () => dismissPopup({ toTrip: true }));
    backButtons[1].addEventListener('click', closeLine);

    // Status or Lines opened over a station or line on a phone closes it, by
    // the rule at closeHashSheet. The URL goes home rather than back, so Back
    // from the sheet returns to the station or line.
    window.addEventListener('hashchange', () => {
        if (!hashSheetOpen()) return;
        if (lastStation || stationShown()) {
            closeStation();
            if (parseStationPath(window.location.pathname)) replaceWithHome();
        }
        if (activeLine || lineShown()) closeLine();
    });

    // The panels' links are real URLs, so they open in a new tab and work for
    // crawlers on the pre-built pages. A plain click is handled here instead,
    // without reloading the map. A station opened from a station replaces it;
    // anything else gets a history entry of its own, so Back (or ✕ on a
    // station reached from a line) returns to where the link was.
    // A link to a page the app leaves pre-built (keepsPrebuilt) loads like any
    // other link, so Back is an ordinary page back.
    const followPanelLink = (e) => {
        const link = e.target.closest('a[href^="/"]');
        if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const href = link.getAttribute('href');
        if (keepsPrebuilt(href)) return;
        const complex = complexById.get(parseStationPath(href) ?? '');
        if (complex) {
            e.preventDefault();
            openStation(stationOfComplex(complex));
        } else if (parseLinePath(href, allRouteIds)) {
            e.preventDefault();
            history.pushState(null, '', `${href}${window.location.search}${window.location.hash}`);
            syncFromUrl();
        }
    };
    popup.addEventListener('click', followPanelLink);
    linePanel.element.addEventListener('click', followPanelLink);

    // Escape closes the popup, as it already does for the lines panel, the
    // alerts panel and the search results. The popup was the only dismissible
    // surface that ignored it.
    //
    // Anything else that Escape closes takes the key first: one press closes
    // one thing. Every other Escape handler calls preventDefault when it closes
    // something, and this one listens on window, which the key reaches after
    // every listener on the document. That replaced a list here of the panels
    // allowed to go first, which the trip panel and the modals were missing
    // (#145).
    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || popup.classList.contains('hidden')) return;
        dismissPopup();
    });

    // The line panel, by the same rule. It is never open at the same time as
    // the station panel: opening either one closes the other.
    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || linePanel.element.classList.contains('hidden')) return;
        closeLine();
    });

    // The lines a station panel's selected trunk highlights (those with trains
    // arriving there), with their stops lit and every other station dimmed
    // (#160).
    const highlight = (routeIds) => {
        const ids = [routeIds ?? []].flat().filter(Boolean);
        highlightLine(map, ids);
        highlightStations(map, ids.length ? ids : null);
    };

    buildLinesPanel(
        document.getElementById('ui'), routeMap, document.getElementById('btn-lines'),
        (routeId, active) => {
            filterState.set(routeId, active);
            if (!layersReady) return;
            setLineVisibility(map, routeId, active);
            // Trains follow their route: a filtered-out line whose trains kept
            // running would be the same half-applied filter the two-representation
            // split used to produce.
            if (trainState) setTrainVisibility(trainState, routeId, active);
        },
        {
            trainsOn,
            onTrainsToggle: (on) => {
                trainsOn = on;
                writePref('trains', on);
                if (trainState) setTrainsEnabled(trainState, on);
            },
        },
    );

    const authModal = buildAuthModal(document.getElementById('auth-modal'));
    const settingsModal = buildSettingsModal(document.getElementById('settings-modal'));
    buildAuthButton(document.getElementById('app-footer'), authModal.open, settingsModal);

    // Measured each time, not fixed: the trip and line panels are side panels
    // on desktop and bottom sheets on a phone, and a sheet's height depends on
    // what it holds. Both callers run just after their panel opens, so it is
    // measured at its full height.
    function panelFitPadding(panelId) {
        const view = map.getContainer().getBoundingClientRect();
        const relative = (id) => {
            const r = document.getElementById(id)?.getBoundingClientRect();
            if (!r || r.width === 0 || r.height === 0) return null;
            return { left: r.left - view.left, top: r.top - view.top, right: r.right - view.left, bottom: r.bottom - view.top };
        };
        const topInset = Math.max(0, ...['search-bar', 'view-controls'].map(id => relative(id)?.bottom ?? 0));
        return fitPadding({ width: view.width, height: view.height }, relative(panelId), topInset);
    }
    const tripFitPadding = () => panelFitPadding('trip-panel');

    buildTripPlanner(
        document.getElementById('ui'), searchEntries, stations, routeMap,
        document.getElementById('btn-trip'),
        { carPositions, complexOf, stationById },
        {
            onPlan: (journey) => {
                activeTrip = journey;
                drawTrip();

                const coords = journey.legs
                    .flatMap(leg => leg.stops ?? [leg.fromStop, leg.toStop])
                    .map(id => stationById.get(String(id).replace(/[NS]$/, '')))
                    .filter(Boolean)
                    .map(st => [st.lng, st.lat]);
                if (coords.length < 2) return;

                const lngs = coords.map(c => c[0]);
                const lats = coords.map(c => c[1]);
                map.fitBounds(
                    [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
                    { padding: tripFitPadding(), duration: 900 },
                );
            },
            onClear: () => {
                activeTrip = null;
                drawTrip();
                syncTripBack();
            },
            // A station or line panel, or the home panel, on top takes Escape
            // first.
            isCovered: () => placeOpen() || Boolean(searchHome?.isOpen()),
        },
        authModal,
    );

    // Opening the trip planner closes a station or line panel that would cover
    // it; the planner is what was just asked for. Runs after the planner's own
    // toggle.
    document.getElementById('btn-trip').addEventListener('click', () => {
        searchHome?.close();
        if (tripOpen() && stationShown()) dismissPopup({ toTrip: true });
        if (tripOpen() && (activeLine || lineShown())) closeLine();
        syncTripBack();
    });

    // Fetches arrivals for a station on demand (Phase 5 lazy per-station fetch).
    // A station may be a raw GTFS station (from search) or an enriched click
    // object with stationIds already resolved; a station complex spans several
    // GTFS IDs, so we fetch each in parallel and merge, deduped by tripId. Failed
    // fetches are skipped. Returns a sorted array, or null when there are none.
    // Whether any of these lines runs against MTA's direction labels at this
    // platform, so the arrival tabs agree with Next stops (the M at Marcy Av).
    const isReversed = (routeIds, stopId) => reversedAt(lineOrder, routeIds, stopId);

    async function getArrivals(station) {
        const ids = station.stationIds ?? stationGroups.get(station.id) ?? [station.id];
        // allSettled, not all: a rejected request has to stay distinguishable
        // from a station with no service. mergeArrivalResults keeps the outcome.
        const settled = await Promise.allSettled(ids.map(id => fetchArrivals(id)));
        return mergeArrivalResults(settled);
    }

    // Opens a station popup: shows it immediately in a loading state, then fills
    // in arrivals when the fetch resolves — unless a different station was
    // selected (or the popup closed) in the meantime.
    async function openStationPopup(station) {
        showPopupLoading(popup, station, routeMap, alerts);
        const result = await getArrivals(station);
        if (lastStation !== station || popup.classList.contains('hidden')) return;
        // Retry re-runs this same function, so it re-enters the loading state
        // and re-applies the race guard above. Manual rather than automatic:
        // refreshRT already retries every 30s, and looping against an API that
        // is genuinely down helps nobody.
        showPopup(popup, station, routeMap, result, highlight,
            () => openStationPopup(station), alerts, stationMeta, isReversed);
    }

    // Open when the home page loads on a wide screen, where it sits over New
    // Jersey. On a phone it would cover the controls and half the map, so it
    // waits for the search box. Any other address the app was served on (an
    // old station link, say) starts with it closed.
    searchHome = buildSearchHome(document.getElementById('ui'), {
        routeMap,
        lineIds: Object.keys(lineOrder ?? {}),
        anchor: document.getElementById('search-bar'),
        openOnLoad: window.location.pathname === '/' && !window.matchMedia?.(PHONE_QUERY)?.matches,
        onLinkClick: followPanelLink,
    });

    buildSearch(
        searchEntries, document.getElementById('search-bar'),
        (station) => openStation(station),
        { routeMap, labelFor: searchEntryLabel, emptyState: searchHome },
    );

    // A /station or /line link opens straight away, before the map's tiles
    // arrive. The entrance dots and the line highlight catch up once the
    // layers exist, below.
    syncFromUrl();

    // ── Map layers — the only work that genuinely needs the map's style loaded ──

    await mapLoaded;

    // Where routes share a right-of-way, so each gets its own strand instead of
    // stacking on one polyline. The layer offsets in pixels via line-offset, so
    // the ribbon holds its width on screen at every zoom rather than spreading
    // as you approach.
    corridors = buildCorridors(lineRoutes);

    // Station level-of-detail, straight from the dataset. It used to be counted
    // off the route curves, which meant sampling every route to rediscover what
    // daytime_routes already says.
    const routeCounts = routeCountByStation(stationMeta);

    // Sum constituent station route counts for each complex to determine LOD
    const complexRouteCounts = new Map();
    for (const c of complexes) {
        const total = c.stationIds.reduce((sum, id) => sum + (routeCounts.get(id) ?? 1), 0);
        complexRouteCounts.set(c.stationIds[0], total);
    }

    addStationLayer(map, complexes, stations, complexRouteCounts, routeCounts, linesByStation(lineOrder));

    // Added after the station layers so it can be inserted beneath them: the
    // dots are the anchor and the lines run behind them.
    addRouteLines(map, lineRoutes, routeMap, corridors);
    addTripPathLayer(map);

    // Empty until a station is selected; added here so the layer exists before
    // any click can reach it.
    addEntranceLayer(map);
    addPlatformLayer(map);
    addTrainLayer(map, routeMap);
    applyBasemapRestraint(map);
    layersReady = true;

    // Where each station falls along each of a route's lines. Built once: a
    // vehicle's position is resolved by stop id against this rather than by
    // searching geometry every time a snapshot lands.
    const routeIndex = buildRouteIndex(lineRoutes, stations);
    trainState = createTrainState(map);
    // Apply a remembered choice before the first snapshot lands, so a reader who
    // turned trains off never sees them flash on during startup.
    setTrainsEnabled(trainState, trainsOn);
    startTrainLoop(trainState);

    // Replay any chip toggles made while the layers were still being built.
    for (const [routeId, active] of filterState) {
        setLineVisibility(map, routeId, active);
        setTrainVisibility(trainState, routeId, active);
    }

    // A station, line or trip opened before the layers existed.
    if (lastStation) showEntrances(lastStation);
    drawTrip();

    // Fetches fresh vehicle data from the API, syncs the trains, updates the
    // staleness indicator (driven by the server's last-refresh time), and quietly
    // re-fetches arrivals for the popup if it's currently open.
    async function refreshRT() {
        const staleEl = document.getElementById('staleness');
        const banner = document.getElementById('connection-banner');
        try {
            const { vehicles, updatedAt } = await fetchVehicles();
            syncTrains(trainState, vehicles, routeIndex);

            const serverTime = updatedAt ? Date.parse(updatedAt) : NaN;
            const isStale = Number.isNaN(serverTime) || Date.now() - serverTime > RT_STALE_MS;
            staleEl.classList.remove('hidden', 'stale');
            if (isStale) staleEl.classList.add('stale');
            document.getElementById('staleness-label').textContent = isStale ? 'Stale' : 'Live';

            if (consecutiveFailures >= 2) banner.classList.add('hidden');
            consecutiveFailures = 0;

            if (lastStation && !popup.classList.contains('hidden')) {
                const station = lastStation;
                const result = await getArrivals(station);
                if (lastStation === station && !popup.classList.contains('hidden')) {
                    showPopup(popup, station, routeMap, result, highlight,
                        () => openStationPopup(station), alerts, stationMeta, isReversed);
                }
            }
        } catch {
            consecutiveFailures++;
            staleEl.classList.remove('hidden');
            staleEl.classList.add('stale');
            document.getElementById('staleness-label').textContent = 'Offline';
            if (consecutiveFailures >= 2) banner.classList.remove('hidden');
        }
    }

    // Alerts drive the station rings and the popup's disruption band. Fetched
    // here rather than inside the alerts panel, which deliberately loads nothing
    // until opened — the rings have to be right before anyone opens anything.
    //
    // Kept off the startup path on purpose: this runs after the map has loaded,
    // so the 4 KB it costs cannot delay time-to-interactive. A failure is
    // silent by design; stale or missing rings are worth far less than the
    // arrivals the same screen is showing, and there is nothing a rider would
    // do about an alerts outage.
    async function refreshAlerts() {
        try {
            const { alerts: fresh, updatedAt } = await fetchAlerts();
            // The API answers with no alerts and no updatedAt until its first
            // fetch from MTA after a deploy. That is "not loaded yet", not good
            // service, so it changes nothing: before the first real answer the
            // line status stays empty, and after one its alerts are kept.
            if (!updatedAt) return;
            alerts = fresh ?? [];
            alertsLoaded = true;
            setStationAlerts(map, alertedStationIds(alerts));
            updateLineStatus();
        } catch {
            // Keep the last known alerts rather than clearing the rings: a
            // dropped request is not evidence that service was restored.
        }
    }

    refreshRT();
    refreshAlerts();
    setInterval(refreshRT, RT_REFRESH_MS);
    setInterval(refreshAlerts, RT_REFRESH_MS);

    // Every station circle layer: complexes (low zoom), individuals (high zoom),
    // and a selected line's stops, which shows stops the complex layers leave
    // out at city zoom and only while a line is selected (#160). All of them
    // store stationIds as a pipe-separated string, so this handler is uniform.
    const STATION_LAYERS = [
        'station-complexes-major', 'station-complexes-minor',
        'station-circles-major',   'station-circles-minor',
        'station-line-stops',
    ];

    // The station a tap or click at `point` means: the nearest dot within half
    // a target size, a lit line's stops first (#164). The dots are drawn small
    // at city zoom, so the area that answers is larger than the dot.
    const coarsePointer = window.matchMedia?.('(pointer: coarse)');
    function stationAt(point, size) {
        const r = size / 2;
        const hits = map.queryRenderedFeatures(
            [[point.x - r, point.y - r], [point.x + r, point.y + r]],
            { layers: STATION_LAYERS },
        );
        return nearestWithin(hits, point, (c) => map.project(c), r, onLitLine);
    }

    map.on('click', (e) => {
        const size = targetSize(e.originalEvent?.pointerType, coarsePointer?.matches ?? false);
        const feat = stationAt(e.point, size);
        if (!feat) return;
        const ids = feat.properties.stationIds.split('|');
        if (!stations.find(s => s.id === ids[0])) return;
        openStation({
            id: ids[0],
            name: feat.properties.name,
            lat: feat.geometry.coordinates[1],
            lng: feat.geometry.coordinates[0],
            stationIds: ids,
        });
    });

    // The hand cursor shows wherever a click would open a station, so it uses
    // the same test as the click rather than the drawn dot's edge.
    let pointing = false;
    const setPointing = (on) => {
        if (on === pointing) return;
        pointing = on;
        map.getCanvas().style.cursor = on ? 'pointer' : '';
    };
    map.on('mousemove', (e) => setPointing(Boolean(stationAt(e.point, POINTER_TARGET_PX))));
    map.on('mouseout', () => setPointing(false));
}

// ── Privacy modal ──────────────────────────────────────────────────────────
const privacyModal = document.getElementById('privacy-modal');
document.getElementById('btn-privacy').addEventListener('click', () => {
    privacyModal.classList.remove('hidden');
});
document.getElementById('privacy-backdrop').addEventListener('click', () => {
    privacyModal.classList.add('hidden');
});
document.getElementById('privacy-close').addEventListener('click', () => {
    privacyModal.classList.add('hidden');
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !privacyModal.classList.contains('hidden')) {
        e.preventDefault();
        privacyModal.classList.add('hidden');
    }
});

init().catch((err) => {
    console.error('[init] fatal:', err);
    showFatalError();
});
