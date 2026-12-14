/* Pure raster and CAD operations, shared by the UI, worker and tests. */
function createGeometry() {
  'use strict';
  const units = { mm: [1, 4], cm: [10, 5], m: [1000, 6], in: [25.4, 1] };
  const defaults = {
    mode: 'mono', threshold: 128, invert: false, alpha: true, blur: 0,
    noise: 1, area: 0, tolerance: 0.15, smooth: 0, optimise: false, colors: 4, removeMatte: true, shade: false,
    unit: 'mm', width: 100, height: 100, lock: true, driver: 'width', crop: true
  };
  const luminance = (r, g, b) => (54 * r + 183 * g + 19 * b) / 256;
  const cadPrecision = value => Number(value.toFixed(16));
  const area = points => points.reduce((sum, [x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return sum + x * v - y * u;
  }, 0) / 2;

  function bounds(rings) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const points of rings) for (const [x, y] of points) {
      minX = Math.min(x, minX); maxX = Math.max(x, maxX);
      minY = Math.min(y, minY); maxY = Math.max(y, maxY);
    }
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
  }

  function trace(labels, width, height) {
    const edges = new Uint8Array(labels.length);
    const labelAt = (x, y) => x < 0 || x >= width || y < 0 || y >= height
      ? 0 : labels[y * width + x];
    const dx = [1, 0, -1, 0], dy = [0, 1, 0, -1];
    // Clockwise edges keep the region on the right. At a diagonal contact,
    // prefer the right turn so foreground pixels are four-connected.
    const cellX = [0, -1, -1, 0], cellY = [0, 0, -1, -1], turns = [1, 0, 3, 2];
    let edgeCount = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x, label = labels[i];
      if (!label) continue;
      for (let d = 0; d < 4; d++) if (labelAt(x + dy[d], y - dx[d]) !== label) {
        edges[i] |= 1 << d;
        if (++edgeCount > 600000) throw Error('The image has too many boundary edges. Increase noise removal or smoothing and try again.');
      }
    }
    const rings = [];
    for (let i = 0; i < labels.length; i++) while (edges[i]) {
      const label = labels[i], startDir = 31 - Math.clz32(edges[i] & -edges[i]);
      let x = i % width - cellX[startDir], y = Math.floor(i / width) - cellY[startDir];
      const startX = x, startY = y;
      let d = startDir, shared = false;
      const points = [], offsets = new Map();
      do {
        const key = y * (width + 1) + x;
        if (offsets.has(key)) {
          // A pinch can revisit a corner in one walk. Split it into simple loops.
          const offset = offsets.get(key), loop = points.splice(offset);
          for (const [u, v] of loop) offsets.delete(v * (width + 1) + u);
          rings.push({ points: loop, label, shared: true });
        }
        offsets.set(key, points.length);
        points.push([x, y]);
        const cx = x + cellX[d], cy = y + cellY[d];
        const outside = labelAt(cx + dy[d], cy - dx[d]);
        shared ||= outside !== 0;
        edges[cy * width + cx] &= ~(1 << d);
        x += dx[d]; y += dy[d];
        if (x === startX && y === startY) break;
        let next = -1;
        for (const turn of turns) {
          const nd = (d + turn) % 4;
          const nx = x + cellX[nd], ny = y + cellY[nd];
          if (labelAt(nx, ny) === label && (edges[ny * width + nx] & (1 << nd))) {
            next = nd;
            break;
          }
        }
        if (next < 0) throw Error('An open contour was detected.');
        d = next;
      } while (true);
      rings.push({ points, label, shared });
    }
    return rings.map(ring => ({ ...ring, signedArea: area(ring.points) }));
  }

  function preprocess(rgba, width, height, settings) {
    const { alpha, invert, threshold, blur } = settings;
    const tones = new Uint8Array(width * height);
    let hasAlpha = false;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < 128) hasAlpha = true;
      const a = rgba[i + 3] / 255;
      const tone = luminance(rgba[i], rgba[i + 1], rgba[i + 2]);
      tones[i / 4] = Math.round(tone * a + 255 * (1 - a));
    }
    const maskAlpha = alpha && hasAlpha;
    if (maskAlpha) {
      // Transparency defines the background. Antialiasing is cut at 50% coverage.
      for (let i = 0; i < tones.length; i++) tones[i] = rgba[i * 4 + 3] >= 128 ? 0 : 255;
    }
    const filtered = blur ? boxBlur(tones, width, height, blur) : tones;
    const labels = new Uint8Array(tones.length);
    for (let i = 0; i < labels.length; i++) {
      if (maskAlpha) labels[i] = rgba[i * 4 + 3] >= 128 && (blur === 0 || filtered[i] < 128) ? 1 : 0;
      else labels[i] = (invert ? filtered[i] >= threshold : filtered[i] <= threshold) ? 1 : 0;
    }
    return { labels, palette: [null, '#67e8d4'], maskAlpha };
  }

  function boxBlur(values, width, height, radius) {
    const temp = new Uint8Array(values.length), output = new Uint8Array(values.length);
    // Two sliding box passes with clamped borders are linear in pixel count.
    function pass(source, target, count, length, step, stride) {
      for (let line = 0; line < count; line++) {
        const offset = line * stride;
        const at = index => source[offset + Math.max(0, Math.min(length - 1, index)) * step];
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += at(k);
        for (let k = 0; k < length; k++) {
          target[offset + k * step] = Math.round(sum / (2 * radius + 1));
          sum += at(k + radius + 1) - at(k - radius);
        }
      }
    }
    pass(values, temp, height, width, 1, width);
    pass(temp, output, width, height, width, 1);
    return output;
  }

  function transform(rings, imageWidth, imageHeight, settings) {
    const visible = bounds(rings.map(ring => ring.points));
    const frame = settings.crop && rings.length ? visible :
      { minX: 0, minY: 0, maxX: imageWidth, maxY: imageHeight, width: imageWidth, height: imageHeight };
    const ratio = frame.width / frame.height;
    let { width, height } = settings;
    if (settings.lock) {
      if (settings.driver === 'height') width = height * ratio;
      else height = width / ratio;
    }
    if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 1e9)) {
      throw Error('Output width and height must be positive and at most 1 billion drawing units.');
    }
    const sx = width / frame.width, sy = height / frame.height;
    const contours = rings.map(ring => ({
      ...ring, hole: ring.signedArea < 0,
      points: ring.points.map(([x, y]) =>
        [cadPrecision((x - frame.minX) * sx), cadPrecision((frame.maxY - y) * sy)])
    }));
    const actual = contours.length ? bounds(contours.map(ring => ring.points)) : { width: 0, height: 0 };
    return { contours, width, height, actual, sx, sy };
  }

  function dxf(model, unit, palette, multicolour = false) {
    const lines = [];
    const add = (...values) => { for (const value of values) lines.push(String(value)); };
    const layer = label => label === 0 ? '0' : !multicolour ? 'OUTLINE' :
      'COLOR_' + palette[label].slice(1).toUpperCase();
    const labels = [0, ...new Set(model.contours.map(ring => ring.label))];
    const handle = value => value.toString(16).toUpperCase();
    const coord = value => value.toFixed(16).replace(/\.?0+$/, '');
    const objects = {
      root: '17', groups: '18', plotStyles: '19', normalPlotStyle: '1A', layouts: '1B'
    };
    const spaces = [
      { name: '*Model_Space', record: '5', start: '6', end: '7', layout: '1C', title: 'Model' },
      { name: '*Paper_Space', record: '8', start: '9', end: 'A', layout: '1D', title: 'Layout1' }
    ];
    const firstEntity = 32 + labels.length;
    const fills = model.fills ?? [];
    const box = model.actual;
    function table(name, id, count) {
      add(0, 'TABLE', 2, name, 5, id, 330, '0', 100, 'AcDbSymbolTable', 70, count);
    }
    add(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1018',
      9, '$HANDSEED', 5, handle(firstEntity + model.contours.length + fills.length),
      9, '$INSUNITS', 70, units[unit][1], 9, '$MEASUREMENT', 70, unit === 'in' ? 0 : 1,
      9, '$EXTMIN', 10, coord(box.minX || 0), 20, coord(box.minY || 0), 30, 0,
      9, '$EXTMAX', 10, coord(box.maxX || 0), 20, coord(box.maxY || 0), 30, 0,
      9, '$FILLMODE', 70, 1, 9, '$PSTYLEMODE', 290, 1,
      0, 'ENDSEC', 0, 'SECTION', 2, 'CLASSES');
    for (const [name, className, count] of [
      ['ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault', 1],
      ['ACDBPLACEHOLDER', 'AcDbPlaceHolder', 1],
      ['LAYOUT', 'AcDbLayout', spaces.length]
    ]) {
      add(0, 'CLASS', 1, name, 2, className, 3, 'ObjectDBX Classes', 90, 0, 91, count, 280, 0, 281, 0);
    }
    add(0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES');
    // Modern DXF readers expect the standard drawing tables even for
    // geometry that does not use text, dimensions, or application data.
    table('VPORT', 'E', 0);
    add(0, 'ENDTAB');
    table('LTYPE', '1', 3);
    for (const [name, id, description] of [
      ['ByBlock', 'B', ''], ['ByLayer', 'C', ''], ['Continuous', 'D', 'Solid line']
    ]) {
      add(0, 'LTYPE', 5, id, 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLinetypeTableRecord',
        2, name, 70, 0, 3, description, 72, 65, 73, 0, 40, 0);
    }
    add(0, 'ENDTAB');
    table('LAYER', '2', labels.length);
    for (const [i, label] of labels.entries()) {
      add(0, 'LAYER', 5, handle(32 + i), 330, '2', 100, 'AcDbSymbolTableRecord',
        100, 'AcDbLayerTableRecord', 2, layer(label), 70, 0, 62, 7);
      if (label && (multicolour || fills.length)) add(420, parseInt(palette[label].slice(1), 16));
      add(6, 'Continuous', 290, 1, 370, -3, 390, objects.normalPlotStyle);
    }
    add(0, 'ENDTAB');
    table('STYLE', 'F', 1);
    add(0, 'STYLE', 5, '10', 330, 'F', 100, 'AcDbSymbolTableRecord',
      100, 'AcDbTextStyleTableRecord', 2, 'Standard', 70, 0,
      40, 0, 41, 1, 50, 0, 71, 0, 42, 1, 3, 'txt', 4, '', 0, 'ENDTAB');
    table('VIEW', '11', 0);
    add(0, 'ENDTAB');
    table('UCS', '12', 0);
    add(0, 'ENDTAB');
    table('APPID', '13', 1);
    add(0, 'APPID', 5, '14', 330, '13', 100, 'AcDbSymbolTableRecord',
      100, 'AcDbRegAppTableRecord', 2, 'ACAD', 70, 0, 0, 'ENDTAB');
    table('DIMSTYLE', '15', 1);
    add(100, 'AcDbDimStyleTable', 71, 1,
      0, 'DIMSTYLE', 105, '16', 330, '15', 100, 'AcDbSymbolTableRecord',
      100, 'AcDbDimStyleTableRecord', 2, 'Standard', 70, 0, 340, '10', 0, 'ENDTAB');
    table('BLOCK_RECORD', '3', spaces.length);
    for (const { name, record, layout } of spaces) {
      add(0, 'BLOCK_RECORD', 5, record, 330, '3', 100, 'AcDbSymbolTableRecord',
        100, 'AcDbBlockTableRecord', 2, name, 340, layout);
    }
    add(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS');
    for (const { name, record, start, end } of spaces) {
      add(0, 'BLOCK', 5, start, 330, record, 100, 'AcDbEntity', 8, '0',
        100, 'AcDbBlockBegin', 2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, '',
        0, 'ENDBLK', 5, end, 330, record, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd');
    }
    add(0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
    for (const [i, fill] of fills.entries()) {
      add(0, 'HATCH', 5, handle(firstEntity + model.contours.length + i), 330, spaces[0].record,
        100, 'AcDbEntity', 8, layer(fill.label), 420, parseInt(palette[fill.label].slice(1), 16),
        100, 'AcDbHatch', 10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1,
        2, 'SOLID', 70, 1, 71, 0, 91, fill.loops.length);
      for (const [j, points] of fill.loops.entries()) {
        add(92, j === 0 ? 3 : 2, 72, 0, 73, 1, 93, points.length);
        for (const [x, y] of points) add(10, coord(x), 20, coord(y));
        add(97, 0);
      }
      add(75, 0, 76, 1, 98, 0);
    }
    for (const [i, ring] of model.contours.entries()) {
      add(0, 'LWPOLYLINE', 5, handle(firstEntity + i), 330, spaces[0].record, 100, 'AcDbEntity', 8, layer(ring.label),
        100, 'AcDbPolyline', 90, ring.points.length, 70, 1);
      for (const [x, y] of ring.points) add(10, coord(x), 20, coord(y));
    }
    add(0, 'ENDSEC', 0, 'SECTION', 2, 'OBJECTS',
      0, 'DICTIONARY', 5, objects.root, 330, '0', 100, 'AcDbDictionary', 281, 1,
      3, 'ACAD_GROUP', 350, objects.groups, 3, 'ACAD_LAYOUT', 350, objects.layouts,
      3, 'ACAD_PLOTSTYLENAME', 350, objects.plotStyles,
      0, 'DICTIONARY', 5, objects.groups, 330, objects.root, 100, 'AcDbDictionary', 281, 1,
      0, 'ACDBDICTIONARYWDFLT', 5, objects.plotStyles, 330, objects.root,
      100, 'AcDbDictionary', 281, 1, 3, 'Normal', 350, objects.normalPlotStyle,
      100, 'AcDbDictionaryWithDefault', 340, objects.normalPlotStyle,
      0, 'ACDBPLACEHOLDER', 5, objects.normalPlotStyle, 330, objects.plotStyles,
      0, 'DICTIONARY', 5, objects.layouts, 330, objects.root, 100, 'AcDbDictionary', 281, 1);
    for (const { layout, title } of spaces) add(3, title, 350, layout);
    for (const [tab, { layout, title, record }] of spaces.entries()) {
      add(0, 'LAYOUT', 5, layout, 330, objects.layouts,
        100, 'AcDbPlotSettings', 1, '', 2, 'none', 4, '', 6, '',
        40, 0, 41, 0, 42, 0, 43, 0, 44, 210, 45, 297,
        46, 0, 47, 0, 48, 0, 49, 0, 140, 0, 141, 0, 142, 1, 143, 1,
        70, tab === 0 ? 1024 : 0, 72, 1, 73, 0, 74, 5, 7, '',
        75, 16, 76, 0, 77, 2, 78, 300, 147, 1, 148, 0, 149, 0,
        100, 'AcDbLayout', 1, title, 70, 1, 71, tab,
        10, 0, 20, 0, 11, 210, 21, 297, 12, 0, 22, 0, 32, 0,
        14, 1e20, 24, 1e20, 34, 1e20, 15, -1e20, 25, -1e20, 35, -1e20,
        146, 0, 13, 0, 23, 0, 33, 0, 16, 1, 26, 0, 36, 0, 17, 0, 27, 1, 37, 0,
        76, 1, 330, record);
    }
    add(0, 'ENDSEC', 0, 'EOF');
    return lines.join('\r\n') + '\r\n';
  }

  return { defaults, units, area, bounds, trace, preprocess, transform, dxf, luminance, boxBlur };
}
globalThis.PNGDXF = createGeometry();

