import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { GTFS_FILES } from '../../src/core/gtfs-loader.js';

// What vercel.json tells Vercel to do with an address (#119). Each of these
// is invisible until production: a catch-all brought back answers every typo
// with the map and a 200, and a lost account rewrite breaks the links in
// every verification and password-reset email.
const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const robots = readFileSync(new URL('../../public/robots.txt', import.meta.url), 'utf8');

/**
 * A header rule's source as a RegExp. Vercel reads a source as path-to-regexp:
 * a parenthesized group is a regex and everything else is literal, so the dot
 * in "/(.*).json" matches only a dot.
 */
function sourceRegExp(source) {
    const parts = source.split(/(\([^)]*\))/);
    const body = parts.map((part, i) => (i % 2 ? part : part.replace(/[.*+?^${}|[\]\\]/g, '\\$&'))).join('');
    return new RegExp(`^${body}$`);
}

const noindexRules = config.headers.filter(h =>
    h.headers.some(x => x.key === 'X-Robots-Tag' && x.value.includes('noindex')));
const isNoindex = (path) => noindexRules.some(rule => sourceRegExp(rule.source).test(path));

// The Disallow rule in robots.txt that blocks a path, if any. There is one
// user-agent group and no wildcards, so a prefix match is the whole rule.
const disallows = [...robots.matchAll(/^Disallow:[ \t]*(\S*)/gim)].map(m => m[1]).filter(Boolean);
const disallowedBy = (path) => disallows.find(prefix => path.startsWith(prefix));

// Every data file the app fetches to draw the map: the GTFS tables, and each
// JSON file named in a fetch() in src/. Read from the code, so a new data file
// is checked without anyone editing a list here.
const SRC = new URL('../../src/', import.meta.url);
const jsonFetched = [...new Set(
    readdirSync(SRC, { recursive: true })
        .filter(file => file.endsWith('.js'))
        .flatMap(file => [...readFileSync(new URL(file, SRC), 'utf8')
            .matchAll(/fetch\(\s*['"`](\/[\w-]+\.json)['"`]/g)].map(m => m[1])),
)];
const dataFiles = [...GTFS_FILES.map(f => `/gtfs/${f}`), ...jsonFetched];

describe('vercel.json', () => {
    it('sends no address to the app that has no page, so it gets the 404 page', () => {
        for (const { source } of config.rewrites ?? []) {
            expect(source, source).not.toMatch(/[(*:]/);
        }
    });

    it('serves the app for the two account pages the emails link to', () => {
        expect(config.rewrites).toEqual([
            { source: '/verify', destination: '/index.html' },
            { source: '/reset-password', destination: '/index.html' },
        ]);
    });

    it('keeps the account pages out of search results', () => {
        const rule = config.headers.find(h => h.source === '/(verify|reset-password)');
        expect(rule).toEqual({ source: '/(verify|reset-password)', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] });
    });

    it('gives each page one address, without a trailing slash', () => {
        expect(config.trailingSlash).toBe(false);
    });

    it('still sends /status to the status page', () => {
        expect(config.redirects).toContainEqual(expect.objectContaining({
            source: '/status{/}?', destination: 'https://stats.uptimerobot.com/rC0xhfYVZZ',
        }));
    });

    it('still sends the security headers with every response, the 404 page included', () => {
        const all = config.headers.find(h => h.source === '/(.*)');
        expect(all.headers.map(h => h.key)).toEqual(['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy']);
    });
});

// Googlebot obeys robots.txt for the files a page loads, not only for pages.
// With /gtfs/ disallowed it rendered every page as the fallback map with a
// "Showing a limited map" warning (#174). So crawlers may load every data
// file, and a noindex header keeps those files out of search results.
describe('robots.txt and the data files the app loads (#174)', () => {
    it('finds the data files in the code', () => {
        expect(dataFiles).toEqual(expect.arrayContaining(['/gtfs/shapes.txt', '/stations.json', '/line-order.json']));
    });

    it('lets crawlers load every data file the map is drawn from', () => {
        for (const file of dataFiles) {
            expect(disallowedBy(file), `${file} is disallowed in robots.txt`).toBeUndefined();
        }
    });

    it('keeps those data files out of search results', () => {
        for (const file of dataFiles) {
            expect(isNoindex(file), `${file} has no noindex header`).toBe(true);
        }
    });

    it('marks no page noindex except the account pages', () => {
        for (const page of ['/', '/station/611-times-sq-42-st', '/line/a', '/sitemap.xml', '/robots.txt', '/line/json']) {
            expect(isNoindex(page), `${page} is noindex`).toBe(false);
        }
        expect(isNoindex('/verify')).toBe(true);
        expect(isNoindex('/reset-password')).toBe(true);
    });
});
