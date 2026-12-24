import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/node';

// app/app.js keeps its helpers in one closure with no exports. Pass 1 lifts
// the four pure codec functions out of that real source text by name, so
// the property runs the shipped code byte for byte. A future pass can
// replace this seam with a real export.
const appJs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'app.js'), 'utf8');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `${name} exists in app/app.js`);
    let depth = 0;
    for (let i = source.indexOf('{', start); i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    assert.fail(`${name} body did not close`);
}

const lifted = [
    'mimeFromDataUrl',
    'bytesFromDataUrl',
    'dataUrlFromBytes'
].map(name => extractFunction(appJs, name)).join('\n');
const { mimeFromDataUrl, bytesFromDataUrl, dataUrlFromBytes } =
    new Function(`${lifted}\nreturn { mimeFromDataUrl, bytesFromDataUrl, dataUrlFromBytes };`)();

propTest(
    'dataUrlFromBytes then bytesFromDataUrl returns the same bytes and mime',
    property(gen.bytes({ minLength: 0, maxLength: 48 }), (bytes, cx) => {
        cx.collect(bytes.length === 0 ? 'empty' : 'non-empty');
        const url = dataUrlFromBytes(bytes, 'image/png');
        assert.equal(mimeFromDataUrl(url), 'image/png', 'mime round-trips');
        assert.deepEqual(bytesFromDataUrl(url), bytes, 'bytes round-trip');
    })
);
