import { describe, it, expect } from 'vitest';
import { filterStations, idsFor, escapeOutcome, MAX_RESULTS } from '../../src/ui/search.js';

const stations = [
    { id: '127', name: 'Times Sq-42 St' },
    { id: '725', name: 'Times Sq-42 St' },
    { id: '631', name: 'Grand Central-42 St' },
    { id: 'L08', name: 'Bedford Av' },
    { id: '635', name: '14 St-Union Sq' },
    { id: 'A02', name: 'Inwood-207 St' },
];

describe('filterStations', () => {
    it('matches anywhere in the name, not just the start', () => {
        // A rider types what they remember, which is often the cross street.
        const got = filterStations(stations, '42 St').map(s => s.name);
        expect(got).toContain('Times Sq-42 St');
        expect(got).toContain('Grand Central-42 St');
    });

    it('ignores case', () => {
        expect(filterStations(stations, 'bedford')).toHaveLength(1);
        expect(filterStations(stations, 'BEDFORD')).toHaveLength(1);
    });

    it('returns nothing for an empty or whitespace query', () => {
        // Not everything — an empty box should show no dropdown at all.
        expect(filterStations(stations, '')).toEqual([]);
        expect(filterStations(stations, '   ')).toEqual([]);
        expect(filterStations(stations, null)).toEqual([]);
        expect(filterStations(stations, undefined)).toEqual([]);
    });

    it('caps the list so it stays scannable', () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ id: String(i), name: `${i} St` }));
        expect(filterStations(many, 'St')).toHaveLength(MAX_RESULTS);
        expect(filterStations(many, 'St', 3)).toHaveLength(3);
    });

    it('keeps both platforms of a complex, which share a name', () => {
        // Times Sq is several GTFS stations; the caller decides what to do with
        // that, and hiding one here would hide a valid destination.
        expect(filterStations(stations, 'Times Sq')).toHaveLength(2);
    });

    it('survives missing input', () => {
        expect(filterStations(null, 'a')).toEqual([]);
        expect(filterStations([null, undefined, { id: 'x' }], 'a')).toEqual([]);
    });
});

describe('idsFor', () => {
    it('namespaces every id a search instance owns', () => {
        const ids = idsFor('trip-from');
        expect(ids.listbox).toBe('trip-from-results');
        expect(ids.option(0)).toBe('trip-from-result-0');
        expect(ids.option(7)).toBe('trip-from-result-7');
    });

    it('never collides between instances', () => {
        // Two search boxes on one page would otherwise both claim
        // id="search-results", and aria-controls would resolve to whichever the
        // browser found first — a screen reader quietly pointed at the wrong
        // list, with nothing thrown.
        const a = idsFor('trip-from');
        const b = idsFor('trip-to');
        expect(a.listbox).not.toBe(b.listbox);
        for (let i = 0; i < MAX_RESULTS; i++) {
            expect(a.option(i)).not.toBe(b.option(i));
        }
    });
});

describe('escapeOutcome', () => {
    describe('the map search: Escape clears the query', () => {
        it('clears typed text, uses the key and leaves the box', () => {
            expect(escapeOutcome({ value: 'grand', listOpen: true }))
                .toEqual({ text: '', used: true, leave: true });
        });

        it('uses the key to close the home panel in an empty box', () => {
            expect(escapeOutcome({ value: '', listOpen: false, homeOpen: true }).used).toBe(true);
        });

        it('leaves the key unused when there is nothing to clear', () => {
            // So Escape in an empty box still reaches the station popup.
            expect(escapeOutcome({ value: '', listOpen: false, homeOpen: false }))
                .toEqual({ text: '', used: false, leave: true });
        });
    });

    describe('a trip field: Escape undoes the edit in progress (#152)', () => {
        it('puts back the picked station when the text was deleted', () => {
            // The #152 repro: the field looked empty while the planner kept
            // planning from Bedford Av.
            expect(escapeOutcome({ value: '', listOpen: false, picked: 'Bedford Av' }))
                .toEqual({ text: 'Bedford Av', used: true, leave: false });
        });

        it('puts back the picked station over text that was never picked', () => {
            expect(escapeOutcome({ value: 'Grand Cen', listOpen: true, picked: 'Bedford Av' }))
                .toEqual({ text: 'Bedford Av', used: true, leave: false });
        });

        it('closes an open list even when the text already matches', () => {
            expect(escapeOutcome({ value: 'Bedford Av', listOpen: true, picked: 'Bedford Av' }).used)
                .toBe(true);
        });

        it('empties typed text when nothing was picked yet', () => {
            expect(escapeOutcome({ value: 'gra', listOpen: true, picked: '' }))
                .toEqual({ text: '', used: true, leave: false });
        });

        it('leaves the key unused with nothing to undo, so the panel closes', () => {
            expect(escapeOutcome({ value: 'Bedford Av', listOpen: false, picked: 'Bedford Av' }).used)
                .toBe(false);
            expect(escapeOutcome({ value: '', listOpen: false, picked: '' }).used).toBe(false);
        });

        it('keeps focus in the field either way', () => {
            for (const value of ['', 'Grand Cen', 'Bedford Av']) {
                expect(escapeOutcome({ value, listOpen: false, picked: 'Bedford Av' }).leave).toBe(false);
            }
        });
    });
});
