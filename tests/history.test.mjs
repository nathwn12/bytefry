/*
 * Settled-settings history: undo, redo, reset.
 *
 * A snapshot is recorded when a render settles with different settings, so
 * a slider drag (preview ticks, one settle) is one history entry. Undo and
 * redo re-apply a snapshot and re-render; a newly settled change clears the
 * redo stack; reset pushes the pre-reset settings first, so Undo restores
 * them. The stack is capped, and a new image starts with an empty history.
 *
 * Nothing here measures wall-clock: every observation is a control value,
 * a button state, a status line or a canvas digest after a settled render.
 *
 * The last checks cover the cancel wording: after Esc cancels a render,
 * Ctrl+S must refuse with render-again guidance (the image is loaded), not
 * with "open an image first".
 */
import { PROBE } from './lib/probe.mjs';

async function openInApp(browser, base) {
    const page = await browser.openPage(`${base}/current/index.html`);
    await page.waitFor('document.readyState === "complete"');
    await page.evaluate(PROBE);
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

async function settle(page, action) {
    await page.evaluate('window.__t.beginLoad("settle")');
    await page.evaluate(action);
    await page.evaluate('window.__t.ready(120000)');
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
}

function readState(page) {
    return page.evaluateJson(`JSON.stringify({
        brightness: document.getElementById('f-brightness').value,
        contrast: document.getElementById('f-contrast').value,
        jpegBefore: document.getElementById('jpeg-before').checked,
        jpegAfter: document.getElementById('jpeg-after').checked,
        jpegTimes: document.getElementById('jpeg_times').value,
        jpegQuality: document.getElementById('jpeg_quality').value,
        undoDisabled: document.getElementById('undo-btn').disabled,
        redoDisabled: document.getElementById('redo-btn').disabled,
        resetDisabled: document.getElementById('reset-btn').disabled,
        status: document.getElementById('statustext').textContent
    })`);
}

const CLICK = id => `(() => { document.getElementById('${id}').click(); return true; })()`;
const SET_SLIDER = (id, value) => `(() => {
    const input = document.getElementById('${id}');
    input.value = '${value}';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
})()`;
const KEY = (key, mods) => `(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', {
        key: '${key}', bubbles: true, cancelable: true, ${mods}}));
    return true;
})()`;

export const name = 'history';

export async function run({ browser, base, fixtures }) {
    const checks = [];
    const small = fixtures[0];

    const page = await openInApp(browser, base);
    await page.evaluate(`window.__t.beginLoad(${JSON.stringify(small.name)})`);
    await realDrag(page, await stagePoint(page), small.path);
    await page.evaluate('window.__t.ready(120000)');
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    const neutralDigest = await page.evaluate('window.__t.digest()');

    const initial = await readState(page);
    checks.push({
        name: 'a fresh load has empty undo and redo stacks and an enabled reset',
        ok: initial.undoDisabled === true && initial.redoDisabled === true &&
            initial.resetDisabled === false && initial.brightness === '0',
        detail: JSON.stringify(initial)
    });

    await settle(page, SET_SLIDER('f-brightness', '10'));
    const digest10 = await page.evaluate('window.__t.digest()');
    const afterFirst = await readState(page);
    checks.push({
        name: 'the first settled change enables undo and leaves redo disabled',
        ok: afterFirst.undoDisabled === false && afterFirst.redoDisabled === true &&
            afterFirst.brightness === '10',
        detail: JSON.stringify(afterFirst)
    });

    await settle(page, SET_SLIDER('f-brightness', '20'));
    const digest20 = await page.evaluate('window.__t.digest()');
    await settle(page, SET_SLIDER('f-contrast', '10'));
    await page.evaluate('window.__t.digest()');

    await settle(page, CLICK('undo-btn'));
    const undone = await readState(page);
    const undoneDigest = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'undo restores the previous settled settings and enables redo',
        ok: undone.brightness === '20' && undone.contrast === '0' &&
            undone.redoDisabled === false && undoneDigest === digest20,
        detail: JSON.stringify({ undone, sameDigest: undoneDigest === digest20 })
    });

    await settle(page, CLICK('undo-btn'));
    const undoneTwice = await readState(page);
    const undoneTwiceDigest = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'a second undo returns to the first settled change',
        ok: undoneTwice.brightness === '10' && undoneTwiceDigest === digest10,
        detail: JSON.stringify({ undoneTwice, sameDigest: undoneTwiceDigest === digest10 })
    });

    await settle(page, KEY('Z', 'ctrlKey: true, shiftKey: true'));
    const redone = await readState(page);
    const redoneDigest = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'Ctrl+Shift+Z redoes the undone change',
        ok: redone.brightness === '20' && redoneDigest === digest20,
        detail: JSON.stringify({ redone, sameDigest: redoneDigest === digest20 })
    });

    await settle(page, KEY('z', 'ctrlKey: true'));
    const keyboardUndone = await readState(page);
    await settle(page, KEY('y', 'ctrlKey: true'));
    const keyboardRedone = await readState(page);
    checks.push({
        name: 'Ctrl+Z undoes and Ctrl+Y redoes',
        ok: keyboardUndone.brightness === '10' && keyboardRedone.brightness === '20',
        detail: JSON.stringify({ keyboardUndone: keyboardUndone.brightness, keyboardRedone: keyboardRedone.brightness })
    });

    await settle(page, CLICK('undo-btn'));
    await settle(page, SET_SLIDER('f-brightness', '15'));
    const diverging = await readState(page);
    checks.push({
        name: 'a new settled change after undo clears the redo stack',
        ok: diverging.brightness === '15' && diverging.redoDisabled === true &&
            diverging.undoDisabled === false,
        detail: JSON.stringify(diverging)
    });

    await settle(page, `(() => {
        const input = document.getElementById('f-brightness');
        for (const value of ['16', '17', '18']) {
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return true;
    })()`);
    const afterDrag = await readState(page);
    await settle(page, CLICK('undo-btn'));
    const dragUndone = await readState(page);
    checks.push({
        name: 'drag ticks settle into one history entry, undone in one step',
        ok: afterDrag.brightness === '18' && dragUndone.brightness === '15',
        detail: JSON.stringify({ afterDrag: afterDrag.brightness, dragUndone: dragUndone.brightness })
    });
    await settle(page, CLICK('redo-btn'));
    const dragRedone = await readState(page);
    const digest18 = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'redo reapplies the settled drag result',
        ok: dragRedone.brightness === '18',
        detail: JSON.stringify(dragRedone)
    });

    await settle(page, CLICK('reset-btn'));
    const reset = await readState(page);
    const resetDigest = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'reset restores neutral defaults and re-renders the loaded image',
        ok: reset.brightness === '0' && reset.contrast === '0' &&
            reset.jpegBefore === false && reset.jpegAfter === false &&
            reset.jpegTimes === '0' && reset.jpegQuality === '1' &&
            resetDigest === neutralDigest,
        detail: JSON.stringify({ reset, sameDigest: resetDigest === neutralDigest })
    });

    await settle(page, CLICK('undo-btn'));
    const resetUndone = await readState(page);
    const resetUndoneDigest = await page.evaluate('window.__t.digest()');
    checks.push({
        name: 'undo after reset restores the pre-reset settings',
        ok: resetUndone.brightness === '18' && resetUndoneDigest === digest18,
        detail: JSON.stringify({ resetUndone, sameDigest: resetUndoneDigest === digest18 })
    });

    /* Esc in the same task that starts a long render: the cancel lands
     * while the job is at its first await, deterministically mid-render. */
    await page.evaluate(`(() => {
        document.getElementById('jpeg-before').checked = true;
        const times = document.getElementById('jpeg_times');
        times.value = '30';
        times.dispatchEvent(new Event('change', { bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return true;
    })()`);
    await page.waitFor(
        'document.getElementById("statustext").textContent.startsWith("Rendering cancelled")', 30000);
    const cancelled = await readState(page);
    checks.push({
        name: 'Esc mid-render shows the cancelled guidance for a loaded image',
        ok: cancelled.status === 'Rendering cancelled. Change a setting to render again.',
        detail: JSON.stringify(cancelled)
    });

    /* The cancelled guidance is set synchronously; wait for the aborted
     * job to settle (busy cleared) before probing the export lock. */
    await page.waitFor('document.getElementById("progress").hidden === true', 30000);
    const refused = await page.evaluateJson(`(() => {
        window.__t.pressSave();
        return JSON.stringify({ status: document.getElementById('statustext').textContent });
    })()`);
    checks.push({
        name: 'Ctrl+S after a cancel refuses with render-again guidance, not open-first',
        ok: refused.status === 'Nothing to export yet. Change a setting to render again.',
        detail: JSON.stringify(refused)
    });

    await page.close();

    /* The cap, on a fresh page so its history is its own. */
    const capPage = await openInApp(browser, base);
    await capPage.evaluate(`window.__t.beginLoad(${JSON.stringify(small.name)})`);
    await realDrag(capPage, await stagePoint(capPage), small.path);
    await capPage.evaluate('window.__t.ready(120000)');
    await capPage.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);
    for (let i = 1; i <= 22; i++) {
        await settle(capPage, SET_SLIDER('f-brightness', String(5 + (i % 6) * 5)));
    }
    let depth = 0;
    for (let steps = 0; steps < 30; steps++) {
        const state = await readState(capPage);
        if (state.undoDisabled) break;
        await settle(capPage, CLICK('undo-btn'));
        depth += 1;
    }
    const exhausted = await readState(capPage);
    checks.push({
        name: 'the undo stack is capped at 20 entries',
        ok: depth === 20 && exhausted.undoDisabled === true,
        detail: JSON.stringify({ depth, exhausted })
    });
    await capPage.close();
    return { checks };
}
