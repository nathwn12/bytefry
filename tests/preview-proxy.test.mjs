import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { PROBE } from './lib/probe.mjs';
import { encodePng, patternPixel } from './fixtures/make-fixtures.mjs';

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

async function waitNextCycle(page, before) {
    await page.waitFor(`window.__watch.cycles > ${before}`, 60000);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
}

async function dispatchPair(page, id, value) {
    const before = await page.evaluate('window.__watch.cycles');
    await page.evaluate(`(() => {
        const control = document.getElementById(${JSON.stringify(id)});
        control.value = ${JSON.stringify(String(value))};
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await waitNextCycle(page, before);
}

function entryHash(entry) {
    return createHash('sha256').update(Buffer.from(entry.bytes || '', 'base64')).digest('hex');
}

async function fullHash(page) {
    return entryHash(await page.evaluateJson('window.__t.canvasPixelsBase64()'));
}

async function previewState(page) {
    return page.evaluateJson('window.__t.previewPixelsBase64()');
}

export const name = 'preview-proxy';

export async function run({ browser, base, fixtures, scratch }) {
    const checks = [];
    const small = fixtures[0];

    const widePath = join(scratch, 'fixtures', 'preview-1024x768.png');
    writeFileSync(widePath, encodePng(1024, 768, patternPixel(1024, 768)));
    const widePage = await openInApp(browser, base);
    await loadAndFinish(widePage, widePath, 'preview-1024x768.png');
    const widePreview = await previewState(widePage);
    checks.push({
        name: 'preview canvas is hidden at idle and its longest side stays within 800px on a 1024px source',
        ok: widePreview.hidden === true && Math.max(widePreview.width, widePreview.height) <= 800 &&
            widePreview.width === 800 && widePreview.height === 600,
        detail: JSON.stringify({ width: widePreview.width, height: widePreview.height, hidden: widePreview.hidden })
    });
    await widePage.close();

    const tinyPath = join(scratch, 'fixtures', 'preview-320x240.png');
    writeFileSync(tinyPath, encodePng(320, 240, patternPixel(320, 240)));
    const page = await openInApp(browser, base);
    await page.evaluate(RENDER_WATCH);
    await loadAndFinish(page, tinyPath, 'preview-320x240.png');

    await dispatchPair(page, 'f-brightness', '15');
    const fullBeforeDrag = await fullHash(page);
    const previewBeforeDrag = await previewState(page);

    const isolation = await page.evaluateJson(`(async () => {
        const slider = document.getElementById('f-brightness');
        const full = document.getElementById('canvas');
        const prev = document.getElementById('preview-canvas');
        function hashOf(canvas) {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            let h = 0x811c9dc5;
            for (let i = 0; i < data.length; i++) {
                h ^= data[i];
                h = Math.imul(h, 0x01000193) >>> 0;
            }
            return h.toString(16);
        }
        const fullBefore = hashOf(full);
        const prevBefore = hashOf(prev);
        const cyclesBefore = window.__watch ? window.__watch.cycles : -1;
        const started = performance.now();
        slider.value = '30';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        for (let i = 0; i < 240; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            if (!prev.hidden && hashOf(prev) !== prevBefore) {
                return JSON.stringify({
                    changed: true,
                    fullSame: hashOf(full) === fullBefore,
                    previewVisible: !prev.hidden,
                    status: document.getElementById('statustext').textContent,
                    frames: i,
                    elapsedMs: Math.round(performance.now() - started),
                    cyclesBefore: cyclesBefore
                });
            }
        }
        return JSON.stringify({
            changed: false,
            fullSame: hashOf(full) === fullBefore,
            previewVisible: !prev.hidden,
            status: document.getElementById('statustext').textContent,
            frames: 240,
            elapsedMs: Math.round(performance.now() - started),
            cyclesBefore: cyclesBefore
        });
    })()`);

    checks.push({
        name: 'preview isolation: after an input event the preview canvas changes within a frame-coalesced beat and no settle wait while the full canvas stays at its pre-drag hash',
        ok: isolation.changed === true && isolation.fullSame === true && isolation.previewVisible === true &&
            isolation.frames <= 6 && isolation.elapsedMs < 150 &&
            (previewBeforeDrag.bytes || '').length > 0,
        detail: JSON.stringify(isolation)
    });

    await page.evaluate(`(() => {
        document.getElementById('f-brightness').dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await waitNextCycle(page, isolation.cyclesBefore);
    const settledHash = await fullHash(page);
    checks.push({
        name: 'the change render runs after the drag and changes the full canvas from the pre-drag hash',
        ok: settledHash !== fullBeforeDrag,
        detail: JSON.stringify({ before: fullBeforeDrag, settled: settledHash })
    });

    const directBefore = await page.evaluate('window.__watch.cycles');
    await page.evaluate(`(() => {
        document.getElementById('f-brightness').dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await waitNextCycle(page, directBefore);
    const directHash = await fullHash(page);
    const afterSettlePreview = await previewState(page);
    const afterSettleControls = await page.evaluateJson('window.__t.controls()');
    checks.push({
        name: 'adjusted final after drag plus change byte-equals the direct full-pipeline render at the same values',
        ok: settledHash === directHash && afterSettlePreview.hidden === true && afterSettleControls.save === false,
        detail: JSON.stringify({ settled: settledHash, direct: directHash, previewHidden: afterSettlePreview.hidden, controls: afterSettleControls })
    });

    const pairBefore = await page.evaluate('window.__watch.cycles');
    await page.evaluate(`(() => {
        const slider = document.getElementById('f-contrast');
        for (const value of ['10', '20', '30']) {
            slider.value = value;
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return true;
    })()`);
    await waitNextCycle(page, pairBefore);
    await page.evaluate(`new Promise(resolve => setTimeout(resolve, 400))`);
    const pairCycles = await page.evaluate('window.__watch.cycles');
    const pairHash = await fullHash(page);
    const pairDirectBefore = await page.evaluate('window.__watch.cycles');
    await page.evaluate(`(() => {
        document.getElementById('f-contrast').dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await waitNextCycle(page, pairDirectBefore);
    const pairDirectHash = await fullHash(page);
    checks.push({
        name: 'rapid keyboard input plus change pairs coalesce to one final render with no double render',
        ok: pairCycles - pairBefore === 1 && pairHash === pairDirectHash,
        detail: JSON.stringify({ cycles: pairCycles - pairBefore, settled: pairHash, direct: pairDirectHash })
    });

    await page.evaluate(`(() => {
        const box = document.getElementById('unlock-bulges');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    await dispatchPair(page, 'global-str', '0.8');
    await dispatchPair(page, 'global-radius', '0.5');
    await page.evaluate(`document.getElementById('add-nub-btn').click()`);
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    const bulgeFullBefore = await fullHash(page);

    const bulgeIsolation = await page.evaluateJson(`(async () => {
        const nub = document.querySelector('.nub');
        const full = document.getElementById('canvas');
        const prev = document.getElementById('preview-canvas');
        function hashOf(canvas) {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            let h = 0x811c9dc5;
            for (let i = 0; i < data.length; i++) {
                h ^= data[i];
                h = Math.imul(h, 0x01000193) >>> 0;
            }
            return h.toString(16);
        }
        if (!nub || !prev) return JSON.stringify({ changed: false, fullSame: false, previewVisible: false, status: 'missing nub' });
        const rect = full.getBoundingClientRect();
        const startX = rect.left + rect.width / 2;
        const startY = rect.top + rect.height / 2;
        const moveX = rect.left + rect.width * 0.62;
        const fullBefore = hashOf(full);
        const prevBefore = hashOf(prev);
        nub.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 9, button: 0, bubbles: true, clientX: startX, clientY: startY }));
        nub.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, bubbles: true, clientX: moveX, clientY: startY }));
        for (let i = 0; i < 240; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            if (!prev.hidden && hashOf(prev) !== prevBefore) {
                return JSON.stringify({
                    changed: true,
                    fullSame: hashOf(full) === fullBefore,
                    previewVisible: !prev.hidden,
                    status: document.getElementById('statustext').textContent,
                    frames: i
                });
            }
        }
        return JSON.stringify({
            changed: false,
            fullSame: hashOf(full) === fullBefore,
            previewVisible: !prev.hidden,
            status: document.getElementById('statustext').textContent,
            frames: 240
        });
    })()`);

    checks.push({
        name: 'bulge drag preview: pointermove changes the preview canvas while the full canvas stays unchanged',
        ok: bulgeIsolation.changed === true && bulgeIsolation.fullSame === true && bulgeIsolation.previewVisible === true,
        detail: JSON.stringify(bulgeIsolation)
    });

    const bulgeUpBefore = await page.evaluate('window.__watch.cycles');
    await page.evaluate(`(() => {
        const nub = document.querySelector('.nub');
        const canvas = document.getElementById('canvas');
        const rect = canvas.getBoundingClientRect();
        nub.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, bubbles: true, clientX: rect.left + rect.width * 0.62, clientY: rect.top + rect.height / 2 }));
        return true;
    })()`);
    await waitNextCycle(page, bulgeUpBefore);
    const bulgeFullAfter = await fullHash(page);
    checks.push({
        name: 'bulge pointerup renders the full canvas at the moved point',
        ok: bulgeFullAfter !== bulgeFullBefore,
        detail: JSON.stringify({ before: bulgeFullBefore, after: bulgeFullAfter })
    });

    const blocked = await page.evaluateJson(`(() => {
        window.__t.armEncodes();
        const slider = document.getElementById('f-brightness');
        slider.value = '10';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const lockedAfterInput = document.getElementById('dl-btn').disabled;
        window.__t.pressSave();
        return JSON.stringify({
            encodes: JSON.parse(window.__t.encodeList()),
            status: document.getElementById('statustext').textContent,
            lockedAfterInput: lockedAfterInput,
            cyclesBefore: window.__watch.cycles
        });
    })()`);
    checks.push({
        name: 'same-task input then Ctrl+S encodes nothing and reports the preview lock',
        ok: blocked.encodes.length === 0 && blocked.lockedAfterInput === true &&
            /still a preview/.test(blocked.status),
        detail: JSON.stringify(blocked)
    });

    await page.evaluate(`(() => {
        document.getElementById('f-brightness').dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    })()`);
    await waitNextCycle(page, blocked.cyclesBefore);
    await page.evaluate('window.__t.armSave()');
    await page.evaluate('window.__t.pressSave()');
    const settledSaved = await page.evaluateJson('window.__t.savedPixelsBase64()');
    const settledCanvas = await page.evaluateJson('window.__t.canvasPixelsBase64()');
    checks.push({
        name: 'after the change render Save exports the latest amount',
        ok: settledSaved.ok === true && settledSaved.width === settledCanvas.width &&
            settledSaved.height === settledCanvas.height && entryHash(settledSaved) === entryHash(settledCanvas),
        detail: JSON.stringify({ saved: entryHash(settledSaved), canvas: entryHash(settledCanvas) })
    });

    const brokenPath = join(scratch, 'fixtures', 'broken-preview.png');
    writeFileSync(brokenPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
    const brokenB64 = readFileSync(brokenPath).toString('base64');
    const duringPreview = await page.evaluateJson(`(() => {
        const slider = document.getElementById('f-brightness');
        slider.value = '20';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const locked = document.getElementById('dl-btn').disabled;
        window.__t.dropBase64(${JSON.stringify(brokenB64)}, 'broken-preview.png', 'image/png');
        return JSON.stringify({ locked: locked });
    })()`);
    await page.waitFor('document.getElementById("statustext").getAttribute("data-kind") === "error"', 30000);
    const recovered = await page.evaluateJson(`(() => {
        window.__t.armEncodes();
        window.__t.pressSave();
        return JSON.stringify({
            previewHidden: document.getElementById('preview-canvas').hidden,
            encodes: JSON.parse(window.__t.encodeList()).length,
            status: document.getElementById('statustext').textContent
        });
    })()`);
    checks.push({
        name: 'failed load started during a preview clears the preview lock and restores the previous export',
        ok: duringPreview.locked === true && recovered.previewHidden === true &&
            recovered.encodes === 1 && !/still a preview/.test(recovered.status),
        detail: JSON.stringify({ duringPreview: duringPreview, recovered: recovered })
    });
    await page.close();

    const hostPage = await openInApp(browser, base);
    await loadAndFinish(hostPage, small.path, small.name);
    await hostPage.evaluate(RENDER_WATCH);
    await hostPage.evaluate(`(() => {
        window.__hostSaved = null;
        window.fryerHost = {
            available: true,
            version: 1,
            saveImage: function (args) { window.__hostSaved = args; return Promise.resolve({ path: 'C:\\\\out\\\\' + args.suggestedName }); }
        };
        return true;
    })()`);

    async function hostSave() {
        let lastClickInfo = null;
        for (let attempt = 0; attempt < 12; attempt++) {
            await hostPage.waitFor('document.getElementById("statustext").textContent === "Done" && document.getElementById("dl-btn").disabled === false', 30000);
            lastClickInfo = await hostPage.evaluateJson(`(() => { window.__hostSaved = null; const btn = document.getElementById('dl-btn'); const before = { disabled: btn.disabled, status: document.getElementById('statustext').textContent }; btn.click(); const after = { status: document.getElementById('statustext').textContent, saved: window.__hostSaved ? String(window.__hostSaved.suggestedName || '') : null }; return JSON.stringify({ before: before, after: after }); })()`);
            try {
                await hostPage.waitFor('window.__hostSaved !== null', 2000);
                break;
            } catch (error) {
                if (attempt === 11) {
                    const info = await hostPage.evaluateJson(`JSON.stringify({ status: document.getElementById('statustext').textContent, kind: document.getElementById('statustext').getAttribute('data-kind'), controls: JSON.parse(window.__t.controls()), previewHidden: document.getElementById('preview-canvas').hidden, saveDisabled: document.getElementById('dl-btn').disabled, cycles: window.__watch ? window.__watch.cycles : -1, brightness: document.getElementById('f-brightness').value })`);
                    throw new Error('host save exhausted ' + JSON.stringify(info) + ' click ' + JSON.stringify(lastClickInfo));
                }
            }
        }
        return hostPage.evaluateJson(`(() => {
            const saved = window.__hostSaved || {};
            const comma = (saved.dataUrl || '').indexOf(',');
            return JSON.stringify({
                mime: saved.mime || '',
                suggestedName: saved.suggestedName || '',
                title: saved.title || '',
                body: comma >= 0 ? saved.dataUrl.slice(comma + 1) : saved.dataUrl || ''
            });
        })()`);
    }

    const untouchedSave = await hostSave();
    const untouchedBytes = Buffer.from(untouchedSave.body || '', 'base64');
    checks.push({
        name: 'rename: the untouched passthrough save suggests a bytefry_ name with the Save image title and the original bytes',
        ok: /^bytefry_\d+\.png$/.test(untouchedSave.suggestedName) && untouchedSave.title === 'Save image' &&
            untouchedSave.mime === 'image/png' && untouchedBytes.equals(readFileSync(small.path)),
        detail: JSON.stringify({ suggestedName: untouchedSave.suggestedName, title: untouchedSave.title, mime: untouchedSave.mime, savedBytes: untouchedBytes.length, sourceBytes: readFileSync(small.path).length })
    });

    await dispatchPair(hostPage, 'f-brightness', '10');
    const adjustedSave = await hostSave();
    checks.push({
        name: 'rename: the adjusted save also suggests a bytefry_ name',
        ok: /^bytefry_\d+/.test(adjustedSave.suggestedName) && adjustedSave.title === 'Save image',
        detail: JSON.stringify({ suggestedName: adjustedSave.suggestedName, title: adjustedSave.title, mime: adjustedSave.mime })
    });
    await hostPage.close();

    return { checks };
}