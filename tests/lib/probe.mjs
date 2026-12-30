export const PROBE = `(() => {
  if (window.__t) return 'already installed';

  const statusEl = document.getElementById('statustext');
  const stepEl = document.getElementById('status-step');
  const frameEl = document.getElementById('frame');
  const canvasEl = document.getElementById('canvas');
  const saveEl = document.getElementById('dl-btn');

  Math.random = function () { return 0.5; };

  const t = {
    timeline: [],
    longtasks: [],
    load: null,
    drops: [],
    _resolve: null,
    _looping: false
  };

  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) t.longtasks.push(Math.round(entry.duration));
  }).observe({ type: 'longtask', buffered: true });
  function note() {
    const row = [+performance.now().toFixed(1), statusEl.textContent, stepEl.textContent, saveEl.disabled];
    if (t.load && !t.load.renderStarted &&
        (row[1] === 'Rendering' || row[1] === 'Applying filters' || row[1] === 'Recompressing')) {
      t.load.renderStarted = true;
    }
    const last = t.timeline[t.timeline.length - 1];
    if (last && last[1] === row[1] && last[2] === row[2] && last[3] === row[3]) return;
    t.timeline.push(row);
  }
  new MutationObserver(note).observe(statusEl, { childList: true, characterData: true, subtree: true });
  new MutationObserver(note).observe(stepEl, { childList: true, characterData: true, subtree: true });
  new MutationObserver(note).observe(saveEl, { attributes: true, attributeFilter: ['disabled'] });

  const realDrawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function () {
    if (this.canvas === canvasEl && t.load && !t.load.firstDrawAt) {
      t.load.firstDrawAt = performance.now();
      t.load.drawWhileLocked = saveEl.disabled === true;
    }
    return realDrawImage.apply(this, arguments);
  };

  const encodes = [];
  const dataUrls = [];
  let failNextEncode = false;
  let holdNextEncode = false;
  let heldEncode = null;
  let saveClicks = 0;
  const realToDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
    let row = null;
    if (this === canvasEl) {
      row = [type || 'image/png', quality === undefined ? null : quality, 0];
      encodes.push(row);
      dataUrls.push(row.slice());
    }
    const url = realToDataURL.apply(this, arguments);
    if (row) row[2] = url.length;
    return url;
  };
  const realToBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    let row = null;
    if (this === canvasEl) {
      row = [type || 'image/png', quality === undefined ? null : quality, 0];
      encodes.push(row);
    }
    const deliver = function (blob) {
      if (row) row[2] = blob ? blob.size : 0;
      if (typeof callback === 'function') callback(blob);
    };
    if (failNextEncode) {
      failNextEncode = false;
      queueMicrotask(() => deliver(null));
      return;
    }
    if (holdNextEncode) {
      holdNextEncode = false;
      let blobReady = false;
      let readyBlob = null;
      let released = false;
      let resolveDone = null;
      const done = new Promise(resolve => { resolveDone = resolve; });
      const finish = function (blob) {
        deliver(blob);
        resolveDone(true);
      };
      heldEncode = {
        release: function () {
          if (!released) {
            released = true;
            if (blobReady) finish(readyBlob);
          }
          return done;
        }
      };
      return realToBlob.call(this, function (blob) {
        blobReady = true;
        readyBlob = blob;
        if (released) finish(blob);
      }, type, quality);
    }
    return realToBlob.call(this, deliver, type, quality);
  };
  t.armEncodes = function () { encodes.length = 0; dataUrls.length = 0; return true; };
  t.encodeCount = function () { return encodes.length; };
  t.encodeList = function () { return JSON.stringify(encodes); };
  t.dataUrlList = function () { return JSON.stringify(dataUrls); };
  t.failNextEncode = function () { failNextEncode = true; return true; };
  t.holdNextEncode = function () { holdNextEncode = true; heldEncode = null; return true; };
  t.releaseHeldEncode = function () {
    if (!heldEncode) return Promise.resolve(false);
    return heldEncode.release();
  };

  let saveArmed = false;
  let savedBlob = null;
  let savedWaiters = [];
  const realCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = function (blob) {
    if (saveArmed && blob && String(blob.type || '').startsWith('image/')) {
      savedBlob = blob;
      const waiters = savedWaiters;
      savedWaiters = [];
      for (const waiter of waiters) waiter(savedBlob);
    }
    return realCreateObjectURL.apply(URL, arguments);
  };
  const realAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (saveArmed) {
      saveClicks += 1;
      return undefined;
    }
    return realAnchorClick.apply(this, arguments);
  };

  function hashText(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16);
  }

  function base64Of(dataUrl) {
    const text = String(dataUrl || '');
    const comma = text.indexOf(',');
    return comma >= 0 ? text.slice(comma + 1) : '';
  }

  t.canvasEncode = function (quality) {
    const url = realToDataURL.call(canvasEl, 'image/jpeg', quality);
    const base64 = base64Of(url);
    return JSON.stringify({ bytes: base64.length, hash: hashText(base64) });
  };

  t.canvasEncodePng = function () {
    const url = realToDataURL.call(canvasEl, 'image/png');
    const base64 = base64Of(url);
    return JSON.stringify({ bytes: base64.length, hash: hashText(base64) });
  };

  t.fingerprint = function (dataUrl) {
    const text = String(dataUrl || '');
    const base64 = base64Of(text);
    return JSON.stringify({ prefix: text.slice(0, 32), bytes: base64.length, hash: hashText(base64) });
  };

  function waitForSaved(timeoutMs) {
    if (savedBlob) return Promise.resolve(savedBlob);
    return new Promise(resolve => {
      let settled = false;
      const finish = function (blob) {
        if (settled) return;
        settled = true;
        resolve(blob);
      };
      savedWaiters.push(finish);
      setTimeout(() => finish(savedBlob), timeoutMs || 5000);
    });
  }

  t.armSave = function () {
    saveArmed = true;
    savedBlob = null;
    savedWaiters = [];
    saveClicks = 0;
    encodes.length = 0;
    dataUrls.length = 0;
    return true;
  };
  t.savedCaptured = function () { return savedBlob !== null; };
  t.saveClicks = function () { return saveClicks; };

  t.savedPayload = async function () {
    const blob = await waitForSaved();
    if (!blob) return JSON.stringify({ ok: false });
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => {
        const data = String(reader.result);
        const base64 = base64Of(data);
        resolve(JSON.stringify({
          ok: true,
          type: blob.type,
          blobBytes: blob.size,
          bytes: base64.length,
          prefix: data.slice(0, 32),
          hash: hashText(base64)
        }));
      };
      reader.onerror = () => resolve(JSON.stringify({ ok: false, error: 'the saved blob could not be read' }));
      reader.readAsDataURL(blob);
    });
  };

  function bytesToBase64(bytes) {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function pixelsOfBitmap(bitmap) {
    const copy = document.createElement('canvas');
    copy.width = bitmap.naturalWidth || bitmap.width;
    copy.height = bitmap.naturalHeight || bitmap.height;
    const context = copy.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
    return { width: copy.width, height: copy.height, bytes: bytesToBase64(pixels) };
  }

  t.canvasPixelsBase64 = function () {
    const pixels = canvasEl.getContext('2d').getImageData(0, 0, canvasEl.width, canvasEl.height).data;
    return JSON.stringify({ width: canvasEl.width, height: canvasEl.height, bytes: bytesToBase64(pixels) });
  };

  t.previewPixelsBase64 = function () {
    const previewEl = document.getElementById('preview-canvas');
    if (!previewEl) return JSON.stringify({ ok: false });
    const pixels = previewEl.getContext('2d').getImageData(0, 0, previewEl.width, previewEl.height).data;
    return JSON.stringify({ width: previewEl.width, height: previewEl.height, hidden: previewEl.hidden, bytes: bytesToBase64(pixels) });
  };

  t.sourcePixelsBase64 = async function (url) {
    const image = new Image();
    await new Promise(function (resolve, reject) {
      image.onload = resolve;
      image.onerror = function () { reject(new Error('the source image could not be decoded')); };
      image.src = url;
    });
    return JSON.stringify(pixelsOfBitmap(image));
  };

  t.savedPixelsBase64 = async function () {
    const blob = await waitForSaved();
    if (!blob) return JSON.stringify({ ok: false });
    const bitmap = await createImageBitmap(blob);
    const pixels = pixelsOfBitmap(bitmap);
    if (typeof bitmap.close === 'function') bitmap.close();
    return JSON.stringify({ ok: true, type: blob.type, ...pixels });
  };

  t.savedBytesBase64 = async function () {
    const blob = await waitForSaved();
    if (!blob) return JSON.stringify({ ok: false });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return JSON.stringify({ ok: true, type: blob.type, bytes: bytesToBase64(bytes) });
  };

  t.savedSize = async function () {
    const blob = await waitForSaved();
    if (!blob) return JSON.stringify({ ok: false });
    const bitmap = await createImageBitmap(blob);
    const size = { ok: true, type: blob.type, width: bitmap.width, height: bitmap.height };
    if (typeof bitmap.close === 'function') bitmap.close();
    return JSON.stringify(size);
  };

  let failCamanNext = false;
  if (typeof window.Caman === 'function') {
    const realCaman = window.Caman;
    const wrapper = function () {
      if (failCamanNext) {
        failCamanNext = false;
        throw new Error('CamanJS failed to initialize');
      }
      return realCaman.apply(this, arguments);
    };
    Object.assign(wrapper, realCaman);
    window.Caman = wrapper;
  }
  t.failCaman = function () { failCamanNext = true; return true; };

  t.dropBase64 = function (base64, name, mime) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], name, { type: mime });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const stage = document.getElementById('stage');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      stage.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }
    return true;
  };

  t.pressSave = function () {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    return true;
  };

  t.controls = function () {
    return JSON.stringify({
      save: document.getElementById('dl-btn').disabled,
      copy: document.getElementById('copy-btn').disabled,
      meta: document.getElementById('image-meta').textContent,
      status: statusEl.textContent,
      kind: statusEl.getAttribute('data-kind')
    });
  };

  document.getElementById('stage').addEventListener('drop', event => {
    t.drops.push({ at: performance.now(), stamp: event.timeStamp, trusted: event.isTrusted });
    if (t.load) t.load.dropAt = performance.now();
  }, true);

  function tick(ts) {
    const load = t.load;
    if (load) {
      if (!load.firstVisible && load.firstDrawAt && ts >= load.firstDrawAt) load.firstVisible = ts;
      if (!load.ready && load.firstVisible && !saveEl.disabled) load.ready = ts;
      if (load.ready && t._resolve) { const done = t._resolve; t._resolve = null; done(); }
    }
    requestAnimationFrame(tick);
  }
  if (!t._looping) { t._looping = true; requestAnimationFrame(tick); }

  t.beginLoad = function (label) {
    t.load = { label, dropAt: 0, firstDrawAt: 0, firstVisible: 0, ready: 0, renderStarted: false };
    t.timeline = [];
    t.drops = [];
    return true;
  };

  t.ready = function (timeoutMs) {
    if (t.load && t.load.ready) return Promise.resolve(true);
    return new Promise((resolve, reject) => {
      t._resolve = resolve;
      const deadline = performance.now() + (timeoutMs || 25000);
      (function poll() {
        if (t.load && t.load.ready) { t._resolve = null; resolve(true); return; }
        if (performance.now() > deadline) {
          t._resolve = null;
          reject(new Error('render never became exportable; status=' + statusEl.textContent));
          return;
        }
        requestAnimationFrame(poll);
      })();
    });
  };

  t.report = function () {
    const load = t.load;
    const drop = t.drops[0] || { at: 0, trusted: false };

    function afterDraw(text) {
      for (const row of t.timeline) {
        if (row[0] >= load.firstDrawAt && row[1] === text) return row[0];
      }
      return 0;
    }
    const renderingAt = afterDraw('Rendering');
    const filtersAt = afterDraw('Applying filters');
    const doneAt = load.ready;

    return JSON.stringify({
      label: load.label,
      trusted: drop.trusted,
      dropAt: +drop.at.toFixed(1),
      eventStamp: +drop.stamp.toFixed(1),
      firstVisible: +load.firstVisible.toFixed(1),
      ready: +load.ready.toFixed(1),
      firstVisibleDelay: +(load.firstVisible - drop.at).toFixed(1),
      readyDelay: +(load.ready - drop.at).toFixed(1),
      processing: +(load.ready - load.firstVisible).toFixed(1),
      dropToDraw: +(load.firstDrawAt - drop.at).toFixed(1),
      drawWhileLocked: load.drawWhileLocked === true,
      drawBeforeExport: load.firstDrawAt > 0 && load.firstDrawAt <= load.ready,
      renderStarted: load.renderStarted === true,
      drawToRendering: renderingAt ? +(renderingAt - load.firstDrawAt).toFixed(1) : -1,
      renderingToFilters: renderingAt && filtersAt ? +(filtersAt - renderingAt).toFixed(1) : -1,
      filtersToDone: filtersAt && doneAt ? +(doneAt - filtersAt).toFixed(1) : -1,
      statuses: t.timeline.map(row => row[0] + ':' + row[1] + (row[2] ? ' ' + row[2] : '') + (row[3] ? '' : ' [exportable]')),
      recompressPasses: t.timeline.filter(row => row[1] === 'Recompressing').length,
      exportableDuringRender: t.timeline
        .filter(row => (row[1] === 'Recompressing' || row[1] === 'Applying filters') && row[3] === false).length,
      longtasks: t.longtasks.filter(duration => duration > 30),
      status: statusEl.textContent
    });
  };

  t.digest = function () {
    const context = canvasEl.getContext('2d');
    const pixels = context.getImageData(0, 0, canvasEl.width, canvasEl.height).data;
    let pixelHash = 0x811c9dc5;
    for (let i = 0; i < pixels.length; i++) {
      pixelHash ^= pixels[i];
      pixelHash = Math.imul(pixelHash, 0x01000193) >>> 0;
    }
    const quality = parseFloat(document.getElementById('jpeg_quality').value) || 0.8;
    const url = canvasEl.toDataURL('image/jpeg',
      document.getElementById('jpeg-after').checked ? quality : 0.8);
    let exportHash = 0x811c9dc5;
    for (let i = 0; i < url.length; i++) {
      exportHash ^= url.charCodeAt(i);
      exportHash = Math.imul(exportHash, 0x01000193) >>> 0;
    }
    return JSON.stringify({
      pixels: pixelHash.toString(16),
      export: exportHash.toString(16),
      exportBytes: url.length,
      size: canvasEl.width + 'x' + canvasEl.height
    });
  };

  window.__t = t;
  return 'installed';
})()`;
