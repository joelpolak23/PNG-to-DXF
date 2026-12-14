/* Contour cleanup and the cached conversion pipeline. */
function createProcessing(geometry) {
  const { area, bounds, trace, transform, preprocess, units, dxf } = geometry;
  const equal = (a, b) => a[0] === b[0] && a[1] === b[1];
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  function removeNoise(labels, width, minimum) {
    if (minimum <= 1) return;
    const seen = new Uint8Array(labels.length);
    const queue = new Int32Array(labels.length);
    for (let i = 0; i < labels.length; i++) {
      const label = labels[i];
      if (!label || seen[i]) continue;
      let end = 1;
      queue[0] = i;
      seen[i] = 1;
      function visit(index) {
        if (!seen[index] && labels[index] === label) {
          seen[index] = 1;
          queue[end++] = index;
        }
      }
      for (let pos = 0; pos < end; pos++) {
        const next = queue[pos], x = next % width;
        if (x) visit(next - 1);
        if (x < width - 1) visit(next + 1);
        visit(next - width);
        visit(next + width);
      }
      if (end < minimum) for (let pos = 0; pos < end; pos++) labels[queue[pos]] = 0;
    }
  }

  function clean(points) {
    const distinct = points.filter((p, i) => !equal(p, points[(i + 1) % points.length]));
    return distinct.filter((p, i) => cross(distinct[(i + distinct.length - 1) % distinct.length],
      p, distinct[(i + 1) % distinct.length]) !== 0);
  }

  function anchors(points) {
    // Keep the extrema so optimisation never changes the specified scale.
    const indices = [0, 0, 0, 0];
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i];
      if (x < points[indices[0]][0]) indices[0] = i;
      if (y < points[indices[1]][1]) indices[1] = i;
      if (x > points[indices[2]][0]) indices[2] = i;
      if (y > points[indices[3]][1]) indices[3] = i;
    }
    return [...new Set([0, ...indices, Math.floor(points.length / 2)])].sort((a, b) => a - b);
  }

  function smooth(points, strength) {
    const fixed = new Set(anchors(points));
    return points.map((p, i) => {
      if (fixed.has(i)) return p;
      const prev = points[(i + points.length - 1) % points.length], next = points[(i + 1) % points.length];
      // Keep corners with two substantial straight runs. Limit the movement
      // of staircase corners to less than half a pixel along either axis.
      const before = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      const after = Math.hypot(p[0] - next[0], p[1] - next[1]);
      if (Math.min(before, after) >= 3) return p;
      const dx = (prev[0] + next[0]) / 2 - p[0], dy = (prev[1] + next[1]) / 2 - p[1];
      const factor = strength * Math.min(0.6, 0.45 / Math.hypot(dx, dy));
      return factor ? [p[0] + dx * factor, p[1] + dy * factor] : p;
    });
  }

  function simplify(points, epsilon, sx, sy) {
    if (!epsilon) return points;
    const fixed = anchors(points), keep = new Uint8Array(points.length);
    // RDP on open spans between fixed anchors, measured in drawing units.
    // The stack avoids recursion limits. Abruptly expensive rings keep their vertices.
    const stack = fixed.map((start, i) => [start, fixed[i + 1] ?? points.length]);
    let budget = Math.max(20000, points.length * 40);
    for (const index of fixed) keep[index] = 1;
    while (stack.length) {
      const [start, end] = stack.pop();
      const a = points[start], b = points[end % points.length];
      const dx = (b[0] - a[0]) * sx, dy = (b[1] - a[1]) * sy;
      const length = dx * dx + dy * dy;
      let furthest = -1, max = epsilon * epsilon;
      for (let i = start + 1; i < end; i++) {
        if (--budget < 0) return points;
        const x = (points[i][0] - a[0]) * sx, y = (points[i][1] - a[1]) * sy;
        const t = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / length)) : 0;
        const distance = (x - t * dx) ** 2 + (y - t * dy) ** 2;
        if (distance > max) { max = distance; furthest = i; }
      }
      if (furthest >= 0) {
        keep[furthest] = 1;
        stack.push([start, furthest], [furthest, end]);
      }
    }
    return points.filter((_, i) => keep[i]);
  }

  function overlaps(a, b) {
    return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
  }

  function intersect(a, b, c, d) {
    if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
    return Math.sign(cross(a, b, c)) * Math.sign(cross(a, b, d)) <= 0 &&
      Math.sign(cross(c, d, a)) * Math.sign(cross(c, d, b)) <= 0;
  }

  function contains(points, [x, y]) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[i], [bx, by] = points[j];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  }

  function sameFrame(a, b) {
    return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
  }

  function safeCandidate(candidate, ring, rings, budget, preserveFrame = true) {
    const frame = bounds([candidate]);
    if (candidate.length < 3 || Math.sign(area(candidate)) !== Math.sign(ring.signedArea) ||
        Math.abs(area(candidate)) < Math.abs(ring.signedArea) * 0.5 ||
        (preserveFrame && !sameFrame(frame, ring.frame))) return false;

    // Conservatively keep the raster outline if topology cannot be verified
    // within the budget. Bounding boxes reject unrelated contours quickly.
    for (let i = 0; i < candidate.length; i++) {
      const a = candidate[i], b = candidate[(i + 1) % candidate.length];
      for (let j = i + 2; j < candidate.length; j++) {
        if (i === 0 && j === candidate.length - 1) continue;
        if (--budget.left < 0 || intersect(a, b, candidate[j], candidate[(j + 1) % candidate.length])) return false;
      }
    }
    for (const other of rings) {
      if (--budget.left < 0) return false;
      if (other === ring || (!overlaps(ring.frame, other.frame) && !overlaps(frame, other.frame))) continue;
      const points = other.points;
      for (let i = 0; i < candidate.length; i++) for (let j = 0; j < points.length; j++) {
        if (--budget.left < 0 || intersect(candidate[i], candidate[(i + 1) % candidate.length],
          points[j], points[(j + 1) % points.length])) return false;
      }
      if (contains(candidate, points[0]) !== contains(ring.points, points[0]) ||
          contains(points, candidate[0]) !== contains(points, ring.points[0])) return false;
    }
    return true;
  }

  function createEdgeSampler(source, settings, maskAlpha, removedMatte, palette) {
    const { rgba, width, height } = source;
    const alphaOnly = maskAlpha && settings.alpha;
    // Threshold at the same half-step as the integer grayscale mask.
    const cutoff = alphaOnly ? 127.5 : removedMatte ? 0.5 :
      settings.threshold + (settings.invert ? -0.5 : 0.5);
    const directions = removedMatte ? palette.map(colour => colour && [1, 3, 5].map((index, channel) =>
      parseInt(colour.slice(index, index + 2), 16) - removedMatte[channel])) : null;
    function value(x, y, label) {
      const i = (Math.floor(y) * width + Math.floor(x)) * 4;
      if (alphaOnly) return rgba[i + 3];
      const a = rgba[i + 3] / 255;
      if (directions) {
        const [r, g, b] = directions[label];
        const rgb = [rgba[i], rgba[i + 1], rgba[i + 2]].map((channel, index) =>
          (settings.alpha ? channel : channel * a + 255 * (1 - a)) - removedMatte[index]);
        return (rgb[0] * r + rgb[1] * g + rgb[2] * b) / (r * r + g * g + b * b);
      }
      return geometry.luminance(rgba[i], rgba[i + 1], rgba[i + 2]) * a + 255 * (1 - a);
    }
    return (a, b, label) => {
      const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
      const dx = b[1] - a[1], dy = a[0] - b[0];
      if (x === 0 || x === width || y === 0 || y === height ||
          settings.blur || (settings.mode === 'color' && !alphaOnly && !directions)) return [x, y];
      const inside = value(x - dx / 2, y - dy / 2, label), outside = value(x + dx / 2, y + dy / 2, label);
      const higherInside = alphaOnly || directions || settings.invert;
      const crosses = higherInside ? inside >= cutoff && outside < cutoff : inside < cutoff && outside >= cutoff;
      const offset = crosses ? (cutoff - inside) / (outside - inside) - 0.5 : 0;
      return [x + dx * offset, y + dy * offset];
    };
  }

  function fitRasterEdge(raw, ring, sampleEdge) {
    const n = raw.length;
    const crossings = raw.map((point, i) => sampleEdge(point, raw[(i + 1) % n], ring.label));
    const vertices = new Map(raw.map((point, i) => [point, i]));
    const fixed = new Uint8Array(n);
    const corner = new Map();
    const points = ring.points;
    for (let i = 0; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length], b = points[i];
      const c = points[(i + 1) % points.length];
      const before = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      const after = Math.abs(c[0] - b[0]) + Math.abs(c[1] - b[1]);
      if (Math.min(before, after) < 3) continue;
      const index = vertices.get(b);
      const prev = crossings[(index + n - 1) % n], next = crossings[index];
      // Intersect the horizontal and vertical edge positions at a supported corner.
      corner.set(index, a[0] === b[0] ? [prev[0], next[1]] : [next[0], prev[1]]);
      fixed[index] = 1;
    }
    const path = crossings.map((next, i) => {
      const prev = crossings[(i + n - 1) % n];
      return corner.get(i) ?? [(prev[0] + next[0]) / 2, (prev[1] + next[1]) / 2];
    });
    const radius = n < 36 ? 1 : n < 100 ? 2 : 3;
    return path.map(([x, y], i) => {
      if (fixed[i]) return path[i];
      let dx = 0, dy = 0, weight = radius + 1;
      for (const direction of [-1, 1]) for (let j = 1; j <= radius; j++) {
        const index = (i + n + direction * j) % n;
        const w = radius + 1 - j;
        dx += (path[index][0] - x) * w;
        dy += (path[index][1] - y) * w;
        weight += w;
        if (fixed[index]) break;
      }
      const limit = Math.max(weight, Math.hypot(dx, dy) / 0.55);
      return [x + dx / limit, y + dy / limit];
    });
  }

  function optimize(raw, imageWidth, imageHeight, settings, sampleEdge) {
    const unique = new Set();
    const rings = [];
    let original = 0, rejected = 0;
    for (const ring of raw) {
      if (Math.abs(ring.signedArea) < settings.area) continue;
      const points = clean(ring.points);
      if (points.length < 3 || !ring.signedArea) { rejected++; continue; }
      let first = 0;
      for (let i = 1; i < points.length; i++) {
        if (points[i][0] < points[first][0] || (points[i][0] === points[first][0] &&
          points[i][1] < points[first][1])) first = i;
      }
      const key = ring.label + ':' + points.slice(first).concat(points.slice(0, first)).join(';');
      if (unique.has(key)) { rejected++; continue; }
      unique.add(key);
      original += ring.points.length;
      rings.push({ ...ring, points, frame: bounds([points]), raw: sampleEdge ? ring.points : undefined });
    }
    const scale = transform(rings, imageWidth, imageHeight, settings);
    const mmPerUnit = units[settings.unit][0];
    const budget = { left: 2500000 };
    let preserved = 0, fitted = 0;
    if (sampleEdge) for (const ring of rings) {
      // Keep dots and tiny counters, and retain identical colour interfaces.
      if (ring.shared || Math.min(ring.frame.width, ring.frame.height) <= 2) continue;
      const path = fitRasterEdge(ring.raw, ring, sampleEdge);
      const epsilon = ring.raw.length < 36 ? 0.20 : ring.raw.length < 100 ? 0.31 : 0.40;
      const candidate = clean(simplify(path, epsilon, 1, 1));
      if (safeCandidate(candidate, ring, rings, budget, false)) {
        ring.points = candidate;
        ring.frame = bounds([candidate]);
        fitted++;
      } else preserved++;
    }
    for (const ring of rings) delete ring.raw;
    // A one-pixel cap prevents large tolerances from erasing narrow raster detail.
    const tolerance = Math.min(settings.tolerance / mmPerUnit, Math.min(scale.sx, scale.sy));
    if (tolerance || settings.smooth) for (const ring of rings) {
      if (ring.shared) continue;
      const rounded = settings.smooth ? smooth(ring.points, settings.smooth) : ring.points;
      const reduced = clean(simplify(rounded, tolerance, scale.sx, scale.sy));
      const changed = reduced.length !== ring.points.length ||
        reduced.some((point, i) => !equal(point, ring.points[i]));
      if (!changed) continue;
      if (safeCandidate(reduced, ring, rings, budget)) ring.points = reduced;
      else preserved++;
    }
    return { rings, original, preserved, rejected, fitted };
  }

  function makeFills(contours) {
    const byLabel = new Map(), fills = [], holes = [];
    for (const ring of contours) {
      const frame = bounds([ring.points]);
      if (ring.hole) {
        holes.push({ ...ring, frame });
        continue;
      }
      const fill = { label: ring.label, loops: [ring.points] };
      const entry = { fill, frame, area: Math.abs(area(ring.points)) };
      if (!byLabel.has(ring.label)) byLabel.set(ring.label, []);
      byLabel.get(ring.label).push(entry);
      fills.push(fill);
    }
    const skipped = new Set();
    for (const hole of holes) {
      let parent;
      const b = hole.frame;
      for (const outer of byLabel.get(hole.label) ?? []) {
        const a = outer.frame;
        if ((parent && outer.area >= parent.area) || b.minX < a.minX || b.maxX > a.maxX ||
            b.minY < a.minY || b.maxY > a.maxY) continue;
        if (hole.points.some(point => contains(outer.fill.loops[0], point))) parent = outer;
      }
      if (parent) parent.fill.loops.push(hole.points);
      else skipped.add(hole.label);
    }
    return { fills: fills.filter(fill => !skipped.has(fill.label)), skipped };
  }

  function createPipeline(segment = preprocess) {
    let image, lastKey, traced;
    return (source, settings) => {
      const { rgba, width, height } = source;
      const key = JSON.stringify([settings.mode, settings.threshold, settings.invert, settings.alpha,
        settings.blur, settings.noise, settings.colors, settings.removeMatte]);
      if (source !== image || key !== lastKey) {
        const segmented = segment(rgba, width, height, settings);
        removeNoise(segmented.labels, width, settings.noise);
        const contours = trace(segmented.labels, width, height);
        traced = { ...segmented, labels: undefined, contours };
        image = source;
        lastKey = key;
      }
      const { palette, contours, maskAlpha, removedMatte } = traced;
      const sampleEdge = settings.optimise ?
        createEdgeSampler(source, settings, maskAlpha, removedMatte, palette) : undefined;
      const { rings, original, preserved, rejected, fitted } = optimize(contours, width, height, settings, sampleEdge);
      const model = transform(rings, width, height, settings);
      const multicolour = settings.mode === 'color';
      const shading = settings.shade ? makeFills(model.contours) : { fills: [], skipped: new Set() };
      model.fills = shading.fills;
      model.shaded = settings.shade;
      const file = model.contours.length ? dxf(model, settings.unit, palette, multicolour) : '';
      const warnings = [];
      if (shading.skipped.size) warnings.push('Some layers kept outlines only because their hatch holes could not be assigned.');
      if (preserved) warnings.push('Some contour adjustments were skipped to preserve geometry.');
      if (settings.optimise && !fitted && rings.length) warnings.push('Edge optimisation found no contours it could safely refit.');
      if (rejected) warnings.push(rejected + ' duplicate or degenerate contour(s) removed.');
      if (!file) warnings.push('No contours found. Adjust preprocessing or the minimum sizes.');
      return { ...model, palette, multicolour, maskAlpha, file, original, warnings,
        vertices: model.contours.reduce((sum, ring) => sum + ring.points.length, 0),
        holes: model.contours.filter(ring => ring.hole).length };
    };
  }
  return { clean, contains, intersect, simplify, optimize, removeNoise, createPipeline };
}

