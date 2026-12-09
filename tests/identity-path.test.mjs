import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { PROBE } from './lib/probe.mjs';

async function openInApp(browser, base) {
    const page = await browser.openPage(`${base}/current/index.html`);
    await page.waitFor('document.readyState === "complete"');
    await page.evaluate(PROBE);
    try {
        await page.send('Page.setDownloadBehavior', { behavior: 'deny' });
    } catch (error) {
    }
    return page;
}

async function stagePoint(page) {
    const rect = await page.evaluateJson(`(() => {
        const r = document.getElementById('stage').getBoundingClientRect();
        return JSON.stringify([r.x, r.y, r.width, r.height]);
    })()`);
    return [Math.round(rect[0] + rect[2] / 2), Math.round(rect[1] + rect[3] / 2)];
}

async function realDrag(page, [x, y], filePath) {
    const data = { items: [], files: [filePath], dragOperationsMask: 1 };
    await page.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
    await page.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
    await page.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
}

async function loadAndFinish(page, filePath, label) {
    await page.evaluate(`window.__t.beginLoad(${JSON.stringify(label)})`);
    await realDrag(page, await stagePoint(page), filePath);
    await page.evaluate('window.__t.ready(120000)');
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
}

async function saveDefaultPixels(page) {
    return page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        return await window.__t.savedPixelsBase64();
    })()`);
}

async function saveRawBytes(page) {
    return page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        return await window.__t.savedBytesBase64();
    })()`);
}

function rgbMeanAbsDiff(left, right) {
    const a = decodedBytes(left);
    const b = decodedBytes(right);
    let sum = 0;
    let count = 0;
    for (let i = 0; i + 2 < a.length && i + 2 < b.length; i += 4) {
        for (let k = 0; k < 3; k++) {
            sum += Math.abs(a[i + k] - b[i + k]);
            count += 1;
        }
    }
    return count ? sum / count : Infinity;
}

async function setFilterAndWait(page, id, value) {
    await page.evaluate(`(() => {
        const control = document.getElementById(${JSON.stringify(id)});
        control.value = ${JSON.stringify(value)};
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
}

async function neutralState(page) {
    return page.evaluateJson(`JSON.stringify({
        jpegBefore: document.getElementById('jpeg-before').checked,
        jpegAfter: document.getElementById('jpeg-after').checked,
        times: document.getElementById('jpeg_times').value,
        quality: document.getElementById('jpeg_quality').value,
        filters: Array.from(document.querySelectorAll('#Filters input[data-filter]')).map(input => input.value),
        bulge: document.getElementById('unlock-bulges').checked
    })`);
}

function isNeutral(state) {
    return state.jpegBefore === false && state.jpegAfter === false &&
        state.times === '0' && Number(state.quality) === 1 &&
        state.filters.every(value => value === '0') && state.bulge === false;
}

function decodedBytes(entry) {
    return Buffer.from(entry.bytes || '', 'base64');
}

function samePixels(left, right) {
    return left.width === right.width && left.height === right.height &&
        decodedBytes(left).equals(decodedBytes(right));
}

function describePixels(entry) {
    const bytes = decodedBytes(entry);
    return {
        width: entry.width,
        height: entry.height,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
    };
}

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(buffer) {
    let c = 0xffffffff;
    for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

function encodeRgbaPng(width, height, pixel) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const raw = Buffer.alloc((width * 4 + 1) * height);
    let offset = 0;
    for (let y = 0; y < height; y++) {
        raw[offset++] = 0;
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = pixel(x, y);
            raw[offset++] = r;
            raw[offset++] = g;
            raw[offset++] = b;
            raw[offset++] = a;
        }
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw, { level: 6 })),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function alphaPixel(x, y, width, height) {
    const band = Math.min(3, Math.floor(y / (height / 4)));
    if (band === 0) return [Math.round(x * 255 / (width - 1)), Math.round(y * 255 / (height - 1)), 128, 255];
    if (band === 1) {
        const high = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 1;
        return [high ? 255 : 0, high ? 0 : 255, 255, 128];
    }
    if (band === 2) {
        const alpha = Math.floor(x / 16) % 2 === 1 ? 192 : 64;
        const high = Math.floor(y / 8) % 2 === 1;
        return [high ? 255 : 0, alpha === 64 ? 255 : 0, high ? 0 : 255, alpha];
    }
    if (x === 0) return [255, 255, 255, 1];
    if (x === 1) return [255, 0, 255, 254];
    return [255 - (x % 256), x % 256, 128, 0];
}

async function makeOversizeFixture(browser, scratch) {
    const encoder = await browser.openPage('about:blank');
    const base64 = await encoder.evaluate(`(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 4097;
        canvas.height = 4096;
        const context = canvas.getContext('2d');
        context.fillStyle = 'rgb(120, 80, 200)';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'rgb(10, 220, 90)';
        context.fillRect(0, 0, 1024, 1024);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        const step = 0x8000;
        for (let i = 0; i < bytes.length; i += step) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
        }
        return btoa(binary);
    })()`);
    await encoder.close();
    const path = join(scratch, 'fixtures', 'oversize-4097x4096.png');
    writeFileSync(path, Buffer.from(base64, 'base64'));
    return path;
}

export const name = 'identity-path';

export async function run({ browser, base, fixtures, scratch }) {
    const checks = [];
    const small = fixtures[0];

    const page = await openInApp(browser, base);
    await loadAndFinish(page, small.path, small.name);

    const neutral = await neutralState(page);
    checks.push({
        name: 'every control is neutral before the identity save',
        ok: isNeutral(neutral),
        detail: JSON.stringify(neutral)
    });

    const source = await page.evaluateJson(`(async () => await window.__t.sourcePixelsBase64(${JSON.stringify(base + '/fixtures/' + small.name)}))()`);
    const canvas = await page.evaluateJson('window.__t.canvasPixelsBase64()');
    checks.push({
        name: 'the canvas pixels byte-equal the decoded source pixels',
        ok: samePixels(canvas, source),
        detail: JSON.stringify({ source: describePixels(source), canvas: describePixels(canvas) })
    });

    const saved = await saveDefaultPixels(page);
    checks.push({
        name: 'the saved default PNG decodes to the source size',
        ok: saved.ok === true && saved.type === 'image/png' &&
            saved.width === source.width && saved.height === source.height,
        detail: JSON.stringify({ source: describePixels(source), saved: describePixels(saved) })
    });
    checks.push({
        name: 'the saved default PNG pixels byte-equal the decoded source pixels',
        ok: saved.ok === true && samePixels(saved, source),
        detail: JSON.stringify({ source: describePixels(source), saved: describePixels(saved) })
    });

    const pngSourceBytes = readFileSync(small.path);
    const pngRaw = await saveRawBytes(page);
    const pngRawBytes = Buffer.from(pngRaw.bytes || '', 'base64');
    checks.push({
        name: 'passthrough: the untouched PNG save bytes byte-equal the source file bytes',
        ok: pngRaw.ok === true && pngRaw.type === 'image/png' && pngRawBytes.equals(pngSourceBytes),
        detail: JSON.stringify({ type: pngRaw.type, savedBytes: pngRawBytes.length, sourceBytes: pngSourceBytes.length })
    });

    await setFilterAndWait(page, 'f-brightness', '30');
    await setFilterAndWait(page, 'f-sharpen', '30');
    const adjustedCanvas = await page.evaluateJson('window.__t.canvasPixelsBase64()');
    checks.push({
        name: 'adjusted: brightness at its 30 maximum plus sharpen 30 change the canvas from the source',
        ok: !samePixels(adjustedCanvas, source),
        detail: JSON.stringify({ source: describePixels(source), adjusted: describePixels(adjustedCanvas) })
    });
    const adjustedSaved = await saveDefaultPixels(page);
    checks.push({
        name: 'adjusted export: the saved PNG pixels byte-equal the canvas at the save moment',
        ok: adjustedSaved.ok === true && adjustedSaved.type === 'image/png' && samePixels(adjustedSaved, adjustedCanvas),
        detail: JSON.stringify({ canvas: describePixels(adjustedCanvas), saved: describePixels(adjustedSaved) })
    });

    await setFilterAndWait(page, 'f-brightness', '0');
    await setFilterAndWait(page, 'f-sharpen', '0');
    const roundTripCanvas = await page.evaluateJson('window.__t.canvasPixelsBase64()');
    checks.push({
        name: 'round-trip: returning brightness and sharpen to 0 restores the exact source canvas pixels',
        ok: samePixels(roundTripCanvas, source),
        detail: JSON.stringify({ source: describePixels(source), canvas: describePixels(roundTripCanvas) })
    });
    const roundTripSaved = await saveDefaultPixels(page);
    checks.push({
        name: 'round-trip: the saved PNG after returning to 0 byte-equals the decoded source pixels',
        ok: roundTripSaved.ok === true && roundTripSaved.type === 'image/png' && samePixels(roundTripSaved, source),
        detail: JSON.stringify({ source: describePixels(source), saved: describePixels(roundTripSaved) })
    });

    await page.evaluate(`(() => {
        const box = document.getElementById('jpeg-after');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    await setFilterAndWait(page, 'jpeg_times', '1');
    const crushRaw = await saveRawBytes(page);
    const crushBytes = Buffer.from(crushRaw.bytes || '', 'base64');
    checks.push({
        name: 'crush on a PNG source: the save writes JPEG bytes',
        ok: crushRaw.ok === true && crushRaw.type === 'image/jpeg' &&
            crushBytes.length > 2 && crushBytes[0] === 0xff && crushBytes[1] === 0xd8,
        detail: JSON.stringify({ type: crushRaw.type, savedBytes: crushBytes.length, magic: [crushBytes[0], crushBytes[1]] })
    });
    await page.close();

    const alphaPage = await openInApp(browser, base);
    writeFileSync(join(scratch, 'fixtures', 'alpha-160x120.png'), encodeRgbaPng(160, 120, (x, y) => alphaPixel(x, y, 160, 120)));
    await loadAndFinish(alphaPage, join(scratch, 'fixtures', 'alpha-160x120.png'), 'alpha-160x120.png');

    const alphaNeutral = await neutralState(alphaPage);
    checks.push({
        name: 'alpha: every control is neutral before the identity save',
        ok: isNeutral(alphaNeutral),
        detail: JSON.stringify(alphaNeutral)
    });

    const alphaSource = await alphaPage.evaluateJson(`(async () => await window.__t.sourcePixelsBase64(${JSON.stringify(base + '/fixtures/alpha-160x120.png')}))()`);
    const alphaValues = new Set();
    const alphaSourceBytes = decodedBytes(alphaSource);
    for (let i = 3; i < alphaSourceBytes.length; i += 4) alphaValues.add(alphaSourceBytes[i]);
    checks.push({
        name: 'alpha: the fixture carries semi-transparent and fully transparent pixels',
        ok: [0, 1, 64, 128, 192, 254, 255].every(alpha => alphaValues.has(alpha)),
        detail: JSON.stringify([...alphaValues].sort((a, b) => a - b))
    });

    const alphaCanvas = await alphaPage.evaluateJson('window.__t.canvasPixelsBase64()');
    checks.push({
        name: 'alpha: the canvas pixels byte-equal the decoded source pixels including alpha',
        ok: samePixels(alphaCanvas, alphaSource),
        detail: JSON.stringify({ source: describePixels(alphaSource), canvas: describePixels(alphaCanvas) })
    });

    const alphaSaved = await saveDefaultPixels(alphaPage);
    checks.push({
        name: 'alpha: the saved default PNG pixels byte-equal the decoded source pixels including alpha',
        ok: alphaSaved.ok === true && alphaSaved.type === 'image/png' && samePixels(alphaSaved, alphaSource),
        detail: JSON.stringify({ source: describePixels(alphaSource), saved: describePixels(alphaSaved) })
    });

    const photo = fixtures[2];
    await loadAndFinish(alphaPage, photo.path, photo.name);
    const photoSourceBytes = readFileSync(photo.path);
    const photoRaw = await saveRawBytes(alphaPage);
    const photoRawBytes = Buffer.from(photoRaw.bytes || '', 'base64');
    checks.push({
        name: 'passthrough: the untouched JPEG save bytes byte-equal the source file bytes',
        ok: photoRaw.ok === true && photoRaw.type === 'image/jpeg' && photoRawBytes.equals(photoSourceBytes),
        detail: JSON.stringify({ type: photoRaw.type, savedBytes: photoRawBytes.length, sourceBytes: photoSourceBytes.length })
    });

    await setFilterAndWait(alphaPage, 'f-brightness', '30');
    const jpegCanvas = await alphaPage.evaluateJson('window.__t.canvasPixelsBase64()');
    const jpegSaved = await saveDefaultPixels(alphaPage);
    const jpegRaw = await saveRawBytes(alphaPage);
    const jpegBytes = Buffer.from(jpegRaw.bytes || '', 'base64');
    checks.push({
        name: 'jpeg adjusted: the save writes native-size JPEG bytes',
        ok: jpegRaw.ok === true && jpegRaw.type === 'image/jpeg' &&
            jpegBytes.length > 2 && jpegBytes[0] === 0xff && jpegBytes[1] === 0xd8 &&
            jpegSaved.ok === true && jpegSaved.width === photo.width && jpegSaved.height === photo.height,
        detail: JSON.stringify({ type: jpegRaw.type, savedBytes: jpegBytes.length, savedSize: [jpegSaved.width, jpegSaved.height], fixtureSize: [photo.width, photo.height] })
    });
    const ref0175 = await alphaPage.evaluateJson(`(async () => {
        const canvas = document.getElementById('canvas');
        const url = canvas.toDataURL('image/jpeg', 0.175);
        const image = new Image();
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = url; });
        const off = document.createElement('canvas');
        off.width = canvas.width;
        off.height = canvas.height;
        off.getContext('2d').drawImage(image, 0, 0);
        const data = off.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let binary = '';
        const step = 0x8000;
        for (let i = 0; i < data.length; i += step) {
            binary += String.fromCharCode.apply(null, data.subarray(i, i + step));
        }
        return JSON.stringify({ width: canvas.width, height: canvas.height, bytes: btoa(binary) });
    })()`);
    const maeQ1 = rgbMeanAbsDiff(jpegSaved, jpegCanvas);
    const mae0175 = rgbMeanAbsDiff(ref0175, jpegCanvas);
    checks.push({
        name: 'jpeg adjusted: the q1.0 encode stays far closer to the canvas than a q0.175 crush encode',
        ok: maeQ1 <= 2 && maeQ1 * 2 <= mae0175,
        detail: JSON.stringify({ maeQ1: Number(maeQ1.toFixed(3)), maeQ0175: Number(mae0175.toFixed(3)), limit: 2 })
    });

    await setFilterAndWait(alphaPage, 'f-brightness', '0');
    const photoBackRaw = await saveRawBytes(alphaPage);
    const photoBackBytes = Buffer.from(photoBackRaw.bytes || '', 'base64');
    checks.push({
        name: 'jpeg round-trip: returning brightness to 0 restores the exact source file bytes on save',
        ok: photoBackRaw.ok === true && photoBackRaw.type === 'image/jpeg' && photoBackBytes.equals(photoSourceBytes),
        detail: JSON.stringify({ type: photoBackRaw.type, savedBytes: photoBackBytes.length, sourceBytes: photoSourceBytes.length })
    });

    await alphaPage.evaluate(`(() => {
        const box = document.getElementById('unlock-bulges');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await alphaPage.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    await alphaPage.evaluate(`document.getElementById('add-nub-btn').click()`);
    await alphaPage.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    const bulgeZeroRaw = await saveRawBytes(alphaPage);
    const bulgeZeroBytes = Buffer.from(bulgeZeroRaw.bytes || '', 'base64');
    checks.push({
        name: 'bulge at strength 0 with a point: the untouched JPEG save still passes the source bytes through',
        ok: bulgeZeroRaw.ok === true && bulgeZeroRaw.type === 'image/jpeg' && bulgeZeroBytes.equals(photoSourceBytes),
        detail: JSON.stringify({ type: bulgeZeroRaw.type, savedBytes: bulgeZeroBytes.length, sourceBytes: photoSourceBytes.length })
    });

    await setFilterAndWait(alphaPage, 'global-str', '0.8');
    await setFilterAndWait(alphaPage, 'global-radius', '0.5');
    const bulgeOnRaw = await saveRawBytes(alphaPage);
    const bulgeOnBytes = Buffer.from(bulgeOnRaw.bytes || '', 'base64');
    checks.push({
        name: 'bulge at nonzero strength and radius: the save re-encodes instead of passing bytes through',
        ok: bulgeOnRaw.ok === true && bulgeOnRaw.type === 'image/jpeg' && !bulgeOnBytes.equals(photoSourceBytes),
        detail: JSON.stringify({ type: bulgeOnRaw.type, savedBytes: bulgeOnBytes.length, sourceBytes: photoSourceBytes.length })
    });

    const hostPage = await openInApp(browser, base);
    const pngB64 = readFileSync(small.path).toString('base64');
    const jpegB64 = photoSourceBytes.toString('base64');
    await hostPage.evaluate(`(() => {
        window.__fakeOpen = { dataUrl: 'data:image/png;base64,' + ${JSON.stringify(pngB64)}, name: 'small-800x600.png' };
        window.__hostSaved = null;
        window.fryerHost = {
            available: true,
            version: 1,
            openImage: function () { return Promise.resolve(window.__fakeOpen); },
            saveImage: function (args) { window.__hostSaved = args; return Promise.resolve({ path: 'C:\\\\out\\\\' + args.suggestedName }); }
        };
        document.getElementById('open-btn').click();
        return true;
    })()`);
    await hostPage.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);

    async function hostSaveSummary() {
        await hostPage.evaluate(`(() => { window.__hostSaved = null; window.__t.pressSave(); return true; })()`);
        await hostPage.waitFor('window.__hostSaved !== null', 30000);
        return hostPage.evaluateJson(`(() => {
            const saved = window.__hostSaved || {};
            const comma = (saved.dataUrl || '').indexOf(',');
            const body = comma >= 0 ? saved.dataUrl.slice(comma + 1) : '';
            let jpegMagic = false;
            try { const head = atob(body.slice(0, 8)); jpegMagic = head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8; } catch (ignored) { jpegMagic = false; }
            return JSON.stringify({ mime: saved.mime || '', suggestedName: saved.suggestedName || '', body: body, jpegMagic: jpegMagic });
        })()`);
    }

    const hostPng = await hostSaveSummary();
    const hostPngBytes = Buffer.from(hostPng.body || '', 'base64');
    checks.push({
        name: 'host open: the untouched PNG save passes the host-supplied bytes through',
        ok: hostPng.mime === 'image/png' && /\.png$/i.test(hostPng.suggestedName) && hostPngBytes.equals(readFileSync(small.path)),
        detail: JSON.stringify({ mime: hostPng.mime, suggestedName: hostPng.suggestedName, savedBytes: hostPngBytes.length })
    });

    await hostPage.evaluate(`(() => {
        window.__fakeOpen = { dataUrl: 'data:image/png;base64,' + ${JSON.stringify(jpegB64)}, name: 'misnamed.png' };
        document.getElementById('open-btn').click();
        return true;
    })()`);
    await hostPage.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    const hostJpeg = await hostSaveSummary();
    const hostJpegBytes = Buffer.from(hostJpeg.body || '', 'base64');
    checks.push({
        name: 'host open misnamed JPEG-as-PNG: the untouched save keeps the JPEG bytes and the .jpg name',
        ok: hostJpeg.mime === 'image/jpeg' && /\.jpg$/i.test(hostJpeg.suggestedName) && hostJpegBytes.equals(photoSourceBytes),
        detail: JSON.stringify({ mime: hostJpeg.mime, suggestedName: hostJpeg.suggestedName, savedBytes: hostJpegBytes.length, sourceBytes: photoSourceBytes.length })
    });

    await setFilterAndWait(hostPage, 'f-brightness', '30');
    const hostAdj = await hostSaveSummary();
    checks.push({
        name: 'host open misnamed JPEG-as-PNG adjusted: the save re-encodes as JPEG, not PNG',
        ok: hostAdj.mime === 'image/jpeg' && /\.jpg$/i.test(hostAdj.suggestedName) && hostAdj.jpegMagic === true,
        detail: JSON.stringify({ mime: hostAdj.mime, suggestedName: hostAdj.suggestedName, jpegMagic: hostAdj.jpegMagic })
    });
    await hostPage.close();

    const oversizePath = await makeOversizeFixture(browser, scratch);
    await loadAndFinish(alphaPage, small.path, small.name);
    const beforeOversize = await alphaPage.evaluateJson('window.__t.controls()');
    checks.push({
        name: 'pixel-budget guard: a small load is exportable before the oversize attempt',
        ok: beforeOversize.save === false && beforeOversize.copy === false,
        detail: JSON.stringify(beforeOversize)
    });

    await alphaPage.evaluate(`window.__t.beginLoad('oversize-4097x4096.png')`);
    await realDrag(alphaPage, await stagePoint(alphaPage), oversizePath);
    await alphaPage.waitFor('document.getElementById("statustext").getAttribute("data-kind") === "error"', 120000);
    const afterOversize = await alphaPage.evaluateJson('window.__t.controls()');
    checks.push({
        name: 'pixel-budget guard: the oversize load reports the pixel limit',
        ok: afterOversize.kind === 'error' && /too large|pixel limit/i.test(afterOversize.status),
        detail: JSON.stringify(afterOversize)
    });
    checks.push({
        name: 'pixel-budget guard: Save and Copy are invalid after the oversize load',
        ok: afterOversize.save === true && afterOversize.copy === true,
        detail: JSON.stringify(afterOversize)
    });

    const oversizeExport = await alphaPage.evaluateJson(`(() => {
        window.__t.armEncodes();
        window.__t.pressSave();
        return JSON.stringify({ encodes: window.__t.encodeList(), controls: JSON.parse(window.__t.controls()) });
    })()`);
    checks.push({
        name: 'pixel-budget guard: Ctrl+S after the oversize load encodes nothing',
        ok: oversizeExport.encodes === '[]',
        detail: JSON.stringify(oversizeExport)
    });

    await alphaPage.close();
    return { checks };
}