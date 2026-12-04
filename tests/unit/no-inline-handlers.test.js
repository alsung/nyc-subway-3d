import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// The site's CSP (vercel.json) allows scripts only from script-src 'self', which
// blocks inline event handlers: <button onclick="..."> renders but does nothing
// in production, while working everywhere else. That is how the error screen's
// Reload button stayed broken. A handler set from JavaScript (el.onclick = fn,
// addEventListener) is allowed, so only markup is checked.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// An on* attribute inside a tag, in HTML or in markup built as a string.
const INLINE_HANDLER = /<[a-z][^<>]*\son[a-z]+\s*=/gi;

function jsFilesIn(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) return jsFilesIn(path);
        return e.name.endsWith('.js') ? [path] : [];
    });
}

describe('inline event handlers', () => {
    it('the pattern finds markup handlers and ignores ones set from code', () => {
        const find = (text) => text.match(INLINE_HANDLER) ?? [];
        expect(find('<button onclick="location.reload()">Reload</button>')).toHaveLength(1);
        expect(find(`<img src="a.png"\n     onerror='hide()'>`)).toHaveLength(1);
        expect(find('el.onclick = () => location.reload();')).toEqual([]);
        expect(find('<button type="button" data-online="yes">')).toEqual([]);
    });

    it('none in index.html or in markup the app builds', () => {
        const files = [join(ROOT, 'index.html'), ...jsFilesIn(join(ROOT, 'src'))];
        const found = files.flatMap((file) =>
            (readFileSync(file, 'utf8').match(INLINE_HANDLER) ?? [])
                .map((tag) => `${relative(ROOT, file)}: ${tag}`));
        expect(found).toEqual([]);
    });
});
