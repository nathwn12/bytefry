import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROBE } from './lib/probe.mjs';

function attr(tag, name) {
    const match = String(tag || '').match(new RegExp('\\s' + name + '="([^"]*)"'));
    return match ? match[1] : null;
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

export const name = 'neutral-markup';

export async function run({ browser, base, fixtures, appDir }) {
    const checks = [];
    const html = readFileSync(join(appDir, 'index.html'), 'utf8');

    const rangeTags = [...html.matchAll(/<input\b[^>]*\btype="range"[^>]*>/g)].map(match => match[0]);
    const sliderValues = Object.fromEntries(rangeTags.map(tag => [attr(tag, 'id'), attr(tag, 'value')]));
    const expected = {
        'f-brightness': '0',
        'f-contrast': '0',
        'f-sharpen': '0',
        'f-saturation': '0',
        'f-noise': '0',
        'jpeg_times': '0',
        'jpeg_quality': '1.0',
        'global-str': '0',
        'global-radius': '0'
    };
    const mismatches = Object.entries(expected)
        .filter(([id, value]) => sliderValues[id] !== value)
        .map(([id, value]) => `${id} expected ${value} got ${sliderValues[id]}`);
    const extra = Object.keys(sliderValues).filter(id => !(id in expected));
    checks.push({
        name: 'every slider starts at its identity value',
        ok: mismatches.length === 0 && extra.length === 0,
        detail: JSON.stringify({ sliderValues, mismatches, extra })
    });

    const jpegBeforeTag = html.match(/<input\b[^>]*\bid="jpeg-before"[^>]*>/)?.[0] || '';
    const jpegAfterTag = html.match(/<input\b[^>]*\bid="jpeg-after"[^>]*>/)?.[0] || '';
    checks.push({
        name: 'both crush passes start off with zero repetitions',
        ok: jpegBeforeTag !== '' && !/\bchecked\b/.test(jpegBeforeTag) &&
            jpegAfterTag !== '' && !/\bchecked\b/.test(jpegAfterTag) &&
            sliderValues.jpeg_times === '0',
        detail: JSON.stringify({ jpegBeforeTag, jpegAfterTag, times: sliderValues.jpeg_times })
    });

    const qualityTag = rangeTags.find(tag => attr(tag, 'id') === 'jpeg_quality') || '';
    checks.push({
        name: 'the quality slider starts at its maximum of 1.0',
        ok: attr(qualityTag, 'min') === '0' && attr(qualityTag, 'max') === '1.0' &&
            attr(qualityTag, 'value') === '1.0',
        detail: qualityTag
    });

    const selectMatch = html.match(/<select\b[^>]*\bid="save-format"[^>]*>([\s\S]*?)<\/select>/);
    const optionTags = selectMatch
        ? [...selectMatch[1].matchAll(/<option\b[^>]*>/g)].map(match => match[0])
        : [];
    const pngOption = optionTags.find(tag => attr(tag, 'value') === 'png') || '';
    const jpegOption = optionTags.find(tag => attr(tag, 'value') === 'jpeg') || '';
    checks.push({
        name: 'PNG is the preselected save format',
        ok: pngOption !== '' && /\bselected\b/.test(pngOption) &&
            jpegOption !== '' && !/\bselected\b/.test(jpegOption),
        detail: JSON.stringify({ pngOption, jpegOption })
    });

    const photo = fixtures[1];
    const page = await openInApp(browser, base);
    await page.evaluate(`window.__t.beginLoad(${JSON.stringify(photo.name)})`);
    await realDrag(page, await stagePoint(page), photo.path);
    await page.evaluate('window.__t.ready(120000)');
    await page.waitFor('document.getElementById("statustext").textContent === "Done"', 60000);

    const loaded = await page.evaluateJson(`JSON.stringify({
        width: document.getElementById('canvas').width,
        height: document.getElementById('canvas').height,
        meta: document.getElementById('image-meta').textContent
    })`);
    checks.push({
        name: 'a fixture wider than 800px keeps its natural size on the canvas',
        ok: photo.width > 800 && loaded.width === photo.width && loaded.height === photo.height,
        detail: JSON.stringify({ fixture: { width: photo.width, height: photo.height }, loaded })
    });

    const saved = await page.evaluateJson(`(async () => {
        window.__t.armSave();
        window.__t.pressSave();
        return await window.__t.savedSize();
    })()`);
    checks.push({
        name: 'that fixture keeps its natural size in the saved PNG',
        ok: saved.ok === true && saved.type === 'image/png' &&
            saved.width === photo.width && saved.height === photo.height,
        detail: JSON.stringify({ fixture: { width: photo.width, height: photo.height }, saved })
    });

    await page.close();
    return { checks };
}