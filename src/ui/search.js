// src/ui/search.js
// Station name search box with live-filter dropdown.

import { routeBullet } from './route-bullet.js';

// Filters the full stations list on every keystroke and calls onSelect
// when the user picks a result, so main.js can fly the camera and open the popup.

// How many matches the dropdown shows. Enough to find what you meant, few
// enough to scan without scrolling.
export const MAX_RESULTS = 8;

// Bullets shown before the row overflows to "+N". Times Sq serves twelve lines
// and a dropdown is roughly 330px wide; past this the name stops being the
// thing your eye lands on.
export const MAX_BULLETS = 8;

/**
 * The stations whose name contains the query, case-insensitively.
 *
 * Separated from the DOM so the matching itself can be tested: everything else
 * in this file is event wiring.
 */
export function filterStations(stations, query, limit = MAX_RESULTS) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) return [];
    return (stations ?? [])
        .filter(s => s?.name?.toLowerCase().includes(q))
        .slice(0, limit);
}

// Every instance gets its own id namespace. Two search boxes on one page — the
// map's and the trip planner's origin and destination fields — would otherwise
// both claim id="search-results", and aria-controls would point at whichever
// the browser resolved first. A duplicate id does not throw; it just quietly
// aims a screen reader at the wrong list.
let instanceCount = 0;

/**
 * The DOM ids one search instance owns.
 *
 * Exported so the uniqueness can be asserted without a DOM.
 */
export function idsFor(prefix) {
    return {
        listbox: `${prefix}-results`,
        option: (i) => `${prefix}-result-${i}`,
    };
}

/**
 * What Escape does in a search box (#152): the text the box shows afterwards,
 * whether the key was used (so a listener further out leaves it alone), and
 * whether focus leaves the box.
 *
 * The map's search clears its query. A trip field undoes the edit in progress:
 * it goes back to the station it picked and keeps focus. With nothing to undo,
 * the key stays unused and reaches the trip panel, which closes.
 *
 * Exported so the rules can be tested without a DOM.
 *
 * @param {{value: string, listOpen: boolean, homeOpen?: boolean, picked?: string|null}} state
 *   picked: the trip field's picked station name ('' when none); null for the map's search
 * @returns {{text: string, used: boolean, leave: boolean}}
 */
export function escapeOutcome({ value, listOpen, homeOpen = false, picked = null }) {
    if (picked === null) {
        return { text: '', used: Boolean(value) || listOpen || homeOpen, leave: true };
    }
    return { text: picked, used: listOpen || value !== picked, leave: false };
}

/**
 * One result row: the name, then the lines it serves and its borough.
 *
 * Two lines rather than one because twelve bullets will not sit beside a
 * station name in a dropdown this narrow, and because the name has to stay the
 * thing you scan for.
 *
 * Everything below the name is aria-hidden: the row already carries an
 * aria-label composed for speech, and letting a screen reader also read a row
 * of single-letter spans would say the lines twice, badly.
 */
function renderRow(entry, routeMap) {
    const row = document.createElement('span');
    row.className = 'search-row';

    const name = document.createElement('span');
    name.className = 'search-row-name';
    name.textContent = entry.name;
    row.appendChild(name);

    const routes = entry.routes ?? [];
    if (!routes.length && !entry.borough) return row;

    const detail = document.createElement('span');
    detail.className = 'search-row-detail';
    detail.setAttribute('aria-hidden', 'true');

    if (routes.length && routeMap) {
        const bullets = document.createElement('span');
        bullets.className = 'search-row-bullets';
        for (const routeId of routes.slice(0, MAX_BULLETS)) {
            bullets.appendChild(routeBullet(routeId, routeMap));
        }
        if (routes.length > MAX_BULLETS) {
            const more = document.createElement('span');
            more.className = 'search-row-more';
            more.textContent = `+${routes.length - MAX_BULLETS}`;
            bullets.appendChild(more);
        }
        detail.appendChild(bullets);
    }

    if (entry.borough) {
        const borough = document.createElement('span');
        borough.className = 'search-row-borough';
        borough.textContent = entry.borough;
        detail.appendChild(borough);
    }

    row.appendChild(detail);
    return row;
}

/**
 * Creates the search input and results dropdown, appends them to container,
 * and wires up all input/keyboard/blur events internally.
 *
 * onSelect(station) is called with the full station object on result click or
 * Enter.
 *
 * The dropdown is an ARIA combobox driven by aria-activedescendant: arrow keys
 * move a highlight through the options while DOM focus stays in the input. The
 * alternative — moving real focus onto each <li> — would fire the input's blur
 * handler and collapse the list on the first ArrowDown.
 *
 * @param {object[]} stations
 * @param {HTMLElement} container
 * @param {(station: object) => void} onSelect
 * @param {{idPrefix?: string, placeholder?: string, ariaLabel?: string,
 *          clearOnSelect?: boolean,
 *          emptyState?: {open: () => void, close: () => void, isOpen: () => boolean},
 *          pickedName?: () => string}} [options]
 * @returns {{input: HTMLInputElement, wrapper: HTMLElement,
 *            setValue: (text: string) => void, clear: () => void}}
 */
export function buildSearch(stations, container, onSelect, options = {}) {
    const {
        idPrefix = `search-${++instanceCount}`,
        placeholder = 'Search stations...',
        ariaLabel = 'Station results',
        // Supplies bullet colors. Omit it and rows render as plain names, which
        // is what every caller did before search listed complexes.
        routeMap = null,
        // Builds the option's accessible name. Without it a row containing
        // bullets announces as "Times Sq-42 St123 7ACE...Manhattan".
        labelFor = (entry) => entry?.name ?? '',
        // The map's search empties itself after a pick, because the query was a
        // means to an end. A trip planner field is the opposite: the chosen
        // station is the value, and clearing it would erase what you just set.
        clearOnSelect = true,
        // What the box shows while it is empty: the home panel (#155) for the
        // map's search, which opens when you click the box and gives way to the
        // results as you type. The trip planner's fields pass nothing.
        emptyState = null,
        // A trip field's value is the station it picked, so its text must not
        // drift from it (#152): the picked station's name, '' when none. The
        // map's search passes nothing, because its text is a query.
        pickedName = null,
    } = options;
    const ids = idsFor(idPrefix);

    const wrapper = document.createElement('div');
    wrapper.className = 'search-wrapper';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'search-input';
    input.placeholder = placeholder;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', ids.listbox);

    const results = document.createElement('ul');
    results.className = 'search-results hidden';
    results.id = ids.listbox;
    results.setAttribute('role', 'listbox');
    results.setAttribute('aria-label', ariaLabel);

    wrapper.appendChild(input);
    wrapper.appendChild(results);
    container.appendChild(wrapper);

    // The stations currently listed, and which one the arrow keys have landed
    // on. -1 means the list is showing but nothing is highlighted yet, so Enter
    // does nothing — pressing it should not select an arbitrary first match the
    // user never saw highlighted.
    let matches = [];
    let activeIndex = -1;

    function closeResults() {
        results.classList.add('hidden');
        input.setAttribute('aria-expanded', 'false');
        activeIndex = -1;
        // Clears the highlight class off the options as well as the ARIA
        // pointer. Without this the last highlighted row keeps its class while
        // the list is hidden, and would flash back into view if the same list
        // were ever shown again without being re-rendered.
        syncActive();
    }

    // Mirrors activeIndex into the DOM: the visible highlight, the ARIA pointer
    // screen readers announce, and scroll position if the list ever outgrows
    // its box.
    function syncActive() {
        const items = results.children;
        for (let i = 0; i < items.length; i++) {
            const on = i === activeIndex;
            items[i].classList.toggle('search-result--active', on);
            items[i].setAttribute('aria-selected', String(on));
        }
        if (activeIndex < 0) {
            input.removeAttribute('aria-activedescendant');
            return;
        }
        const active = items[activeIndex];
        input.setAttribute('aria-activedescendant', active.id);
        active.scrollIntoView({ block: 'nearest' });
    }

    function select(station) {
        input.value = clearOnSelect ? '' : station.name;
        closeResults();
        onSelect(station);
    }

    function renderResults(query) {
        results.innerHTML = '';
        activeIndex = -1;

        if (!query) {
            matches = [];
            closeResults();
            return;
        }

        matches = filterStations(stations, query);

        if (matches.length === 0) {
            closeResults();
            return;
        }

        matches.forEach((station, i) => {
            const li = document.createElement('li');
            li.className = 'search-result';
            li.id = ids.option(i);
            li.setAttribute('role', 'option');
            li.setAttribute('aria-selected', 'false');
            li.setAttribute('aria-label', labelFor(station));
            li.appendChild(renderRow(station, routeMap));
            // mousedown rather than click, and preventDefault, so the selection
            // lands before the input's blur handler can hide the list.
            li.addEventListener('mousedown', (e) => {
                e.preventDefault();
                select(station);
            });
            results.appendChild(li);
        });

        results.classList.remove('hidden');
        input.setAttribute('aria-expanded', 'true');
        syncActive();
    }

    input.addEventListener('input', () => {
        const query = input.value.trim();
        renderResults(query);
        if (emptyState) query ? emptyState.close() : emptyState.open();
    });

    // Focus for Tab and the first click; click for a box that already has
    // focus, after ✕ closed the panel.
    const showEmptyState = () => { if (emptyState && !input.value.trim()) emptyState.open(); };
    input.addEventListener('focus', showEmptyState);
    input.addEventListener('click', showEmptyState);

    // Only the results. The home panel closes itself when focus or a click
    // goes somewhere other than the box and the panel, so Tab can reach its
    // links. A trip field also drops text that was never picked, so it can't
    // show one station while the planner uses another.
    input.addEventListener('blur', () => {
        closeResults();
        if (pickedName) input.value = pickedName();
    });

    input.addEventListener('keydown', (e) => {
        const open = !results.classList.contains('hidden');

        switch (e.key) {
            case 'ArrowDown':
                if (!open) return;
                e.preventDefault();
                // Wraps at both ends, so holding either arrow cycles the list
                // rather than stalling silently against a stop.
                activeIndex = activeIndex >= matches.length - 1 ? 0 : activeIndex + 1;
                syncActive();
                break;

            case 'ArrowUp':
                if (!open) return;
                e.preventDefault();
                activeIndex = activeIndex <= 0 ? matches.length - 1 : activeIndex - 1;
                syncActive();
                break;

            case 'Enter':
                if (!open || activeIndex < 0) return;
                e.preventDefault();
                select(matches[activeIndex]);
                break;

            case 'Escape': {
                // Marks the key used only when it changed something, so Escape
                // in an empty map search still reaches the station popup, and
                // Escape in an unedited trip field still closes the trip panel.
                const out = escapeOutcome({
                    value: input.value,
                    listOpen: open,
                    homeOpen: emptyState?.isOpen() ?? false,
                    picked: pickedName ? pickedName() : null,
                });
                if (out.used) e.preventDefault();
                input.value = out.text;
                closeResults();
                emptyState?.close();
                if (out.leave) input.blur();
                break;
            }
        }
    });

    return {
        input,
        wrapper,
        setValue(text) {
            input.value = text ?? '';
            closeResults();
        },
        clear() {
            input.value = '';
            closeResults();
        },
    };
}
