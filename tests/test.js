const g = PNGDXF;
const p = createProcessing(g);
const convert = p.createPipeline(createColourSegmentation(g));
const build = (name, options = {}) => convert(fixture(name).source, { ...g.defaults, ...options });
function expect(test, message = 'Assertion failed') { if (!test) throw Error(message); }
const near = (a, b, error = 1e-8) => Math.abs(a - b) <= error;

// Read DXF group pairs without referring to the exporter's objects.
function parseDXF(text) {
  const lines = text.trimEnd().split(/\r?\n/);
  expect(lines.length % 2 === 0, 'Complete group pairs');
  const pairs = [];
  for (let i = 0; i < lines.length; i += 2) {
    expect(/^\d+$/.test(lines[i]), 'Integer group code');
    pairs.push([Number(lines[i]), lines[i + 1]]);
  }
  const sections = new Map();
  let name;
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];
    if (code === 0 && value === 'SECTION') {
      expect(!name && pairs[i + 1][0] === 2, 'Section header');
      name = pairs[++i][1];
      sections.set(name, []);
    } else if (code === 0 && value === 'ENDSEC') {
      expect(name, 'Section to end');
      name = undefined;
    } else if (name) sections.get(name).push(pairs[i]);
    else expect(code === 0 && value === 'EOF' && i === pairs.length - 1, 'DXF terminator');
  }
  expect(!name && pairs.at(-1)[1] === 'EOF', 'Complete sections');
  const header = sections.get('HEADER');
  const unitsIndex = header.findIndex(pair => pair[1] === '$INSUNITS');
  expect(header.some(pair => pair[1] === 'AC1018') && unitsIndex >= 0, 'DXF version and units');
  const layerNames = new Set();
  const tables = sections.get('TABLES');
  const tableNames = tables.flatMap(([code, value], i) =>
    code === 0 && value === 'TABLE' && tables[i + 1][0] === 2 ? [tables[i + 1][1]] : []);
  expect(['VPORT', 'LTYPE', 'LAYER', 'STYLE', 'VIEW', 'UCS', 'APPID', 'DIMSTYLE', 'BLOCK_RECORD']
    .every(table => tableNames.includes(table)), 'Standard drawing tables');
  expect(tableNames.indexOf('LTYPE') < tableNames.indexOf('LAYER'), 'Linetypes precede layers');
  const appIndex = tables.findIndex(([code, value]) => code === 0 && value === 'APPID');
  const appEnd = tables.findIndex(([code], i) => i > appIndex && code === 0);
  const app = tables.slice(appIndex + 1, appEnd);
  expect(appIndex >= 0 && app.some(([code, value]) => code === 2 && value === 'ACAD') &&
    app.some(([code, value]) => code === 100 && value === 'AcDbRegAppTableRecord'), 'ACAD APPID entry');
  expect(sections.has('CLASSES') && sections.get('OBJECTS')?.some(([code, value]) =>
    code === 3 && value === 'ACAD_GROUP'), 'Classes and root drawing dictionary');
  const drawingRecords = [...sections].filter(([name]) => name !== 'HEADER').flatMap(([, records]) => records);
  const handles = drawingRecords.filter(([code]) => code === 5 || code === 105).map(([, value]) => value);
  expect(new Set(handles).size === handles.length, 'Unique record handles');
  const defined = new Set(['0', ...handles]);
  expect(drawingRecords.filter(([code]) => [330, 340, 350, 390].includes(code))
    .every(([, value]) => defined.has(value)), 'Resolvable owner and dictionary handles');
  const objects = sections.get('OBJECTS');
  const getObject = (type, handle) => {
    const start = objects.findIndex(([code, value], i) => code === 0 && value === type &&
      (handle === undefined || (objects[i + 1]?.[0] === 5 && objects[i + 1][1] === handle)));
    if (start < 0) return [];
    const end = objects.findIndex(([code], i) => i > start && code === 0);
    return objects.slice(start + 1, end < 0 ? undefined : end);
  };
  const dictionaryEntry = (record, key) => {
    const index = record.findIndex(([code, value]) => code === 3 && value === key);
    return index >= 0 && record[index + 1]?.[0] === 350 ? record[index + 1][1] : undefined;
  };
  const plotStyles = dictionaryEntry(getObject('DICTIONARY'), 'ACAD_PLOTSTYLENAME');
  const plotDictionary = getObject('ACDBDICTIONARYWDFLT', plotStyles);
  const normal = dictionaryEntry(plotDictionary, 'Normal');
  expect(plotStyles && normal && plotDictionary.some(([code, value]) => code === 340 && value === normal) &&
    getObject('ACDBPLACEHOLDER', normal).some(([code, value]) => code === 330 && value === plotStyles),
    'Normal plot-style entry and default object');
  const layoutDictionary = dictionaryEntry(getObject('DICTIONARY'), 'ACAD_LAYOUT');
  expect(layoutDictionary && ['Model', 'Layout1'].every(name => {
    const id = dictionaryEntry(getObject('DICTIONARY', layoutDictionary), name);
    const layout = id && getObject('LAYOUT', id);
    return layout?.some(([code, value]) => code === 1 && value === name) &&
      tables.some(([code, value]) => code === 340 && value === id);
  }), 'Model and paper-space layout links');
  tables.forEach(([code, value], i) => {
    if (code !== 0 || value !== 'LAYER') return;
    const end = tables.findIndex(([next], j) => j > i && next === 0);
    const record = tables.slice(i + 1, end);
    const definition = record.find(pair => pair[0] === 2);
    expect(definition, 'Layer definition');
    expect(record.some(([group, target]) => group === 390 && target === normal),
      'PlotStyleName on layer ' + definition[1]);
    layerNames.add(definition[1]);
  });
  const entities = [];
  for (const [code, value] of sections.get('ENTITIES')) {
    if (code === 0) {
      expect(value === 'LWPOLYLINE', 'Editable polyline');
      entities.push({ points: [] });
    } else {
      const entity = entities.at(-1);
      if (code === 8) entity.layer = value;
      if (code === 70) entity.flags = Number(value);
      if (code === 90) entity.count = Number(value);
      if (code === 10) entity.points.push([Number(value)]);
      if (code === 20) entity.points.at(-1).push(Number(value));
    }
  }
  for (const entity of entities) {
    const points = entity.points;
    expect(layerNames.has(entity.layer), 'Layer assigned');
    expect(entity.flags & 1, 'Closed flag');
    expect(points.length === entity.count && points.length >= 3, 'Vertex count');
    expect(new Set(points.map(point => point.join(','))).size === points.length, 'Unique vertices and positive segment lengths');
    expect(points.every(point => point.length === 2 && point.every(Number.isFinite)), 'Finite XY');
    expect(Number.isFinite(g.area(points)) && g.area(points) !== 0, 'Nondegenerate polyline');
    for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      expect(!p.intersect(points[i], points[(i + 1) % points.length],
        points[j], points[(j + 1) % points.length]), 'Simple polygon');
    }
  }
  return { entities, units: Number(header[unitsIndex + 1][1]), layerNames };
}

async function decode(canvas) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const output = document.createElement('canvas');
    output.width = image.width; output.height = image.height;
    const ctx = output.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return { width: output.width, height: output.height,
      rgba: ctx.getImageData(0, 0, output.width, output.height).data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const cases = {
  'Solid square and bounds'() {
    const result = build('square', { width: 80 });
    expect(result.original === 128 && result.vertices === 4);
    const { entities, units } = parseDXF(result.file), box = g.bounds([entities[0].points]);
    expect(units === 4 && box.minX === 0 && box.minY === 0 && box.width === 80 && box.height === 80);
  },
  'Triangle and CAD axis direction'() {
    const result = build('triangle', { crop: false, lock: false, width: 64, height: 128 });
    const { entities } = parseDXF(result.file);
    expect(entities.length === 1);
    const points = entities[0].points;
    expect(p.contains(points, [10, 92]) && p.contains(points, [45, 24]) && !p.contains(points, [45, 92]));
    const box = g.bounds([points]);
    expect(box.minX === 8 && box.minY === 22);
  },
  'Circle simplification and distortion'() {
    const baseline = build('circle', { tolerance: 0 });
    const result = build('circle', { tolerance: 1.8, smooth: 0.45 });
    expect(result.vertices < baseline.vertices && result.vertices < result.original);
    const ring = parseDXF(result.file).entities[0].points;
    expect(near(Math.abs(g.area(ring)), Math.PI * 2500, 320), 'Circle area');
    expect(ring.every(([x, y]) => near(Math.hypot(x - 50, y - 50), 50, 2.4)), 'Radial error');
  },
  'Annulus and high-tolerance hole preservation'() {
    const result = build('annulus', { tolerance: 1000, smooth: 1 });
    const rings = parseDXF(result.file).entities;
    expect(result.holes === 1 && rings.length === 2);
    expect(g.area(rings[0].points) < 0 && g.area(rings[1].points) > 0);
    expect(p.contains(rings[0].points, rings[1].points[0]));
  },
  'Disconnected, nested and letter-like contours'() {
    for (const [name, contours, holes] of [['disconnected', 2, 0], ['nested', 4, 2], ['letters', 5, 3]]) {
      const result = build(name);
      expect(result.holes === holes && parseDXF(result.file).entities.length === contours, name);
    }
  },
  async 'PNG round trip and white artwork on transparency'() {
    const image = await decode(fixture('transparent').canvas);
    const result = convert(image, { ...g.defaults, driver: 'height', height: 20, unit: 'cm' });
    expect(result.maskAlpha && result.actual.width === 40 && result.actual.height === 20);
    expect(parseDXF(result.file).units === 5);
  },
  'Opaque white logo and threshold inversion'() {
    const result = build('whiteLogo', { invert: true, crop: false, width: 64 });
    const box = g.bounds([parseDXF(result.file).entities[0].points]);
    expect(!result.maskAlpha && box.minX === 7 && box.minY === 26 && box.width === 28 && box.height === 19);
  },
  'Antialiased edges'() {
    const image = fixture('antialias').source;
    expect(image.rgba.some((value, i) => i % 4 === 0 && value > 16 && value < 255));
    const output = build('antialias', { blur: 1, smooth: 0.4, tolerance: 1.2 });
    expect(output.holes === 1 && parseDXF(output.file).entities.length === 2);
  },
  'Colour layers and exact shared boundaries'() {
    const result = build('colour', { mode: 'color', colors: 3, tolerance: 50, smooth: 1 });
    const { layerNames, entities } = parseDXF(result.file);
    expect(layerNames.size === 4 && entities.length === 4);
    expect(layerNames.has('COLOR_EF4B2F') && layerNames.has('COLOR_168F81') && layerNames.has('COLOR_153C76'));
    const left = entities.find(ring => ring.layer === 'COLOR_EF4B2F');
    const right = entities.find(ring => ring.layer === 'COLOR_168F81');
    expect(left.points.filter(point => right.points.some(other => other.join(',') === point.join(','))).length === 2);
    const one = build('square', { mode: 'color', colors: 2 });
    expect(parseDXF(one.file).layerNames.has('COLOR_102E31'));
  },
  'Image-edge contact, noise and contour area'() {
    const edge = parseDXF(build('boundary', { width: 64 }).file).entities;
    const bounds = g.bounds(edge.map(ring => ring.points));
    expect(edge.length === 1 && bounds.width === 64 && bounds.height === 64);
    expect(build('noise').contours.length === 3);
    expect(build('noise', { noise: 2 }).contours.length === 1);
    expect(build('noise', { area: 2 }).contours.length === 1);
  },
  'Small holes and subpixel scale'() {
    const result = convert({ width: 3, height: 3, rgba: Uint8ClampedArray.from(
      Array.from({ length: 9 }, (_, i) => [0, 0, 0, i === 4 ? 0 : 255]).flat())
    }, { ...g.defaults, width: 0.000001, unit: 'in', tolerance: 1000, smooth: 1 });
    expect(result.holes === 1 && parseDXF(result.file).entities.length === 2);
  },
  'All 512 binary 3×3 masks preserve covered pixels'() {
    for (let mask = 0; mask < 512; mask++) {
      const labels = Uint8Array.from({ length: 9 }, (_, i) => (mask >> i) & 1);
      const rings = g.trace(labels, 3, 3);
      expect(rings.reduce((sum, ring) => sum + ring.signedArea, 0) === labels.reduce((sum, bit) => sum + bit, 0));
      for (const { points } of rings) expect(new Set(points.map(point => point.join(','))).size === points.length);
      labels.forEach((label, i) => {
        const location = [i % 3 + 0.5, Math.floor(i / 3) + 0.5];
        expect(rings.filter(ring => p.contains(ring.points, location)).length % 2 === label, 'Mask coverage ' + mask);
      });
    }
  },
  'Pipeline updates scale and invalidates changed preprocessing'() {
    const sample = fixture('whiteLogo').source, options = { ...g.defaults, invert: true };
    const first = convert(sample, options), second = convert(sample, { ...options, width: 150 });
    const third = convert(sample, { ...options, invert: false });
    expect(first.actual.width === 100 && second.actual.width === 150);
    expect(first.holes === 0 && third.holes === 1);
  },
  'Edge optimisation smooths diagonals and preserves a square'() {
    const square = build('square', { optimise: true });
    const basic = build('triangle', { tolerance: 0 });
    const fitted = build('triangle', { optimise: true, tolerance: 0 });
    expect(square.vertices === 4 && square.actual.width === 100 && square.actual.height === 100);
    expect(fitted.vertices < basic.vertices * 0.5, 'Diagonal steps should drop substantially');
    expect(fitted.actual.width === 100 && fitted.contours.length === basic.contours.length);
    parseDXF(fitted.file);
  },
  'Edge optimisation preserves counters in slanted text'() {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 110;
    const ctx = canvas.getContext('2d');
    ctx.font = 'italic bold 70px Arial, sans-serif';
    ctx.fillText('PEFS B8', 12, 69);
    ctx.font = 'bold 17px Arial, sans-serif';
    ctx.fillText('Vehicle Fire Suppression System', 12, 97);
    const source = { width: canvas.width, height: canvas.height,
      rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
    const base = convert(source, { ...g.defaults, tolerance: 0 });
    const fitted = convert(source, { ...g.defaults, tolerance: 0, optimise: true });
    expect(base.holes >= 5 && fitted.holes === base.holes, 'Preserve enclosed counters');
    expect(fitted.contours.length === base.contours.length, 'Preserve disconnected parts and dots');
    expect(fitted.vertices < base.vertices * 0.8, 'Remove raster turns from lettering');
    expect(fitted.width === 100);
    parseDXF(fitted.file);
  },
  'Solid colour hatches retain editable outlines and nested holes'() {
    const nested = build('nested', { shade: true });
    const colour = build('colour', { shade: true, mode: 'color', colors: 3 });
    expect(nested.fills.length === 2 && nested.fills.every(fill => fill.loops.length === 2));
    expect(colour.fills.length === 3 && colour.fills.some(fill => fill.loops.length === 2));
    for (const model of [nested, colour]) {
      const file = model.file;
      const hatches = [...file.matchAll(/0\r\nHATCH\r\n([\s\S]*?)(?=\r\n0\r\n(?:HATCH|LWPOLYLINE)\r\n)/g)];
      expect(hatches.length === model.fills.length);
      hatches.forEach((match, i) => {
        const fill = model.fills[i], record = match[1];
        expect(record.includes('420\r\n' + parseInt(model.palette[fill.label].slice(1), 16) + '\r\n'), 'Exact hatch RGB');
        expect(record.includes('2\r\nSOLID\r\n70\r\n1\r\n71\r\n0\r\n91\r\n' + fill.loops.length + '\r\n'));
        const loops = [...record.matchAll(/92\r\n([23])\r\n72\r\n0\r\n73\r\n1\r\n93\r\n(\d+)\r\n([\s\S]*?)97\r\n0\r\n/g)];
        expect(loops.length === fill.loops.length);
        loops.forEach(([, type, count, vertices], j) => {
          expect(Number(type) === (j ? 2 : 3) && Number(count) === fill.loops[j].length);
          const coordinates = [...vertices.matchAll(/10\r\n([^\r]+)\r\n20\r\n([^\r]+)\r\n/g)]
            .map(([, x, y]) => [Number(x), Number(y)]);
          expect(JSON.stringify(coordinates) === JSON.stringify(fill.loops[j]), 'Exact boundary geometry');
        });
      });
      const outlinesOnly = file.replace(/0\r\nHATCH\r\n[\s\S]*?(?=0\r\n(?:HATCH|LWPOLYLINE)\r\n)/g, '');
      expect(parseDXF(outlinesOnly).entities.length === model.contours.length);
    }
    expect(!build('nested').file.includes('\r\nHATCH\r\n'), 'Shading defaults off');
  },
  'Opaque antialiased two-colour logo removes white and merges edge shades'() {
    const canvas = document.createElement('canvas');
    canvas.width = 420; canvas.height = 165;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#dbdbdb'; ctx.fillRect(7, 12, 4, 4);
    const ink = ctx.createLinearGradient(0, 28, 0, 132);
    ink.addColorStop(0, '#f72737'); ink.addColorStop(1, '#be0314');
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.moveTo(22.5, 29.8); ctx.bezierCurveTo(78, 22, 100, 75, 156, 132.6);
    ctx.lineTo(56.5, 132.6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.ellipse(72, 91, 17, 7, 0.55, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = '#201e1e';
    ctx.font = 'bold 64px Arial, sans-serif';
    ctx.fillText('OAS', 165.3, 109.7);
    const source = { width: canvas.width, height: canvas.height,
      rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
    const options = { ...g.defaults, mode: 'color', optimise: true, shade: true };
    const result = convert(source, options);
    expect(result.palette.length === 3, 'Two foreground inks, without a halo or white layer');
    expect(result.contours.length === 7 && result.holes === 3, 'Four solid regions and three cutouts');
    expect(result.width === 100 && result.height < 48, 'Scale excludes white margins');
    expect(result.fills.length === 4, 'Each foreground region receives a solid hatch');
    expect(result.vertices < result.original / 2, 'Edges are fitted');
    const retained = convert(source, { ...options, removeMatte: false });
    expect(retained.palette.includes('#ffffff') && near(retained.actual.height, 16500 / 420), 'White canvas can be retained');
  }
};

(async () => {
  const log = [], failures = [];
  for (const [name, test] of Object.entries(cases)) {
    try { await test(); log.push('PASS ' + name); }
    catch (error) { log.push('FAIL ' + name + ' — ' + error.message); failures.push(name); }
  }
  window.testResult = { total: log.length, failures, log };
  document.getElementById('results').textContent = log.join('\n');
  document.title = failures.length ? 'FAIL — PNG to DXF tests' : 'PASS — PNG to DXF tests';
})();

window.exportExamples = () => Object.fromEntries(Object.keys(fixtures).map(name => {
  const { canvas, source } = fixture(name);
  const options = { ...g.defaults, invert: name === 'whiteLogo', noise: name === 'noise' ? 2 : 1,
    mode: name === 'colour' ? 'color' : 'mono', colors: 3 };
  return [name, { png: canvas.toDataURL('image/png').split(',')[1], dxf: convert(source, options).file }];
}));

