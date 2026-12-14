/* Logo-oriented palette fitting in a 5-bit RGB histogram. */
function createColourSegmentation(geometry) {
  const empty = 65535;
  const keyFor = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  const hex = value => Math.round(value).toString(16).padStart(2, '0');
  const distance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

  function similarInk(a, b) {
    const separation = distance(a, b);
    if (separation < 48 ** 2) return true;
    if (separation > 95 ** 2 || Math.max(...a) - Math.min(...a) < 45 ||
        Math.max(...b) - Math.min(...b) < 45) return false;
    // Compare chroma direction separately from brightness to group a modest
    // gradient in one ink without treating red and neutral lettering alike.
    const ar = 2 * a[0] - a[1] - a[2], ag = Math.sqrt(3) * (a[1] - a[2]);
    const br = 2 * b[0] - b[1] - b[2], bg = Math.sqrt(3) * (b[1] - b[2]);
    return ar * br + ag * bg > 0.975 * Math.hypot(ar, ag) * Math.hypot(br, bg);
  }

  function similarKeys(a, b, tolerance) {
    if (a === b) return true;
    if (b === empty || b === undefined) return false;
    return Math.abs((a >> 10) - (b >> 10)) <= tolerance &&
      Math.abs(((a >> 5) & 31) - ((b >> 5) & 31)) <= tolerance &&
      Math.abs((a & 31) - (b & 31)) <= tolerance;
  }

  function borderColour(keys, width, height, bins) {
    const counts = new Map();
    let total = 0, dominant;
    const add = key => {
      if (key === empty) return;
      total++;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (dominant === undefined || count > counts.get(dominant)) dominant = key;
    };
    for (let x = 0; x < width; x++) {
      add(keys[x]);
      if (height > 1) add(keys[(height - 1) * width + x]);
    }
    for (let y = 1; y < height - 1; y++) {
      add(keys[y * width]);
      if (width > 1) add(keys[y * width + width - 1]);
    }
    if (dominant === undefined) return null;
    const rgb = bins[dominant].rgb;
    let support = 0;
    for (const [key, count] of counts) if (distance(rgb, bins[key].rgb) <= 24 ** 2) support += count;
    return support >= total * 0.85 ? rgb : null;
  }

  // Project a pixel onto the matte-to-ink colour segment. On a flat
  // antialiased edge this estimates coverage and detects intermediate shades.
  function blend(rgb, matte, ink, result) {
    const r = ink[0] - matte[0], g = ink[1] - matte[1], b = ink[2] - matte[2];
    const x = rgb[0] - matte[0], y = rgb[1] - matte[1], z = rgb[2] - matte[2];
    const length = r * r + g * g + b * b;
    const coverage = length ? Math.max(0, Math.min(1, (x * r + y * g + z * b) / length)) : 0;
    result.coverage = coverage;
    result.error = (x - r * coverage) ** 2 + (y - g * coverage) ** 2 + (z - b * coverage) ** 2;
  }

  function quantize(rgba, width, height, settings) {
    const count = new Uint32Array(32768), core = new Uint32Array(count.length);
    const sums = Array.from({ length: 3 }, () => new Float64Array(count.length));
    const keys = new Uint16Array(width * height);
    let maskAlpha = false;
    for (let i = 0; i < keys.length; i++) {
      const offset = i * 4, opacity = rgba[offset + 3] / 255;
      if (settings.alpha && opacity < 0.5) {
        keys[i] = empty;
        maskAlpha = true;
        continue;
      }
      const r = settings.alpha ? rgba[offset] : Math.round(rgba[offset] * opacity + 255 * (1 - opacity));
      const g = settings.alpha ? rgba[offset + 1] : Math.round(rgba[offset + 1] * opacity + 255 * (1 - opacity));
      const b = settings.alpha ? rgba[offset + 2] : Math.round(rgba[offset + 2] * opacity + 255 * (1 - opacity));
      const key = keyFor(r, g, b);
      keys[i] = key;
      count[key]++;
      sums[0][key] += r; sums[1][key] += g; sums[2][key] += b;
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === empty) continue;
      const x = i % width;
      if (similarKeys(key, x ? keys[i - 1] : key, 1) &&
          similarKeys(key, x + 1 < width ? keys[i + 1] : key, 1) &&
          similarKeys(key, i >= width ? keys[i - width] : key, 1) &&
          similarKeys(key, i + width < keys.length ? keys[i + width] : key, 1)) core[key]++;
    }

    const indexed = Array(count.length), bins = [];
    for (let key = 0; key < count.length; key++) if (count[key]) {
      const bin = { key, score: core[key], count: count[key], rgb: sums.map(values => values[key] / count[key]) };
      indexed[key] = bin;
      bins.push(bin);
    }
    const labels = new Uint8Array(keys.length), palette = [null];
    if (!bins.length) return { labels, palette, maskAlpha };

    // A transparent canvas already defines its own background. On an opaque
    // image a strong border consensus can serve as the matte for edge fitting.
    let matte = maskAlpha ? null : borderColour(keys, width, height, indexed);
    if (matte && !bins.some(bin => distance(bin.rgb, matte) > 24 ** 2)) matte = null;
    const removeMatte = Boolean(matte && settings.removeMatte);
    const inks = [];
    const projection = { coverage: 0, error: 0 };
    const candidates = bins.filter(bin => !matte || distance(bin.rgb, matte) > 24 ** 2);
    candidates.sort((a, b) => b.score - a.score || b.count - a.count);
    const hasCore = candidates.some(bin => bin.score > 0);
    const limit = settings.colors - (matte && !removeMatte ? 1 : 0);
    for (const bin of candidates) {
      if (inks.length >= limit) break;
      if (hasCore && !bin.score) continue;
      const redundant = inks.some(ink => {
        if (similarInk(bin.rgb, ink)) return true;
        if (!matte) return false;
        blend(bin.rgb, matte, ink, projection);
        return projection.error < 20 ** 2 && projection.coverage > 0;
      });
      if (!redundant) inks.push(bin.rgb);
    }

    const matteLabel = matte && !removeMatte ? palette.push('#' + matte.map(hex).join('')) - 1 : 0;
    const inkLabels = inks.map(rgb => palette.push('#' + rgb.map(hex).join('')) - 1);
    const lookup = new Uint8Array(count.length);
    for (const bin of bins) {
      let best = Infinity, label = matteLabel;
      if (matte && distance(bin.rgb, matte) <= 16 ** 2) {
        lookup[bin.key] = matteLabel;
        continue;
      }
      for (let i = 0; i < inks.length; i++) {
        let error = distance(bin.rgb, inks[i]), inkLabel = inkLabels[i];
        if (matte) {
          blend(bin.rgb, matte, inks[i], projection);
          error = projection.error + (1 - projection.coverage) ** 2;
          if (projection.coverage < 0.5) inkLabel = matteLabel;
        }
        if (error < best) { best = error; label = inkLabel; }
      }
      lookup[bin.key] = label;
    }
    for (let i = 0; i < keys.length; i++) if (keys[i] !== empty) labels[i] = lookup[keys[i]];

    // Iterated four-neighbour majority smoothing does not create intermediate
    // colours or change the foreground footprint.
    const next = settings.blur ? new Uint8Array(labels.length) : null;
    for (let pass = 0; pass < settings.blur; pass++) {
      for (let i = 0; i < labels.length; i++) {
        const x = i % width, label = labels[i];
        if (!label) continue;
        const above = labels[i - width], below = labels[i + width];
        const left = x ? labels[i - 1] : 0, right = x < width - 1 ? labels[i + 1] : 0;
        next[i] = above && above === below && (above === left || above === right) ? above :
          left && left === right && (left === above || left === below) ? left : label;
      }
      labels.set(next);
    }
    return { labels, palette, maskAlpha, removedMatte: removeMatte ? matte : null };
  }

  return (rgba, width, height, settings) => settings.mode === 'color' ?
    quantize(rgba, width, height, settings) : geometry.preprocess(rgba, width, height, settings);
}

