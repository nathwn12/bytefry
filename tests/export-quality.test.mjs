import { readFileSync } from 'node:fs';
import { PROBE } from './lib/probe.mjs';

const JPEG_PREFIX = 'data:image/jpeg;base64,/9j/';

function isJpeg(prefix) {
    return String(prefix || '').startsWith(JPEG_PREFIX);
}

const PNG_PREFIX = 'data:image/png;base64,iVBOR';

function isPng(prefix) {
    return String(prefix || '').startsWith(PNG_PREFIX);
}

const RENDER_WATCH = `(() => {
    if (window.__watch) return 'already installed';
    const status = document.getElementById('statustext');
    const phases = ['Rendering', 'Recompressing', 'Applying filters'];
    const watch = { cycles: 0, processing: false };
    new MutationObserver(() => {
        const text = status.textContent;
        if (phases.indexOf(text) >= 0) watch.processing = true;
        else if (text === 'Done' && watch.processing) { watch.processing = false; watch.cycles += 1; }
    }).observe(status, { childList: true, characterData: true, subtree: true });
    window.__watch = watch;
    return 'installed';
})()`;

async function afterRender(page, action) {
    const before = await page.evaluate('window.__watch.cycles');
    await page.evaluate(action);
    await page.waitFor(`window.__watch.cycles > ${before}`, 120000);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 30000);
}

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

async function loadAndWait(page, fixture) {
    await page.evaluate(`window.__t.beginLoad(${JSON.stringify(fixture.name)})`);
    await realDrag(page, await stagePoint(page), fixture.path);
    await page.evaluate('window.__t.ready(120000)');
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
}

async function setControl(page, id, value) {
    await afterRender(page, `(() => {
        const control = document.getElementById(${JSON.stringify(id)});
        control.value = ${JSON.stringify(String(value))};
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
}

async function saveThroughFallback(page, qualities) {
    const saved = await page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        const payload = await window.__t.savedPayload();
        const encodes = JSON.parse(window.__t.encodeList());
        const dataUrls = JSON.parse(window.__t.dataUrlList());
        const last = encodes.length ? encodes[encodes.length - 1] : null;
        return JSON.stringify({
            payload: JSON.parse(payload),
            askedType: last ? last[0] : 'none',
            qualityAsked: last ? last[1] : 'none',
            encodes: encodes,
            dataUrls: dataUrls,
            references: ${JSON.stringify(qualities)}.map(quality => window.__t.canvasEncode(quality)),
            status: document.getElementById('statustext').textContent
        });
    })()`);

    return {
        ...saved,
        references: Object.fromEntries(saved.references.map((entry, index) =>
            [String(qualities[index]), JSON.parse(entry)]))
    };
}

async function saveThroughFallbackDefault(page) {
    const saved = await page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        const payload = await window.__t.savedPayload();
        const encodes = JSON.parse(window.__t.encodeList());
        const last = encodes.length ? encodes[encodes.length - 1] : null;
        return JSON.stringify({
            payload: JSON.parse(payload),
            askedType: last ? last[0] : 'none',
            qualityAsked: last ? last[1] : 'none',
            pngReference: JSON.parse(window.__t.canvasEncodePng()),
            references: [0.8, 1].map(quality => window.__t.canvasEncode(quality)),
            status: document.getElementById('statustext').textContent
        });
    })()`);

    return {
        ...saved,
        references: Object.fromEntries(saved.references.map((entry, index) =>
            [String([0.8, 1][index]), JSON.parse(entry)]))
    };
}

async function saveRawBytes(page) {
    return page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        return await window.__t.savedBytesBase64();
    })()`);
}

export const name = 'export-quality';

export async function run({ browser, base, fixtures }) {
    const checks = [];
    const small = fixtures[0];
    const photo = fixtures[1];
    const page = await openInApp(browser, base);

    await page.evaluate(RENDER_WATCH);
    await loadAndWait(page, small);


    const shipped = await saveThroughFallbackDefault(page);
    const shippedRaw = await saveRawBytes(page);
    const shippedBytes = Buffer.from(shippedRaw.bytes || '', 'base64');
    const shippedSource = readFileSync(small.path);
    checks.push({
        name: 'a default untouched save passes the source PNG bytes through unchanged',
        ok: shipped.payload.ok === true && shipped.payload.type === 'image/png' &&
            shipped.askedType === 'none' && shipped.qualityAsked === 'none' &&
            isPng(shipped.payload.prefix) &&
            shippedRaw.ok === true && shippedBytes.equals(shippedSource),
        detail: JSON.stringify({ payload: shipped.payload, askedType: shipped.askedType,
            savedBytes: shippedBytes.length, sourceBytes: shippedSource.length })
    });
    checks.push({
        name: 'that save is not a JPEG encode of the same canvas at 0.8 or 1.0',
        ok: shipped.payload.hash !== shipped.references['0.8'].hash &&
            shipped.payload.hash !== shipped.references['1'].hash,
        detail: `saved ${shipped.payload.hash}, 0.8 would be ${shipped.references['0.8'].hash}, 1.0 would be ${shipped.references['1'].hash}`
    });


    await afterRender(page, `(() => {
        const box = document.getElementById('jpeg-after');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await setControl(page, 'jpeg_times', 1);
    await setControl(page, 'jpeg_quality', 0);

    const zero = await saveThroughFallback(page, [0, 0.8, 1]);
    checks.push({
        name: 'an explicit JPEG save at quality 0 writes that canvas encoded at 0, not at the 0.8 or 1.0 defaults',
        ok: zero.payload.ok === true && zero.payload.type === 'image/jpeg' &&
            zero.qualityAsked === 0 &&
            zero.payload.hash === zero.references['0'].hash &&
            zero.payload.hash !== zero.references['0.8'].hash &&
            zero.payload.hash !== zero.references['1'].hash,
        detail: JSON.stringify({ payload: zero.payload, asked: zero.qualityAsked,
            at0: zero.references['0'], at08: zero.references['0.8'], at1: zero.references['1'] })
    });
    checks.push({
        name: 'the saved quality-0 file is a real JPEG, smaller than the 0.8 encode of the same canvas',
        ok: zero.payload.type === 'image/jpeg' && zero.payload.blobBytes > 0 &&
            isJpeg(zero.payload.prefix) &&
            zero.payload.bytes < zero.references['0.8'].bytes,
        detail: `saved ${zero.payload.blobBytes} bytes as "${zero.payload.prefix}", ` +
            `0.8 would be ${zero.references['0.8'].bytes} chars`
    });
    checks.push({
        name: 'the save still reports itself written',
        ok: /^Exported .*\.jpg$/.test(zero.status),
        detail: `status "${zero.status}"`
    });
    checks.push({
        name: 'the treated fallback export encodes through async toBlob and never synchronous canvas.toDataURL',
        ok: zero.payload.ok === true && zero.askedType === 'image/jpeg' &&
            zero.qualityAsked === 0 &&
            zero.encodes.length === 1 &&
            zero.encodes[0][0] === 'image/jpeg' &&
            zero.encodes[0][1] === 0 &&
            zero.dataUrls.length === 0 &&
            zero.payload.hash === zero.references['0'].hash,
        detail: JSON.stringify({ askedType: zero.askedType, qualityAsked: zero.qualityAsked,
            encodes: zero.encodes, dataUrls: zero.dataUrls })
    });


    const native = await page.evaluateJson(`(async () => {
        window.__nativeCalls = [];
        window.fryerHost = {
            available: true,
            version: 1,
            saveImage: function (args) {
                window.__nativeCalls.push(args);
                return Promise.resolve({ path: 'C:\\\\out\\\\bytefry.jpg' });
            }
        };
        window.__t.armSave();
        window.__t.pressSave();
        return JSON.stringify({ calls: window.__nativeCalls.length });
    })()`);
    await page.waitFor('document.getElementById("statustext").textContent === "Saved bytefry.jpg"', 30000);

    const nativePayload = await page.evaluateJson(`(() => {
        const call = window.__nativeCalls[0] || {};
        const reference = JSON.parse(window.__t.canvasEncode(0));
        const elsewhere = JSON.parse(window.__t.canvasEncode(0.8));
        return JSON.stringify({
            calls: window.__nativeCalls.length,
            mime: call.mime,
            hasName: typeof call.suggestedName === 'string' && call.suggestedName.length > 0,
            saved: JSON.parse(window.__t.fingerprint(call.dataUrl)),
            at0: reference,
            at08: elsewhere,
            encodes: JSON.parse(window.__t.encodeList()),
            dataUrls: JSON.parse(window.__t.dataUrlList())
        });
    })()`);

    checks.push({
        name: 'the native JPEG save receives the quality-0 payload of the same canvas',
        ok: nativePayload.calls === 1 && nativePayload.mime === 'image/jpeg' && nativePayload.hasName &&
            isJpeg(nativePayload.saved.prefix) &&
            nativePayload.saved.hash === nativePayload.at0.hash &&
            nativePayload.saved.hash !== nativePayload.at08.hash,
        detail: JSON.stringify(nativePayload)
    });
    checks.push({
        name: 'the native treated save converts through async toBlob and never synchronous canvas.toDataURL',
        ok: nativePayload.calls === 1 &&
            nativePayload.encodes.length === 1 &&
            nativePayload.encodes[0][0] === 'image/jpeg' &&
            nativePayload.encodes[0][1] === 0 &&
            nativePayload.dataUrls.length === 0,
        detail: JSON.stringify({ encodes: nativePayload.encodes, dataUrls: nativePayload.dataUrls })
    });


    await page.evaluate(`(() => { delete window.fryerHost; return true; })()`);
    await setControl(page, 'jpeg_quality', 1);

    const one = await saveThroughFallback(page, [1, 0.8]);
    checks.push({
        name: 'an explicit JPEG save at quality 1 writes that canvas encoded at 1',
        ok: one.payload.ok === true && one.payload.type === 'image/jpeg' &&
            one.qualityAsked === 1 &&
            one.payload.hash === one.references['1'].hash &&
            one.payload.hash !== one.references['0.8'].hash,
        detail: JSON.stringify({ payload: one.payload, asked: one.qualityAsked,
            at1: one.references['1'], at08: one.references['0.8'] })
    });

    await setControl(page, 'jpeg_times', 0);
    await setControl(page, 'jpeg_quality', 0);
    const zeroReps = await saveThroughFallbackDefault(page);
    const zeroRepsRaw = await saveRawBytes(page);
    const zeroRepsBytes = Buffer.from(zeroRepsRaw.bytes || '', 'base64');
    checks.push({
        name: 'with a crush pass enabled but zero repetitions, the save passes the source bytes through whatever the quality slider says',
        ok: zeroReps.payload.ok === true && zeroReps.payload.type === 'image/png' &&
            zeroReps.askedType === 'none' && zeroReps.qualityAsked === 'none' &&
            isPng(zeroReps.payload.prefix) &&
            zeroRepsRaw.ok === true && zeroRepsBytes.equals(shippedSource),
        detail: JSON.stringify({ payload: zeroReps.payload, askedType: zeroReps.askedType,
            slider: 0, times: 0, savedBytes: zeroRepsBytes.length, sourceBytes: shippedSource.length })
    });

    await afterRender(page, `(() => {
        const box = document.getElementById('jpeg-after');
        box.checked = false;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await setControl(page, 'jpeg_quality', 0);

    const fallback = await saveThroughFallbackDefault(page);
    const fallbackRaw = await saveRawBytes(page);
    const fallbackBytes = Buffer.from(fallbackRaw.bytes || '', 'base64');
    checks.push({
        name: 'with crush off, the save passes the source bytes through whatever the quality slider says',
        ok: fallback.payload.ok === true && fallback.payload.type === 'image/png' &&
            fallback.askedType === 'none' && fallback.qualityAsked === 'none' &&
            isPng(fallback.payload.prefix) &&
            fallbackRaw.ok === true && fallbackBytes.equals(shippedSource),
        detail: JSON.stringify({ payload: fallback.payload, askedType: fallback.askedType,
            slider: 0, savedBytes: fallbackBytes.length, sourceBytes: shippedSource.length })
    });

    await setControl(page, 'f-brightness', 25);
    await page.evaluateJson(`(() => {
        window.__copyCalls = [];
        window.fryerHost = {
            available: true,
            version: 1,
            copyImage: function (args) {
                window.__copyCalls.push(args);
                return Promise.resolve({ ok: true, width: 1, height: 1 });
            }
        };
        document.getElementById('copy-btn').hidden = false;
        window.__t.armEncodes();
        document.getElementById('copy-btn').click();
        return true;
    })()`);
    await page.waitFor('window.__copyCalls && window.__copyCalls.length === 1', 30000);
    await page.waitFor('document.getElementById("statustext").textContent === "Copied to the clipboard."', 30000);
    const copied = await page.evaluateJson(`(() => {
        const call = window.__copyCalls[0] || {};
        const reference = JSON.parse(window.__t.canvasEncodePng());
        return JSON.stringify({
            calls: window.__copyCalls.length,
            saved: JSON.parse(window.__t.fingerprint(call.dataUrl)),
            reference: reference,
            encodes: JSON.parse(window.__t.encodeList()),
            dataUrls: JSON.parse(window.__t.dataUrlList()),
            status: document.getElementById('statustext').textContent,
            copyDisabled: document.getElementById('copy-btn').disabled
        });
    })()`);
    checks.push({
        name: 'treated host copy converts a PNG through async toBlob and never synchronous canvas.toDataURL',
        ok: copied.calls === 1 && isPng(copied.saved.prefix) &&
            copied.saved.bytes === copied.reference.bytes &&
            copied.saved.hash === copied.reference.hash &&
            copied.encodes.length === 1 &&
            copied.encodes[0][0] === 'image/png' &&
            copied.encodes[0][1] === null &&
            copied.dataUrls.length === 0 &&
            copied.copyDisabled === false,
        detail: JSON.stringify(copied)
    });

    await page.evaluate(`(() => { delete window.fryerHost; return true; })()`);
    await page.evaluateJson(`(() => {
        window.__t.armSave();
        window.__t.failNextEncode();
        window.__t.armEncodes();
        window.__t.pressSave();
        return true;
    })()`);
    await page.waitFor('document.getElementById("statustext").getAttribute("data-kind") === "error"', 30000);
    const failedSave = await page.evaluateJson(`JSON.stringify({
        status: document.getElementById('statustext').textContent,
        controls: JSON.parse(window.__t.controls()),
        encodes: JSON.parse(window.__t.encodeList()),
        dataUrls: JSON.parse(window.__t.dataUrlList())
    })`);
    checks.push({
        name: 'a toBlob failure during fallback export is reported and leaves export available again',
        ok: /^Export failed:/.test(failedSave.status) &&
            failedSave.controls.kind === 'error' &&
            failedSave.controls.save === false && failedSave.controls.copy === false &&
            failedSave.encodes.length === 1 &&
            failedSave.encodes[0][0] === 'image/png' &&
            failedSave.dataUrls.length === 0,
        detail: JSON.stringify(failedSave)
    });

    await page.close();

    const race = await openInApp(browser, base);
    await race.evaluate(RENDER_WATCH);
    await loadAndWait(race, small);
    await setControl(race, 'f-brightness', 25);

    const pending = await race.evaluateJson(`(() => {
        window.__t.armSave();
        window.__t.armEncodes();
        window.__t.holdNextEncode();
        window.__t.pressSave();
        return JSON.stringify({
            controls: JSON.parse(window.__t.controls()),
            encodes: JSON.parse(window.__t.encodeList())
        });
    })()`);
    checks.push({
        name: 'a held treated export keeps Save and Copy disabled while pending',
        ok: pending.controls.save === true && pending.controls.copy === true &&
            pending.encodes.length === 1 &&
            pending.encodes[0][0] === 'image/png' &&
            pending.encodes[0][1] === null,
        detail: JSON.stringify(pending)
    });

    await loadAndWait(race, photo);
    const unblocked = await race.evaluateJson(`JSON.stringify({
        controls: JSON.parse(window.__t.controls())
    })`);
    checks.push({
        name: 'replacing the image while an export is held unblocks Save and Copy when the new image is ready',
        ok: unblocked.controls.save === false && unblocked.controls.copy === false &&
            unblocked.controls.status === 'Done',
        detail: JSON.stringify(unblocked)
    });

    const newSave = await race.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        const raw = JSON.parse(await window.__t.savedBytesBase64());
        const size = JSON.parse(await window.__t.savedSize());
        return JSON.stringify({
            raw: raw,
            size: size,
            status: document.getElementById('statustext').textContent
        });
    })()`);
    checks.push({
        name: 'the new image saves its own pixels while the old export callback is still held',
        ok: newSave.raw.ok === true && newSave.raw.type === 'image/png' &&
            String(newSave.raw.bytes || '').length > 0 &&
            newSave.size.ok === true &&
            newSave.size.width === photo.width && newSave.size.height === photo.height &&
            /^Exported .*\.png$/.test(newSave.status),
        detail: JSON.stringify({ type: newSave.raw.type, savedBytes: String(newSave.raw.bytes || '').length,
            size: [newSave.size.width, newSave.size.height],
            fixture: [photo.width, photo.height], status: newSave.status })
    });

    const released = await race.evaluateJson(`(async () => {
        window.__t.armSave();
        const statusBefore = document.getElementById('statustext').textContent;
        const released = await window.__t.releaseHeldEncode();
        await new Promise(resolve => setTimeout(resolve, 150));
        return JSON.stringify({
            released: released,
            statusBefore: statusBefore,
            status: document.getElementById('statustext').textContent,
            controls: JSON.parse(window.__t.controls()),
            savedCaptured: window.__t.savedCaptured(),
            saveClicks: window.__t.saveClicks(),
            encodes: JSON.parse(window.__t.encodeList()),
            dataUrls: JSON.parse(window.__t.dataUrlList())
        });
    })()`);
    checks.push({
        name: 'releasing the stale held export causes no download, status overwrite, or relock',
        ok: released.released === true &&
            released.status === released.statusBefore &&
            released.controls.save === false && released.controls.copy === false &&
            released.savedCaptured === false && released.saveClicks === 0 &&
            released.encodes.length === 0 && released.dataUrls.length === 0,
        detail: JSON.stringify(released)
    });

    await race.close();
    return { checks };
}
