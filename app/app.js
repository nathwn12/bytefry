'use strict';
/*
 * Meme Deep Fryer — desktop workbench.
 *
 * The processing pipeline is ported from efskap/deepfriedmemes.com
 * (https://github.com/efskap/deepfriedmemes.com), Copyright (C) Dima and
 * contributors, GNU General Public License version 3 only (GPL-3.0-only: the
 * upstream grant names no later version).
 *
 * See ATTRIBUTION.md and LICENSE in this folder.
 */

(function () {
    'use strict';

    var MAX_CANVAS_PIXELS = 16777216;
    var NUB_CENTRE_OFFSET = 4;
    var KEY_RENDER_DELAY = 320;
    var PREVIEW_MAX_EDGE = 800;
    var SETTLE_DELAY_MS = 150;
    var HISTORY_CAP = 20;

    var ABORTED = { aborted: true };


    function byId(id) {
        return document.getElementById(id);
    }

    var el = {
        stage: byId('stage'),
        area: byId('stage-area'),
        frame: byId('frame'),
        canvas: byId('canvas'),
        preview: byId('preview-canvas'),
        nubs: byId('nubs'),
        empty: byId('stage-empty'),
        progress: byId('progress'),
        cancelBtn: byId('cancel-btn'),
        openBtn: byId('open-btn'),
        undoBtn: byId('undo-btn'),
        redoBtn: byId('redo-btn'),
        resetBtn: byId('reset-btn'),
        copyBtn: byId('copy-btn'),
        saveBtn: byId('dl-btn'),
        aboutBtn: byId('about-btn'),
        about: byId('about'),
        aboutClose: byId('about-close'),
        status: byId('statustext'),
        step: byId('status-step'),
        meta: byId('image-meta'),
        fileInput: byId('imageLoader'),
        unlock: byId('unlock-bulges'),
        bulgeOpts: byId('bulge_opts'),
        addNub: byId('add-nub-btn'),
        strength: byId('global-str'),
        radius: byId('global-radius'),
        jpegBefore: byId('jpeg-before'),
        jpegAfter: byId('jpeg-after'),
        jpegOpts: byId('jpeg_opts'),
        jpegTimes: byId('jpeg_times'),
        jpegQuality: byId('jpeg_quality')
    };

    var ctx = el.canvas.getContext('2d');
    var previewCtx = el.preview ? el.preview.getContext('2d') : null;
    var filterInputs = Array.prototype.slice.call(
        document.querySelectorAll('#Filters input[data-filter]'));
    var allRangeInputs = Array.prototype.slice.call(
        document.querySelectorAll('input[type="range"]'));

    var values = {};

    var state = {
        image: null,
        cam: null,
        nubs: [],
        loaded: false,
        loading: false,
        loadToken: 0,
        hasRendered: false,
        previewing: false,
        previewPending: false,
        rendering: false,
        pending: false,
        token: 0,
        sourceName: '',
        sourceBytes: null,
        sourceMime: '',
        sourceExt: '',
        adoptToken: 0,
        previewCam: null,
        previewDirty: false,
        previewToken: 0,
        exporting: false,
        exportGen: 0
    };

    var pendingSource = null;

    var MIME_FOR_EXT = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
        gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
        tif: 'image/tiff', tiff: 'image/tiff'
    };
    var EXT_FOR_MIME = {
        'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
        'image/webp': '.webp', 'image/avif': '.avif', 'image/bmp': '.bmp',
        'image/tiff': '.tiff', 'image/x-icon': '.ico'
    };

    function extOfName(name) {
        var match = /\.([a-z0-9]+)$/i.exec(name || '');
        return match ? '.' + match[1].toLowerCase() : '';
    }

    function sniffMime(bytes) {
        if (!bytes || bytes.length < 12) return '';
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
        if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
        if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0) ||
            (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42)) return 'image/tiff';
        if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
            var brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
            if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'msf1') return 'image/avif';
        }
        return '';
    }

    function commitSource(pending) {
        state.sourceBytes = pending.bytes;
        var sniffed = sniffMime(pending.bytes);
        var explicit = pending.mime && pending.mime.toLowerCase() !== 'application/octet-stream'
            ? pending.mime.toLowerCase() : '';
        var nameExt = extOfName(pending.name);
        var nameMime = MIME_FOR_EXT[nameExt.slice(1)] || '';
        if (sniffed) {
            state.sourceMime = sniffed;
            state.sourceExt = (nameMime === sniffed && nameExt)
                ? nameExt : (EXT_FOR_MIME[sniffed] || nameExt || '');
        } else {
            state.sourceMime = explicit || nameMime;
            state.sourceExt = nameExt || EXT_FOR_MIME[state.sourceMime] || '';
        }
    }

    function offerSource(bytes, mime, name, token) {
        if (token !== state.loadToken || !bytes) return;
        pendingSource = { bytes: bytes, mime: mime || '', name: name || '', token: token };
        if (state.adoptToken === token) commitSource(pendingSource);
    }

    function bytesFromDataUrl(dataUrl) {
        var comma = dataUrl.indexOf(',');
        if (comma < 0) return null;
        var head = dataUrl.slice(0, comma);
        if (/;base64/i.test(head)) {
            var binary = atob(dataUrl.slice(comma + 1));
            var bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
        }
        return new TextEncoder().encode(decodeURIComponent(dataUrl.slice(comma + 1)));
    }

    function mimeFromDataUrl(dataUrl) {
        var match = /^data:([^;,]*)/i.exec(dataUrl || '');
        return match ? match[1].toLowerCase() : '';
    }

    function dataUrlFromBytes(bytes, mime) {
        var binary = '';
        var step = 0x8000;
        for (var i = 0; i < bytes.length; i += step) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
        }
        return 'data:' + mime + ';base64,' + btoa(binary);
    }


    function setStatus(text, kind) {
        if (el.status.textContent !== text) {
            el.status.textContent = text;
            setStep('');
        }

        if (kind) el.status.setAttribute('data-kind', kind);
        else el.status.removeAttribute('data-kind');
    }

    function setStep(text) {
        if (el.step) el.step.textContent = text;
    }

    function setBusy(busy) {
        el.progress.hidden = !busy;
        if (el.cancelBtn) el.cancelBtn.hidden = !busy;
        el.frame.classList.toggle('busy', busy);
        el.stage.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    function messageOf(err) {
        if (!err) return 'unknown error';
        return err.message || String(err);
    }

    function canvasIsFinal() {
        return state.loaded && state.hasRendered && !state.loading &&
            !state.rendering && !state.previewing && !state.exporting;
    }

    function syncExportState() {
        var allowed = canvasIsFinal();
        el.saveBtn.disabled = !allowed;
        el.copyBtn.disabled = !allowed;
    }

    function invalidateExport() {
        state.exportGen += 1;
        state.exporting = false;
        syncExportState();
    }

    function exportIsCurrent(gen, loadToken) {
        return state.exporting && state.exportGen === gen &&
            state.loadToken === loadToken;
    }

    function requireFinalCanvas() {
        if (state.loading) {
            setStatus('Still loading that image — try again in a moment.');
            return false;
        }
        if (state.rendering) {
            setStatus('Still rendering — try again in a moment.');
            return false;
        }
        if (state.previewing) {
            setStatus('Finish the bulge point first — that is still a preview.');
            return false;
        }
        if (!state.hasRendered) {
            setStatus(state.loaded
                ? 'Nothing to export yet. Change a setting to render again.'
                : 'Nothing to export yet. Open an image first.');
            return false;
        }
        return true;
    }


    function syncOutput(input) {
        var out = document.querySelector('output[for="' + input.id + '"]');
        if (out) out.textContent = input.value;

        var min = parseFloat(input.min);
        var max = parseFloat(input.max);
        var value = parseFloat(input.value);
        var pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
        input.style.setProperty('--fill', pct.toFixed(2) + '%');
    }

    function syncAllOutputs() {
        allRangeInputs.forEach(syncOutput);
    }

    function setControlsEnabled(on) {
        filterInputs.forEach(function (input) { input.disabled = !on; });
        el.jpegBefore.disabled = !on;
        el.jpegAfter.disabled = !on;
        el.unlock.disabled = !on;
        syncPanels();
    }

    function syncPanels() {
        var bulgeOn = el.unlock.checked && state.loaded;
        var crushOn = state.loaded && (el.jpegBefore.checked || el.jpegAfter.checked);

        el.bulgeOpts.hidden = !el.unlock.checked;
        el.jpegOpts.hidden = !(el.jpegBefore.checked || el.jpegAfter.checked);
        el.nubs.hidden = !bulgeOn;
        el.strength.disabled = !bulgeOn;
        el.radius.disabled = !bulgeOn;
        el.addNub.disabled = !bulgeOn;
        el.jpegTimes.disabled = !crushOn;
        el.jpegQuality.disabled = !crushOn;
    }


    function hostBridge() {
        var host = window.fryerHost;
        if (!host || !host.available) return null;
        return host;
    }

    function syncHostUi() {
        el.copyBtn.hidden = !hostBridge();
    }

    function clearHostSource() {
        var host = hostBridge();
        if (!host || typeof host.clearSource !== 'function') return;
        try {
            var result = host.clearSource({});
            if (result && typeof result.catch === 'function') {
                result.catch(function () { });
            }
        } catch (ignored) { }
    }


    var fxCanvas = null;
    var fxBroken = false;

    function getFxCanvas() {
        if (fxBroken) return null;
        if (fxCanvas) return fxCanvas;

        try {
            if (typeof fx === 'undefined' || typeof fx.canvas !== 'function') {
                throw new Error('glfx.js is not loaded');
            }
            fxCanvas = fx.canvas();
        } catch (err) {
            fxBroken = true;
            disableBulge(err);
            return null;
        }
        return fxCanvas;
    }

    function disableBulge(err) {
        el.unlock.checked = false;
        el.unlock.disabled = true;
        syncPanels();
        setStatus('Bulge needs WebGL, which is unavailable here. Bulge is off; other filters still work.', 'error');
        if (window.console) console.warn('bulge disabled:', err);
    }

    function bulgeSnapshot() {
        return {
            enabled: !!(el.unlock && el.unlock.checked),
            strength: parseFloat(el.strength.value),
            radiusFraction: parseFloat(el.radius.value),
            nubs: state.nubs.map(function (nub) { return { x: nub.x, y: nub.y }; })
        };
    }

    function bulge(snapshot, targetCanvas, targetCtx, scaleX, scaleY) {
        var snap = snapshot || bulgeSnapshot();
        if (!snap.enabled || !snap.nubs.length) return;

        var canvasFx = getFxCanvas();
        if (!canvasFx) return;

        var target = targetCanvas || el.canvas;
        var targetContext = targetCtx || ctx;
        var sx = scaleX || 1;
        var sy = scaleY || sx;
        var strength = snap.strength;
        var radius = snap.radiusFraction *
            (target.width + target.height) / 2;

        var texture = null;
        try {
            texture = canvasFx.texture(target);
            var out = canvasFx.draw(texture);
            for (var i = 0; i < snap.nubs.length; i++) {
                var nub = snap.nubs[i];
                out = out.bulgePinch(
                    (nub.x - NUB_CENTRE_OFFSET) * sx,
                    (nub.y - NUB_CENTRE_OFFSET) * sy,
                    radius,
                    strength);
            }
            out.update();
            targetContext.clearRect(0, 0, target.width, target.height);
            targetContext.drawImage(canvasFx, 0, 0);
        } catch (err) {
            fxBroken = true;
            disableBulge(err);
        } finally {
            if (texture && typeof texture.destroy === 'function') {
                try { texture.destroy(); } catch (ignored) {   }
            }
        }
    }

    var previewFrameId = 0;
    var settleTimer = 0;
    var previewSeq = 0;
    var coveredSeq = 0;
    var queuedPreviewSeq = 0;
    var previewRendering = false;
    var previewAgain = false;
    var previewInitWaits = 0;

    function previewDimensions() {
        if (!el.canvas.width || !el.canvas.height) return null;
        var scale = Math.min(1,
            PREVIEW_MAX_EDGE / Math.max(el.canvas.width, el.canvas.height));
        return {
            width: Math.max(1, Math.round(el.canvas.width * scale)),
            height: Math.max(1, Math.round(el.canvas.height * scale))
        };
    }

    function syncPreviewSize() {
        if (!el.preview) return null;
        var dims = previewDimensions();
        if (!dims) return null;
        if (el.preview.width !== dims.width || el.preview.height !== dims.height) {
            el.preview.width = dims.width;
            el.preview.height = dims.height;
            el.preview.removeAttribute('data-caman-id');
            state.previewCam = null;
            previewInitWaits = 0;
        }
        return dims;
    }

    function createPreviewCam() {
        if (state.previewCam) return state.previewCam;
        if (!el.preview || typeof Caman !== 'function') return null;
        try {
            state.previewCam = Caman(el.preview, function () { });
        } catch (ignored) {
            state.previewCam = null;
        }
        return state.previewCam;
    }

    function hidePreview() {
        state.previewToken += 1;
        state.previewDirty = false;
        previewAgain = false;
        if (el.preview) el.preview.hidden = true;
    }

    function showPreview(token) {
        if (token !== state.previewToken || !el.preview) return;
        el.preview.hidden = false;
        state.previewing = true;
        state.previewDirty = true;
        syncExportState();
        if (!el.status.getAttribute('data-kind') && el.status.textContent !== 'Preview') {
            setStatus('Preview');
        }
    }

    function renderPreview() {
        if (!state.loaded || !state.image || !el.preview || !previewCtx) return;
        if (queuedPreviewSeq <= coveredSeq) return;
        if (state.rendering) {
            state.previewPending = true;
            return;
        }
        if (previewRendering) {
            previewAgain = true;
            return;
        }
        var dims = syncPreviewSize();
        if (!dims) return;
        var token = ++state.previewToken;
        var scaleX = dims.width / el.canvas.width;
        var scaleY = dims.height / el.canvas.height;
        previewCtx.clearRect(0, 0, dims.width, dims.height);
        previewCtx.drawImage(state.image, 0, 0, dims.width, dims.height);
        bulge(bulgeSnapshot(), el.preview, previewCtx, scaleX, scaleY);
        var cam = createPreviewCam();
        if (!cam) {
            showPreview(token);
            return;
        }
        if (!cam.initializedPixelData) {
            previewInitWaits += 1;
            if (previewInitWaits <= 30) {
                requestPreviewRender();
                return;
            }
            showPreview(token);
            return;
        }
        previewInitWaits = 0;
        if (typeof cam.reloadCanvasData === 'function') cam.reloadCanvasData();
        var anyFilter = false;
        filterInputs.forEach(function (input) {
            var amount = parseFloat(input.value);
            if (amount !== 0) {
                anyFilter = true;
                cam[input.dataset.filter](amount);
            }
        });
        if (!anyFilter) {
            showPreview(token);
            return;
        }
        previewRendering = true;
        cam.render(function () {
            previewRendering = false;
            showPreview(token);
            if (previewAgain) {
                previewAgain = false;
                requestPreviewRender();
            }
        });
    }

    function requestPreviewRender() {
        if (previewFrameId) return;
        previewFrameId = window.requestAnimationFrame(function () {
            previewFrameId = 0;
            renderPreview();
        });
    }

    function requestPreviewBulge() {
        previewSeq += 1;
        queuedPreviewSeq = previewSeq;
        if (state.loaded && state.image) {
            state.previewing = true;
            syncExportState();
        }
        requestPreviewRender();
    }

    function schedulePreviewAndSettle() {
        if (!state.loaded || !state.image || !el.preview) return;
        previewSeq += 1;
        queuedPreviewSeq = previewSeq;
        state.previewDirty = true;
        state.previewing = true;
        syncExportState();
        var seq = previewSeq;
        requestPreviewRender();
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(function () {
            settleTimer = 0;
            if (seq !== previewSeq || !state.previewDirty) return;
            requestRender();
        }, SETTLE_DELAY_MS);
    }

    function cancelSettle() {
        window.clearTimeout(settleTimer);
        settleTimer = 0;
    }

    function resetPreviewRequests() {
        state.previewing = false;
        cancelQueuedPreview();
        cancelSettle();
        hidePreview();
        previewSeq += 1;
        queuedPreviewSeq = previewSeq;
        coveredSeq = previewSeq;
    }

    function cancelQueuedPreview() {
        if (previewFrameId) {
            window.cancelAnimationFrame(previewFrameId);
            previewFrameId = 0;
        }
        state.previewPending = false;
    }

    function clamp(value, low, high) {
        return value < low ? low : (value > high ? high : value);
    }

    function placeNub(nub) {
        var width = el.canvas.clientWidth;
        var height = el.canvas.clientHeight;
        nub.el.style.left = (nub.x / el.canvas.width) * width + 'px';
        nub.el.style.top = (nub.y / el.canvas.height) * height + 'px';
    }

    function placeAllNubs() {
        state.nubs.forEach(placeNub);
    }

    function relabelNubs() {
        var total = state.nubs.length;
        state.nubs.forEach(function (nub, index) {
            nub.el.setAttribute('aria-label',
                'Bulge point ' + (index + 1) + ' of ' + total +
                '. Drag to move, arrow keys to nudge, Delete to remove.');
        });
        if (total === 0) el.nubs.setAttribute('aria-hidden', 'true');
        else el.nubs.removeAttribute('aria-hidden');
    }

    var keyRenderTimer = 0;

    function scheduleRender() {
        window.clearTimeout(keyRenderTimer);
        keyRenderTimer = window.setTimeout(requestRender, KEY_RENDER_DELAY);
    }

    function createNub(x, y) {
        var node = document.createElement('div');
        node.className = 'nub';
        node.tabIndex = 0;
        node.setAttribute('role', 'button');

        var nub = { x: x, y: y, el: node };
        var drag = null;

        node.addEventListener('pointerdown', function (event) {
            if (event.button !== 0) return;
            event.preventDefault();
            try { node.setPointerCapture(event.pointerId); } catch (ignored) {   }
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
            node.focus();
        });

        node.addEventListener('pointermove', function (event) {
            if (!drag || drag.id !== event.pointerId) return;

            if (!drag.moved &&
                Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y) < 3) {
                return;
            }
            drag.moved = true;

            var rect = el.canvas.getBoundingClientRect();
            nub.x = clamp((event.clientX - rect.left) / rect.width, 0, 1) * el.canvas.width;
            nub.y = clamp((event.clientY - rect.top) / rect.height, 0, 1) * el.canvas.height;
            placeNub(nub);
            requestPreviewBulge();
        });

        node.addEventListener('pointerup', function (event) {
            if (!drag || drag.id !== event.pointerId) return;
            var moved = drag.moved;
            drag = null;
            cancelQueuedPreview();
            if (moved) requestRender();
            else removeNub(nub);
        });

        node.addEventListener('pointercancel', function () {
            if (!drag) return;
            drag = null;
            cancelQueuedPreview();
            requestRender();
        });

        node.addEventListener('keydown', function (event) {
            var stepX = el.canvas.width / 100;
            var stepY = el.canvas.height / 100;

            if (event.key === 'Delete' || event.key === 'Backspace') {
                event.preventDefault();
                removeNub(nub);
                return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                requestRender();
                return;
            }

            if (event.key === 'ArrowLeft') nub.x = clamp(nub.x - stepX, 0, el.canvas.width);
            else if (event.key === 'ArrowRight') nub.x = clamp(nub.x + stepX, 0, el.canvas.width);
            else if (event.key === 'ArrowUp') nub.y = clamp(nub.y - stepY, 0, el.canvas.height);
            else if (event.key === 'ArrowDown') nub.y = clamp(nub.y + stepY, 0, el.canvas.height);
            else return;

            event.preventDefault();
            placeNub(nub);
            requestPreviewBulge();
            scheduleRender();
        });

        state.nubs.push(nub);
        el.nubs.appendChild(node);
        placeNub(nub);
        relabelNubs();
        return nub;
    }

    function removeNub(nub) {
        var index = state.nubs.indexOf(nub);
        if (index < 0) return;

        state.nubs.splice(index, 1);
        nub.el.remove();
        relabelNubs();

        if (state.loaded) requestRender();

        var next = state.nubs[index] || state.nubs[index - 1];
        if (next) next.el.focus();
        else if (!el.addNub.disabled) el.addNub.focus();
        else el.canvas.focus({ preventScroll: true });
    }

    function clearNubs() {
        state.nubs.forEach(function (nub) { nub.el.remove(); });
        state.nubs = [];
        relabelNubs();
    }

    function addNubAtClient(clientX, clientY) {
        var rect = el.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;

        var x = clamp((clientX - rect.left) / rect.width, 0, 1) * el.canvas.width;
        var y = clamp((clientY - rect.top) / rect.height, 0, 1) * el.canvas.height;
        return createNub(x, y);
    }


    function loadInto(image, src) {
        return new Promise(function (resolve, reject) {
            image.onload = function () { resolve(image); };
            image.onerror = function () { reject(new Error('the image could not be decoded')); };
            image.src = src;
        });
    }

    function createRenderJob() {
        state.token += 1;
        var valuesSnapshot = {};
        Object.keys(values).forEach(function (name) { valuesSnapshot[name] = values[name]; });
        var quality = parseFloat(el.jpegQuality.value);
        var repetitions = parseInt(el.jpegTimes.value, 10);
        return {
            token: state.token,
            sourceImage: state.image,
            width: el.canvas.width,
            height: el.canvas.height,
            values: valuesSnapshot,
            jpegBefore: !!el.jpegBefore.checked,
            jpegAfter: !!el.jpegAfter.checked,
            repetitions: isFinite(repetitions) && repetitions > 0 ? repetitions : 0,
            quality: isFinite(quality) ? clamp(quality, 0, 1) : 1,
            bulgeState: bulgeSnapshot(),
            check: function () {
                if (this.token !== state.token) throw ABORTED;
            }
        };
    }

    function canvasToBlob(canvas, type, quality) {
        return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
                if (blob) resolve(blob);
                else reject(new Error('the image could not be encoded'));
            }, type, quality);
        });
    }

    function blobToDataUrl(blob) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () {
                if (typeof reader.result === 'string') resolve(reader.result);
                else reject(new Error('the image could not be encoded'));
            };
            reader.onerror = function () {
                reject(reader.error || new Error('the image could not be encoded'));
            };
            reader.onabort = function () {
                reject(new Error('the image could not be encoded'));
            };
            reader.readAsDataURL(blob);
        });
    }

    async function canvasToDataUrl(canvas, type, quality) {
        var blob = await canvasToBlob(canvas, type, quality);
        return blobToDataUrl(blob);
    }

    async function decodeBlob(blob) {
        if (typeof createImageBitmap === 'function') {
            return createImageBitmap(blob);
        }
        var url = URL.createObjectURL(blob);
        try {
            return await loadInto(new Image(), url);
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    var seamCanvas = null;
    var seamCtx = null;

    function drawEdgeSeam() {
        if (el.canvas.height < 3) return;
        if (!seamCanvas) {
            seamCanvas = document.createElement('canvas');
            seamCtx = seamCanvas.getContext('2d');
        }
        if (seamCanvas.width !== el.canvas.width || seamCanvas.height !== el.canvas.height) {
            seamCanvas.width = el.canvas.width;
            seamCanvas.height = el.canvas.height;
        }
        seamCtx.drawImage(el.canvas, 0, 0);
        ctx.clearRect(0, 0, el.canvas.width, 1);
        ctx.drawImage(seamCanvas, 0, 0, el.canvas.width, 2, 0, -1, el.canvas.width, 2);
        ctx.clearRect(0, el.canvas.height - 1, el.canvas.width, 1);
        ctx.drawImage(seamCanvas, 0, el.canvas.height - 2, el.canvas.width, 1, 0, el.canvas.height - 1, el.canvas.width, 1);
    }

    async function crushPass(job) {
        if (!job.repetitions) return;
        setStatus('Recompressing');
        for (var i = 0; i < job.repetitions; i++) {
            job.check();
            setStep(i + '/' + job.repetitions);
            drawEdgeSeam();
            var blob = await canvasToBlob(el.canvas, 'image/jpeg', job.quality);
            job.check();
            var decoded = await decodeBlob(blob);
            job.check();
            ctx.clearRect(0, 0, job.width, job.height);
            ctx.drawImage(decoded, 0, 0, job.width, job.height);
            if (typeof decoded.close === 'function') decoded.close();
        }
        drawEdgeSeam();
        setStep('');
    }

    async function renderJob(job) {
        job.check();
        ctx.clearRect(0, 0, job.width, job.height);
        ctx.drawImage(job.sourceImage, 0, 0, job.width, job.height);
        if (job.jpegBefore) await crushPass(job);
        job.check();
        await applyFilters(job);
        job.check();
        if (job.jpegAfter) await crushPass(job);
        job.check();
    }

    async function applyFilters(job) {
        setStatus('Applying filters');
        bulge(job.bulgeState);
        job.check();

        var cam = state.cam;
        if (!cam) return;

        var anyFilter = filterInputs.some(function (input) {
            return parseFloat(job.values[input.dataset.filter]) !== 0;
        });
        if (!anyFilter) return;

        if (typeof cam.reloadCanvasData === 'function') cam.reloadCanvasData();

        filterInputs.forEach(function (input) {
            var name = input.dataset.filter;
            var amount = parseFloat(job.values[name]);
            if (amount !== 0) cam[name](amount);
        });

        await new Promise(function (resolve) {
            cam.render(function () { resolve(); });
        });
        job.check();
    }

    function cancelWork() {
        if (el.about && el.about.open) return;
        window.clearTimeout(keyRenderTimer);
        keyRenderTimer = 0;
        var hadExport = state.exporting;
        if (hadExport) invalidateExport();
        if (state.loading) {
            applyingHistory = false;
            state.loadToken += 1;
            state.loading = false;
            resetPreviewRequests();
            setBusy(false);
            syncExportState();
            setStatus(state.loaded
                ? 'Rendering cancelled. Change a setting to render again.'
                : 'Loading cancelled. Open an image to try again.');
            return;
        }
        if (state.rendering) {
            applyingHistory = false;
            state.token += 1;
            state.pending = false;
            state.previewPending = false;
            state.hasRendered = false;
            cancelSettle();
            cancelQueuedPreview();
            syncExportState();
            setStatus('Rendering cancelled. Change a setting to render again.');
            return;
        }
        if (state.previewing || state.previewDirty) {
            resetPreviewRequests();
            if (state.loaded && state.image) requestRender();
            else syncExportState();
            return;
        }
        if (hadExport) setStatus('Export cancelled.');
    }

    var undoStack = [];
    var redoStack = [];
    var currentSnapshot = null;
    var applyingHistory = false;

    function snapshotSettings() {
        var filters = {};
        filterInputs.forEach(function (input) {
            filters[input.dataset.filter] = parseFloat(input.value);
        });
        return {
            filters: filters,
            jpegBefore: !!el.jpegBefore.checked,
            jpegAfter: !!el.jpegAfter.checked,
            jpegTimes: parseInt(el.jpegTimes.value, 10),
            jpegQuality: parseFloat(el.jpegQuality.value),
            bulgeUnlock: !!el.unlock.checked,
            bulgeStrength: parseFloat(el.strength.value),
            bulgeRadius: parseFloat(el.radius.value),
            nubs: state.nubs.map(function (nub) { return { x: nub.x, y: nub.y }; })
        };
    }

    function neutralSnapshot() {
        return {
            filters: { brightness: 0, contrast: 0, sharpen: 0, saturation: 0, noise: 0 },
            jpegBefore: false,
            jpegAfter: false,
            jpegTimes: 0,
            jpegQuality: 1,
            bulgeUnlock: false,
            bulgeStrength: 0,
            bulgeRadius: 0,
            nubs: []
        };
    }

    function sameSnapshot(a, b) {
        if (a === b) return true;
        if (!a || !b) return false;
        if (typeof a !== 'object' || typeof b !== 'object') return a === b;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        var keys = Object.keys(a);
        if (keys.length !== Object.keys(b).length) return false;
        return keys.every(function (key) { return sameSnapshot(a[key], b[key]); });
    }

    function syncHistoryButtons() {
        if (el.undoBtn) el.undoBtn.disabled = !state.loaded || undoStack.length === 0;
        if (el.redoBtn) el.redoBtn.disabled = !state.loaded || redoStack.length === 0;
        if (el.resetBtn) el.resetBtn.disabled = !state.loaded;
    }

    function clearHistory() {
        undoStack.length = 0;
        redoStack.length = 0;
        currentSnapshot = null;
        applyingHistory = false;
        syncHistoryButtons();
    }

    function recordSettledSnapshot() {
        var snap = snapshotSettings();
        if (applyingHistory) {
            applyingHistory = false;
            currentSnapshot = snap;
            syncHistoryButtons();
            return;
        }
        if (currentSnapshot && !sameSnapshot(snap, currentSnapshot)) {
            undoStack.push(currentSnapshot);
            while (undoStack.length > HISTORY_CAP) undoStack.shift();
            redoStack.length = 0;
        }
        currentSnapshot = snap;
        syncHistoryButtons();
    }

    function applySnapshot(snap) {
        filterInputs.forEach(function (input) {
            var name = input.dataset.filter;
            if (snap.filters && name in snap.filters) {
                input.value = snap.filters[name];
                values[name] = input.value;
                syncOutput(input);
            }
        });
        el.jpegBefore.checked = !!snap.jpegBefore;
        el.jpegAfter.checked = !!snap.jpegAfter;
        el.jpegTimes.value = snap.jpegTimes;
        el.jpegQuality.value = snap.jpegQuality;
        syncOutput(el.jpegTimes);
        syncOutput(el.jpegQuality);
        el.unlock.checked = !!snap.bulgeUnlock;
        el.strength.value = snap.bulgeStrength;
        el.radius.value = snap.bulgeRadius;
        syncOutput(el.strength);
        syncOutput(el.radius);
        clearNubs();
        (snap.nubs || []).forEach(function (point) { createNub(point.x, point.y); });
        syncPanels();
        syncHistoryButtons();
    }

    function undoHistory() {
        if (!state.loaded || state.loading || !undoStack.length) return;
        redoStack.push(currentSnapshot || snapshotSettings());
        while (redoStack.length > HISTORY_CAP) redoStack.shift();
        var target = undoStack.pop();
        applySnapshot(target);
        currentSnapshot = target;
        applyingHistory = true;
        syncHistoryButtons();
        requestRender();
    }

    function redoHistory() {
        if (!state.loaded || state.loading || !redoStack.length) return;
        undoStack.push(currentSnapshot || snapshotSettings());
        while (undoStack.length > HISTORY_CAP) undoStack.shift();
        var target = redoStack.pop();
        applySnapshot(target);
        currentSnapshot = target;
        applyingHistory = true;
        syncHistoryButtons();
        requestRender();
    }

    function resetAllAdjustments() {
        if (!state.loaded || !state.image || state.loading) return;
        var pre = snapshotSettings();
        var neutral = neutralSnapshot();
        if (sameSnapshot(pre, neutral)) {
            setStatus('Already at neutral defaults.');
            return;
        }
        undoStack.push(pre);
        while (undoStack.length > HISTORY_CAP) undoStack.shift();
        redoStack.length = 0;
        applySnapshot(neutral);
        currentSnapshot = neutral;
        applyingHistory = true;
        syncHistoryButtons();
        requestRender();
    }

    function requestRender() {
        if (!state.loaded || !state.image) return;

        hidePreview();
        cancelSettle();
        coveredSeq = previewSeq;

        if (state.rendering) {
            state.pending = true;
            state.token += 1;
            return;
        }

        cancelQueuedPreview();
        state.loading = false;
        state.rendering = true;
        state.previewing = false;
        state.previewPending = false;
        setBusy(true);
        setStatus('Rendering');
        syncExportState();

        var job = createRenderJob();
        var aborted = false;
        var failed = false;

        renderJob(job)
            .catch(function (err) {
                if (err === ABORTED) {
                    aborted = true;
                    return;
                }
                failed = true;
                applyingHistory = false;
                state.hasRendered = false;
                if (window.console) console.error(err);
                setStatus('Processing failed: ' + messageOf(err) + '. Change a setting to render again.', 'error');
            })
            .then(function () {
                state.rendering = false;
                setBusy(false);

                if (state.pending) {
                    state.pending = false;
                    requestRender();
                    return;
                }

                if (!aborted && !failed && job.token === state.token) {
                    state.hasRendered = true;
                    recordSettledSnapshot();
                    if (!el.status.getAttribute('data-kind')) setStatus('Done');
                }

                if (state.previewPending) {
                    state.previewPending = false;
                    requestPreviewBulge();
                }

                syncExportState();
            });
    }


    function layout() {
        if (!state.loaded || el.frame.hidden) return;

        var availableWidth = el.area.clientWidth;
        var availableHeight = el.area.clientHeight;
        if (!availableWidth || !availableHeight) return;

        var scale = Math.min(
            availableWidth / el.canvas.width,
            availableHeight / el.canvas.height);
        if (!isFinite(scale) || scale <= 0) scale = 1;

        el.frame.style.width = Math.round(el.canvas.width * scale) + 'px';
        el.frame.style.height = Math.round(el.canvas.height * scale) + 'px';
        placeAllNubs();
    }

    var layoutQueued = false;

    function requestLayout() {
        if (layoutQueued) return;
        layoutQueued = true;
        window.requestAnimationFrame(function () {
            layoutQueued = false;
            layout();
        });
    }

    function beginLoad() {
        resetPreviewRequests();
        state.loadToken += 1;
        state.loading = true;

        invalidateExport();
        setBusy(true);
        setStatus('Loading image…');

        return state.loadToken;
    }

    function loadSource(src, name) {
        var token = beginLoad();

        loadFromSrc(src, name, token).catch(function (err) {
            if (token !== state.loadToken) return;

            state.loading = false;
            setBusy(false);
            syncExportState();
            setStatus('Could not load that image: ' + messageOf(err) + '. Try another image.', 'error');
        });
    }

    function loadFromSrc(src, name, token) {
        var image = new Image();
        image.crossOrigin = 'anonymous';

        return new Promise(function (resolve, reject) {
            image.onload = function () { resolve(image); };
            image.onerror = function () { reject(new Error('that file is not an image this app can read')); };
            image.src = src;
        }).then(function (loaded) {
            if (token !== state.loadToken) return;

            adoptImage(loaded, name, token);
        });
    }

    function adoptImage(loaded, name, token) {
        var naturalWidth = loaded.naturalWidth || loaded.width;
        var naturalHeight = loaded.naturalHeight || loaded.height;
        if (!naturalWidth || !naturalHeight ||
            naturalWidth * naturalHeight > MAX_CANVAS_PIXELS) {
            state.hasRendered = false;
            state.token += 1;
            state.loading = false;
            setBusy(false);
            setStatus('Image too large: it exceeds the ' + MAX_CANVAS_PIXELS + ' pixel limit. Try a smaller image.', 'error');
            syncExportState();
            return;
        }

        state.hasRendered = false;
        state.token += 1;

        try {
            clearNubs();
            clearHistory();

            var ratio = naturalWidth / naturalHeight;
            el.canvas.width = naturalWidth;
            el.canvas.height = Math.max(1, Math.round(el.canvas.width / ratio));

            state.image = loaded;
            state.sourceName = name || '';

            el.canvas.removeAttribute('data-caman-id');
            ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
            ctx.drawImage(loaded, 0, 0, el.canvas.width, el.canvas.height);

            state.cam = (typeof Caman === 'function')
                ? Caman(el.canvas, function () {
                    if (!token || token === state.loadToken) requestRender();
                })
                : null;

            if (el.preview && previewCtx) {
                var previewDims = syncPreviewSize();
                if (previewDims) {
                    previewCtx.clearRect(0, 0, previewDims.width, previewDims.height);
                    previewCtx.drawImage(loaded, 0, 0, previewDims.width, previewDims.height);
                }
                createPreviewCam();
            }
        } catch (err) {
            if (window.console) console.error(err);
            state.image = null;
            state.cam = null;
            state.loading = false;
            state.previewing = false;
            state.previewPending = false;
            state.previewCam = null;
            setBusy(false);
            resetPreviewRequests();
            el.meta.textContent = describeImage(loaded, el.canvas);
            el.canvas.setAttribute('aria-label',
                'Image could not be prepared, ' + el.canvas.width + ' by ' +
                el.canvas.height + ' pixels. Open another image to try again.');
            syncExportState();
            layout();
            setStatus('Could not prepare that image: ' + messageOf(err) + '. Open another image to try again.', 'error');
            return;
        }

        state.adoptToken = token || state.loadToken;
        if (pendingSource && pendingSource.token === state.adoptToken) {
            commitSource(pendingSource);
        } else {
            state.sourceBytes = null;
            state.sourceExt = extOfName(name);
            state.sourceMime = MIME_FOR_EXT[state.sourceExt.slice(1)] || '';
        }
        state.loaded = true;
        state.previewing = false;
        state.previewPending = false;

        el.empty.hidden = true;
        el.frame.hidden = false;
        el.canvas.setAttribute('aria-label',
            'Processed image, ' + el.canvas.width + ' by ' + el.canvas.height +
            ' pixels. Add bulge points by clicking, when bulge is enabled.');
        el.meta.textContent = describeImage(loaded, el.canvas);
        el.canvas.focus({ preventScroll: true });

        setControlsEnabled(true);
        syncPanels();
        syncAllOutputs();
        syncExportState();
        layout();

        if (!state.cam) {
            setStatus('CamanJS failed to load; applying JPEG only. Reload the app if filters do not work.', 'error');
            requestRender();
        } else {
            setStatus('Rendering');
        }
    }

    function describeImage(image, canvas) {
        var parts = [];
        if (state.sourceName) parts.push(state.sourceName);
        parts.push(canvas.width + '×' + canvas.height + ' px');
        if (image && (image.naturalWidth > canvas.width || image.naturalHeight > canvas.height)) {
            parts.push('from ' + image.naturalWidth + '×' + image.naturalHeight);
        }
        return parts.join(' · ');
    }

    var lastObjectUrl = null;

    function releaseObjectUrl() {
        if (!lastObjectUrl) return;
        var url = lastObjectUrl;
        lastObjectUrl = null;
        try {
            URL.revokeObjectURL(url);
        } catch (ignored) {   }
    }

    function loadFile(file) {
        if (!file) return;

        var looksLikeImage = /^image\//.test(file.type || '') ||
            /\.(png|jpe?g|jfif|gif|webp|bmp|avif|tiff?)$/i.test(file.name || '');
        if (!looksLikeImage) {
            setStatus('That file is not an image. Choose an image file.', 'error');
            return;
        }

        var url = URL.createObjectURL(file);
        releaseObjectUrl();
        lastObjectUrl = url;

        clearHostSource();
        loadSource(url, file.name);
        var loadToken = state.loadToken;
        if (file.arrayBuffer) {
            file.arrayBuffer().then(function (buffer) {
                offerSource(new Uint8Array(buffer), file.type || '', file.name || '', loadToken);
            }).catch(function () { });
        }
    }

    function openImage() {
        var host = hostBridge();
        if (host) {
            setStatus('Choose an image…');
            host.openImage({ title: 'Open image' })
                .then(function (result) {
                    if (!result || !result.dataUrl) {
                        setStatus('Ready');
                        return null;
                    }
                    loadSource(result.dataUrl, result.name);
                    var hostBytes = null;
                    try { hostBytes = bytesFromDataUrl(result.dataUrl); } catch (ignored) { hostBytes = null; }
                    if (hostBytes) {
                        offerSource(hostBytes, mimeFromDataUrl(result.dataUrl),
                            result.name || '', state.loadToken);
                    }
                    return null;
                })
                .catch(function (err) {
                    setStatus('Open failed: ' + messageOf(err) + '. Try again.', 'error');
                });
            return;
        }
        el.fileInput.click();
    }


    function crushActive() {
        var repetitions = parseInt(el.jpegTimes.value, 10);
        return (el.jpegBefore.checked || el.jpegAfter.checked) &&
            isFinite(repetitions) && repetitions >= 1;
    }

    function isUntouched() {
        for (var i = 0; i < filterInputs.length; i++) {
            if (parseFloat(filterInputs[i].value) !== 0) return false;
        }
        if (el.unlock.checked && state.nubs.length &&
            parseFloat(el.strength.value) !== 0 &&
            parseFloat(el.radius.value) !== 0) return false;
        return true;
    }

    function sliderQuality() {
        var parsed = parseFloat(el.jpegQuality.value);
        return isFinite(parsed) ? clamp(parsed, 0, 1) : 1;
    }

    async function exportImage() {
        if (!state.loaded) return;
        if (!requireFinalCanvas()) return;
        if (state.exporting) return;

        var gen = ++state.exportGen;
        var loadToken = state.loadToken;
        state.exporting = true;
        syncExportState();
        try {
            var host = hostBridge();
            var crush = crushActive();
            var sourceBytes = state.sourceBytes;
            var sourceMime = state.sourceMime;
            var sourceExt = state.sourceExt;
            var passthrough = !crush && isUntouched() &&
                sourceBytes && sourceBytes.length;
            var quality = sliderQuality();
            var mime;
            var ext;
            if (crush) {
                mime = 'image/jpeg';
                ext = '.jpg';
            } else if (passthrough) {
                mime = sourceMime || 'image/png';
                ext = sourceExt || EXT_FOR_MIME[mime] || '.png';
            } else if (sourceMime === 'image/jpeg') {
                mime = 'image/jpeg';
                ext = '.jpg';
            } else {
                mime = 'image/png';
                ext = '.png';
            }
            var name = 'bytefry_' + Math.floor(Date.now()) + ext;

            if (host) {
                setStatus('Choose where to save…');
                try {
                    var dataUrl;
                    if (crush) {
                        dataUrl = await canvasToDataUrl(el.canvas, 'image/jpeg', quality);
                    } else if (passthrough) {
                        dataUrl = await blobToDataUrl(new Blob([sourceBytes], { type: mime }));
                    } else if (sourceMime === 'image/jpeg') {
                        dataUrl = await canvasToDataUrl(el.canvas, 'image/jpeg', 1);
                    } else {
                        dataUrl = await canvasToDataUrl(el.canvas, 'image/png');
                    }
                    if (!exportIsCurrent(gen, loadToken)) return;
                    var result = await host.saveImage({
                        dataUrl: dataUrl,
                        mime: mime,
                        suggestedName: name,
                        title: 'Save image'
                    });
                    if (!exportIsCurrent(gen, loadToken)) return;
                    if (!result) {
                        setStatus('Save cancelled.');
                        return;
                    }
                    setStatus('Saved ' + shortName(result.path || name));
                } catch (err) {
                    if (!exportIsCurrent(gen, loadToken)) return;
                    setStatus('Save failed: ' + messageOf(err) + '. Try again.', 'error');
                }
                return;
            }

            var blob;
            if (passthrough) {
                blob = new Blob([sourceBytes], { type: mime });
            } else if (crush) {
                blob = await canvasToBlob(el.canvas, 'image/jpeg', quality);
            } else if (sourceMime === 'image/jpeg') {
                blob = await canvasToBlob(el.canvas, 'image/jpeg', 1);
            } else {
                blob = await canvasToBlob(el.canvas, 'image/png');
            }
            if (!exportIsCurrent(gen, loadToken)) return;

            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
            setStatus('Exported ' + name);
        } catch (err) {
            if (!exportIsCurrent(gen, loadToken)) return;
            setStatus('Export failed: ' + messageOf(err) + '. Try again.', 'error');
        } finally {
            if (exportIsCurrent(gen, loadToken)) {
                state.exporting = false;
                syncExportState();
            }
        }
    }

    function shortName(path) {
        var parts = String(path).split(/[\\/]/);
        return parts[parts.length - 1] || path;
    }

    async function copyImage() {
        if (!state.loaded) return;
        if (!requireFinalCanvas()) return;
        if (state.exporting) return;

        var host = hostBridge();
        if (!host) return;

        var gen = ++state.exportGen;
        var loadToken = state.loadToken;
        state.exporting = true;
        syncExportState();
        try {
            setStatus('Copying…');
            var dataUrl = await canvasToDataUrl(el.canvas, 'image/png');
            if (!exportIsCurrent(gen, loadToken)) return;
            await host.copyImage({ dataUrl: dataUrl });
            if (!exportIsCurrent(gen, loadToken)) return;
            setStatus('Copied to the clipboard.');
        } catch (err) {
            if (!exportIsCurrent(gen, loadToken)) return;
            setStatus('Copy failed: ' + messageOf(err) + '. Try again.', 'error');
        } finally {
            if (exportIsCurrent(gen, loadToken)) {
                state.exporting = false;
                syncExportState();
            }
        }
    }


    function onPaste(event) {
        var items = event.clipboardData && event.clipboardData.items;
        if (!items) return;

        for (var i = 0; i < items.length; i++) {
            if (items[i].type && items[i].type.indexOf('image') !== -1) {
                var file = items[i].getAsFile();
                if (file) {
                    event.preventDefault();
                    loadFile(file);
                }
                return;
            }
        }
    }

    var dragDepth = 0;

    function dragHasFiles(event) {
        var types = event.dataTransfer && event.dataTransfer.types;
        return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
    }

    function overStage(event) {
        var target = event.target;
        return !!target && typeof target.nodeType === 'number' && el.stage.contains(target);
    }

    function clearDropTarget() {
        dragDepth = 0;
        el.stage.classList.remove('drop-active');
    }

    function onDragEnter(event) {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        dragDepth += 1;
        el.stage.classList.add('drop-active');
    }

    function onDragOver(event) {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    }

    function onDragLeave() {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) el.stage.classList.remove('drop-active');
    }

    function onDrop(event) {
        clearDropTarget();
        if (!event.dataTransfer || !event.dataTransfer.files.length) return;

        event.preventDefault();
        loadFile(event.dataTransfer.files[0]);
    }

    function onWindowDragEnter(event) {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
    }

    function onWindowDragOver(event) {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        if (!overStage(event)) event.dataTransfer.dropEffect = 'none';
    }

    function onWindowDragLeave(event) {
        if (event.clientX > 0 && event.clientY > 0 &&
            event.clientX < window.innerWidth && event.clientY < window.innerHeight) return;
        clearDropTarget();
    }

    function onWindowDrop(event) {
        var files = event.dataTransfer && event.dataTransfer.files;
        clearDropTarget();
        if (!dragHasFiles(event) && !(files && files.length)) return;

        event.preventDefault();

        if (overStage(event)) return;

        if (!state.rendering && !state.previewing) {
            setStatus('Drop an image on the stage.');
        }
    }

    function onKeyDown(event) {
        var modifier = event.ctrlKey || event.metaKey;

        if (modifier && (event.key === 's' || event.key === 'S')) {
            event.preventDefault();
            exportImage();
        } else if (modifier && (event.key === 'o' || event.key === 'O')) {
            event.preventDefault();
            openImage();
        } else if (modifier && (event.key === 'z' || event.key === 'Z')) {
            if (el.about && el.about.open) return;
            event.preventDefault();
            if (event.shiftKey) redoHistory();
            else undoHistory();
        } else if (modifier && (event.key === 'y' || event.key === 'Y')) {
            if (el.about && el.about.open) return;
            event.preventDefault();
            redoHistory();
        } else if (event.key === 'Escape') {
            if (!(el.about && el.about.open)) cancelWork();
        } else if (event.key === 'Enter' &&
            (event.target === el.canvas || event.target === document.body)) {
            exportImage();
        }
    }

    function bind() {
        el.openBtn.addEventListener('click', openImage);
        if (el.undoBtn) el.undoBtn.addEventListener('click', undoHistory);
        if (el.redoBtn) el.redoBtn.addEventListener('click', redoHistory);
        if (el.resetBtn) el.resetBtn.addEventListener('click', resetAllAdjustments);
        el.saveBtn.addEventListener('click', exportImage);
        el.copyBtn.addEventListener('click', copyImage);
        if (el.cancelBtn) el.cancelBtn.addEventListener('click', cancelWork);

        el.fileInput.addEventListener('change', function (event) {
            var files = event.target.files;
            if (files && files.length) loadFile(files[0]);
            event.target.value = '';
        });

        filterInputs.forEach(function (input) {
            input.addEventListener('input', function () {
                values[input.dataset.filter] = input.value;
                syncOutput(input);
                schedulePreviewAndSettle();
            });
            input.addEventListener('change', function () {
                values[input.dataset.filter] = input.value;
                syncOutput(input);
                requestRender();
            });
        });

        [el.jpegTimes, el.jpegQuality].forEach(function (input) {
            input.addEventListener('input', function () {
                syncOutput(input);
                schedulePreviewAndSettle();
            });
            input.addEventListener('change', function () {
                syncOutput(input);
                requestRender();
            });
        });

        [el.jpegBefore, el.jpegAfter].forEach(function (box) {
            box.addEventListener('change', function () {
                syncPanels();
                requestRender();
            });
        });


        el.unlock.addEventListener('change', function () {
            syncPanels();
            requestRender();
        });

        [el.strength, el.radius].forEach(function (input) {
            input.addEventListener('input', function () {
                syncOutput(input);
                schedulePreviewAndSettle();
            });
            input.addEventListener('change', function () {
                syncOutput(input);
                requestRender();
            });
        });

        el.addNub.addEventListener('click', function () {
            if (!state.loaded || !el.unlock.checked) return;
            createNub(el.canvas.width / 2, el.canvas.height / 2);
            if (!el.nubs.hidden) {
                var last = state.nubs[state.nubs.length - 1];
                if (last) last.el.focus();
            }
            requestRender();
        });

        el.canvas.addEventListener('click', function (event) {
            if (!state.loaded || !el.unlock.checked) return;
            if (addNubAtClient(event.clientX, event.clientY)) requestRender();
        });

        window.addEventListener('paste', onPaste);
        el.stage.addEventListener('dragenter', onDragEnter);
        el.stage.addEventListener('dragover', onDragOver);
        el.stage.addEventListener('dragleave', onDragLeave);
        el.stage.addEventListener('drop', onDrop);
        window.addEventListener('dragenter', onWindowDragEnter);
        window.addEventListener('dragover', onWindowDragOver);
        window.addEventListener('dragleave', onWindowDragLeave);
        window.addEventListener('drop', onWindowDrop);
        window.addEventListener('keydown', onKeyDown);

        window.addEventListener('resize', requestLayout);
        if (window.ResizeObserver) {
            new ResizeObserver(requestLayout).observe(el.area);
        }

        el.aboutBtn.addEventListener('click', function () {
            if (typeof el.about.showModal === 'function') el.about.showModal();
            else el.about.setAttribute('open', '');
        });
        el.aboutClose.addEventListener('click', function () {
            if (typeof el.about.close === 'function') el.about.close();
            else el.about.removeAttribute('open');
        });

        window.addEventListener('fryerhostready', syncHostUi);
    }

    function init() {
        if (!ctx) {
            setStatus('This build needs a browser with canvas support. Try a current browser.', 'error');
            return;
        }

        filterInputs.forEach(function (input) {
            values[input.dataset.filter] = input.value;
        });

        syncAllOutputs();
        syncPanels();
        syncHostUi();
        syncExportState();
        syncHistoryButtons();
        bind();
    }

    init();
})();
