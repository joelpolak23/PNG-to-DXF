(() => {
  'use strict';
  const g = PNGDXF;
  const $ = id => document.getElementById(id);
  const processing = createProcessing(g);
  const segment = typeof createColourSegmentation === 'function' ? createColourSegmentation(g) : g.preprocess;
  const fallback = processing.createPipeline(segment);
  const number = new Intl.NumberFormat('en-AU', { maximumSignificantDigits: 7 });
  const options = Object.keys(g.defaults).filter(key => key !== 'driver');
  const sliders = ['threshold', 'blur', 'smooth', 'colors'];
  const svg = $('drawing'), cad = $('cad');
  let settings, source, model, objectURL, timer, ticket = 0, loading = 0;
  let worker, workerImage, pending, wanted, scene, view, drag;

  function workerProgram() {
    const geometry = createGeometry();
    const colour = typeof createColourSegmentation === 'function' ? createColourSegmentation(geometry) : geometry.preprocess;
    const run = createProcessing(geometry).createPipeline(colour);
    let image;
    self.onmessage = ({ data }) => {
      if (data.source) image = data.source;
      try {
        self.postMessage({ id: data.id, result: run(image, data.settings) });
      } catch (error) {
        self.postMessage({ id: data.id, error: error.message });
      }
    };
  }

  function startWorker() {
    if (!window.Worker) return;
    const colour = typeof createColourSegmentation === 'function' ? createColourSegmentation.toString() : '';
    const code = [createGeometry.toString(), createProcessing.toString(), colour, '(' + workerProgram + ')()'].join('\n');
    const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    try {
      worker = new Worker(url);
      worker.onmessage = ({ data }) => {
        if (pending?.id !== data.id) return;
        pending = undefined;
        receive(data);
        dispatch();
      };
      worker.onerror = () => {
        worker.terminate();
        worker = undefined;
        pending = undefined;
        schedule(0);
      };
    } catch {
      worker = undefined;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function dispatch() {
    if (pending || !wanted) return;
    const job = wanted;
    wanted = undefined;
    if (job.id !== ticket) return;
    if (worker) {
      pending = job;
      try {
        const payload = { id: job.id, settings: job.settings };
        if (job.source !== workerImage) {
          payload.source = { ...job.source, rgba: job.source.rgba.slice() };
          worker.postMessage(payload, [payload.source.rgba.buffer]);
          workerImage = job.source;
        } else worker.postMessage(payload);
        return;
      } catch {
        worker.terminate();
        worker = undefined;
        pending = undefined;
      }
    }
    try { receive({ id: job.id, result: fallback(job.source, job.settings) }); }
    catch (error) { receive({ id: job.id, error: error.message }); }
  }

  function syncControls() {
    for (const key of options) {
      const input = $(key);
      if (input.type === 'checkbox') input.checked = settings[key];
      else input.value = settings[key];
    }
    syncLabels();
  }

  function syncLabels() {
    for (const key of sliders) $(key + 'Value').value = settings[key];
    $('thresholdRow').hidden = settings.mode !== 'mono';
    $('colorRow').hidden = settings.mode !== 'color';
    $('matteRow').hidden = settings.mode !== 'color';
    const masked = settings.mode === 'mono' && settings.alpha && Boolean(source?.transparent);
    $('threshold').disabled = masked;
    $('invert').disabled = masked || settings.mode === 'color';
    $('alphaHint').hidden = !masked;
  }

  function schedule(delay = 125) {
    clearTimeout(timer);
    const id = ++ticket;
    $('export').disabled = true;
    if (!source) return;
    const invalid = options.map($).find(input => input.type === 'number' &&
      !input.disabled && (input.value === '' || input.validity.badInput ||
        input.validity.rangeOverflow || input.validity.rangeUnderflow ||
        (['noise', 'area'].includes(input.id) && input.validity.stepMismatch)) &&
      (!settings.lock || !['width', 'height'].includes(input.id) || settings.driver === input.id));
    if (invalid) {
      report('Check settings', 'Enter a valid value for ' + invalid.closest('label').textContent.trim() + '.');
      return;
    }
    report('Tracing…');
    timer = setTimeout(() => {
      wanted = { id, source, settings: { ...settings } };
      dispatch();
    }, delay);
  }

  function report(state, warning = '') {
    $('state').value = state;
    $('warning').textContent = warning;
    $('warning').hidden = !warning;
  }

  function receive({ id, error, result }) {
    if (id !== ticket) return;
    if (error) {
      model = undefined;
      render();
      report('Conversion failed', error);
      return;
    }
    const previous = model;
    model = result;
    const opposite = settings.driver === 'width' ? 'height' : 'width';
    if (settings.lock) {
      settings[opposite] = model[opposite];
      $(opposite).value = Number(model[opposite].toPrecision(12));
    }
    render();
    if (!view || !previous || previous.width !== model.width || previous.height !== model.height) fit();
    $('export').disabled = !model.file;
    report(model.file ? 'Ready to export' : 'No geometry', model.warnings.join(' '));
  }

  function render() {
    const count = model?.contours.length || 0;
    const hasGeometry = count > 0;
    $('vectorEmpty').hidden = hasGeometry;
    $('vectorEmpty').textContent = source ? 'No geometry to display' : 'Vector geometry appears here';
    cad.classList.toggle('ready', hasGeometry);
    for (const key of ['zoomIn', 'zoomOut', 'fit', 'fill', 'vertices']) $(key).disabled = !hasGeometry;
    $('fill').closest('label').hidden = Boolean(model?.shaded);
    $('scaleLabel').value = hasGeometry ? settings.unit + ' · XY plane' : 'CAD view';
    const stat = (key, value) => $('stat' + key).textContent = model ? value : '—';
    stat('Contours', number.format(count));
    stat('Holes', number.format(model?.holes || 0));
    stat('Original', number.format(model?.original || 0));
    stat('Vertices', number.format(model?.vertices || 0));
    stat('Reduction', model?.original ? number.format(Math.round(100 - 100 * model.vertices / model.original)) + '%' : '—');
    stat('Size', model?.file ? (model.file.length / 1024).toFixed(1) + ' KiB' : '—');
    stat('Dimensions', hasGeometry ? number.format(model.actual.width) + ' × ' +
      number.format(model.actual.height) + ' ' + settings.unit : '—');
    scene = undefined;
    if (hasGeometry) {
      const layers = new Map();
      for (const ring of model.contours) {
        const coordinates = ring.points.map(([x, y]) => x + ' ' + -y);
        const path = 'M' + coordinates.join('L') + 'Z';
        if (!layers.has(ring.label)) layers.set(ring.label, []);
        layers.get(ring.label).push(path);
      }
      scene = { layers, fills: model.fills.map(fill => ({
        label: fill.label,
        paths: fill.loops.map(points => 'M' + points.map(([x, y]) => x + ' ' + -y).join('L') + 'Z')
      })) };
    }
    paint();
  }

  function paint() {
    svg.replaceChildren();
    if (!scene) return;
    const namespace = 'http://www.w3.org/2000/svg';
    function path(attributes) {
      const item = document.createElementNS(namespace, 'path');
      for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
      svg.append(item);
    }
    const filled = $('fill').checked;
    for (const fill of scene.fills) path({
      d: fill.paths.join(''), 'data-hatch': fill.label, fill: model.palette[fill.label], 'fill-rule': 'evenodd'
    });
    for (const [label, paths] of scene.layers) {
      const color = model.palette[label];
      const stroke = model.multicolour ? readableStroke(color) : color;
      path({ d: paths.join(''), 'data-layer': label, fill: filled && !model.shaded ? color : 'none',
        'fill-opacity': '.5', 'fill-rule': 'evenodd', stroke, 'stroke-width': '1.4' });
    }
    if ($('vertices').checked) {
      scene.markers ??= model.contours.map(ring => ring.points.map(([x, y]) =>
        'M' + x + ' ' + -y + 'h0').join('')).join('');
      path({ d: scene.markers, fill: 'none', stroke: '#fff', 'stroke-width': '3', 'stroke-linecap': 'round' });
    }
  }

  function readableStroke(hex) {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    if (g.luminance(...rgb) >= 105) return hex;
    return '#' + rgb.map(value => Math.round(115 + value * 0.55).toString(16).padStart(2, '0')).join('');
  }

  function setView(next) {
    view = next;
    svg.setAttribute('viewBox', [view.x, view.y, view.w, view.h].join(' '));
  }

  function fit() {
    if (!model?.contours.length) return;
    const b = g.bounds(model.contours.map(ring => ring.points));
    const ratio = Math.max(1, cad.clientWidth) / Math.max(1, cad.clientHeight);
    const w = Math.max(b.width, b.height * ratio) * 1.20;
    const h = w / ratio;
    setView({ x: (b.minX + b.maxX - w) / 2, y: (-b.minY - b.maxY - h) / 2, w, h, fitWidth: w });
  }

  function zoom(factor, clientX, clientY) {
    if (!view || !scene) return;
    const scale = Math.max(0.015, Math.min(20, view.w * factor / view.fitWidth));
    factor = scale * view.fitWidth / view.w;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const pivot = clientX === undefined ? { x: view.x + view.w / 2, y: view.y + view.h / 2 } :
      new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    setView({ ...view, x: pivot.x + (view.x - pivot.x) * factor,
      y: pivot.y + (view.y - pivot.y) * factor, w: view.w * factor, h: view.h * factor });
  }

  async function loadPNG(file) {
    if (!file) return;
    const id = ++loading;
    ++ticket;
    clearTimeout(timer);
    $('export').disabled = true;
    report('Reading PNG…');
    let nextURL;
    try {
      const header = new DataView(await file.slice(0, 24).arrayBuffer());
      if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 ||
          header.getUint32(4) !== 0x0d0a1a0a || header.getUint32(12) !== 0x49484452) {
        throw Error('Choose a valid PNG image.');
      }
      const width = header.getUint32(16), height = header.getUint32(20);
      if (!width || !height || width > 16384 || height > 16384 || width * height > 16000000) {
        throw Error('This PNG exceeds the 16 megapixel or 16,384 pixels per side limit. Crop it before converting.');
      }
      nextURL = URL.createObjectURL(file);
      const image = new Image();
      image.src = nextURL;
      await image.decode();
      if (id !== loading) return;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw Error('The browser could not allocate an image canvas.');
      context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, width, height).data;
      let transparent = false;
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 128) { transparent = true; break; }
      canvas.width = canvas.height = 1;
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = nextURL;
      source = { rgba, width, height, transparent };
      $('original').src = objectURL;
      $('original').hidden = false;
      $('rasterEmpty').hidden = true;
      $('sourceSize').value = width + ' × ' + height + ' px';
      $('fileLabel').textContent = file.name || 'Example.png';
      model = view = undefined;
      render();
      syncLabels();
      schedule(20);
    } catch (error) {
      if (id !== loading) return;
      report('Could not read PNG', error.message);
      $('export').disabled = !model?.file;
    } finally {
      if (nextURL && nextURL !== objectURL) URL.revokeObjectURL(nextURL);
    }
  }

  function example() {
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#102e31';
    ctx.beginPath();
    for (let i = 0; i < 48; i++) {
      const angle = i * Math.PI / 24;
      const r = i % 4 === 0 || i % 4 === 3 ? 119 : 143;
      const x = 240 + r * Math.cos(angle), y = 180 + r * Math.sin(angle);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.moveTo(240 + 75, 180);
    ctx.arc(240, 180, 75, 0, Math.PI * 2);
    ctx.fill('evenodd');
    ctx.fillStyle = '#168f81';
    ctx.beginPath();
    ctx.moveTo(222, 132); ctx.lineTo(279, 179); ctx.lineTo(222, 228); ctx.closePath(); ctx.fill();
    canvas.toBlob(blob => {
      if (blob) loadPNG(new File([blob], 'gear-example.png', { type: 'image/png' }));
    });
  }

  for (const key of options) {
    const input = $(key);
    input.addEventListener('input', () => {
      if (key === 'unit') {
        const factor = g.units[settings.unit][0] / g.units[input.value][0];
        for (const dimension of ['width', 'height']) settings[dimension] *= factor;
      }
      settings[key] = input.type === 'checkbox' ? input.checked :
        ['number', 'range'].includes(input.type) ? input.valueAsNumber : input.value;
      if (key === 'width' || key === 'height') settings.driver = key;
      if (key === 'unit') syncControls(); else syncLabels();
      schedule();
    });
  }

  $('reset').onclick = () => {
    settings = { ...g.defaults };
    $('fill').checked = $('vertices').checked = false;
    view = undefined;
    syncControls();
    schedule(0);
  };
  $('file').onchange = () => {
    loadPNG($('file').files[0]);
    $('file').value = '';
  };
  document.querySelector('label[for=file]').onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('file').click();
    }
  };
  $('sample').onclick = example;
  for (const name of ['dragover', 'drop']) window.addEventListener(name, event => event.preventDefault());
  const drop = $('drop');
  drop.ondragover = event => {
    event.dataTransfer.dropEffect = 'copy';
    drop.classList.add('drag');
  };
  drop.ondragleave = event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('drag'); };
  drop.ondrop = event => {
    drop.classList.remove('drag');
    loadPNG(event.dataTransfer.files[0]);
  };
  $('export').onclick = () => {
    if (!model?.file) return;
    const url = URL.createObjectURL(new Blob([model.file], { type: 'application/dxf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = $('fileLabel').textContent.replace(/\.png$/i, '') + '.dxf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  $('fit').onclick = fit;
  $('zoomIn').onclick = () => zoom(0.8);
  $('zoomOut').onclick = () => zoom(1.25);
  $('fill').onchange = $('vertices').onchange = paint;
  cad.addEventListener('wheel', event => {
    if (!scene) return;
    event.preventDefault();
    zoom(Math.exp(Math.max(-100, Math.min(100, event.deltaY)) * 0.003), event.clientX, event.clientY);
  }, { passive: false });
  cad.onpointerdown = event => {
    if (!view || event.target.closest('button') || event.button !== 0) return;
    const matrix = svg.getScreenCTM();
    if (!matrix?.a) return;
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, view, scale: matrix.a };
    cad.setPointerCapture(event.pointerId);
  };
  cad.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    setView({ ...drag.view, x: drag.view.x + (drag.startX - event.clientX) / drag.scale,
      y: drag.view.y + (drag.startY - event.clientY) / drag.scale });
  };
  cad.onlostpointercapture = () => { drag = undefined; };
  if (window.ResizeObserver) new ResizeObserver(fit).observe(cad);

  settings = { ...g.defaults };
  syncControls();
  render();
  startWorker();
})();

