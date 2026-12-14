const frame = document.querySelector('iframe');
const assert = (value, message) => { if (!value) throw Error(message); };
const waitFor = async (condition, label) => {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > 5000) throw Error('Timed out: ' + label);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
frame.addEventListener('load', async () => {
  const results = document.getElementById('results');
  const log = [];
  try {
    const w = frame.contentWindow, d = frame.contentDocument;
    assert(d?.getElementById('sample'), 'Open via a static server or allow same-origin file access in the test browser.');
    const get = key => d.getElementById(key);
    const edit = (id, value) => {
      get(id).value = value;
      get(id).dispatchEvent(new w.Event('input'));
    };
    let blob, filename;
    const originalURL = w.URL.createObjectURL;
    const originalClick = w.HTMLAnchorElement.prototype.click;
    w.URL.createObjectURL = function (value) {
      if (value.type === 'application/dxf') blob = value;
      return originalURL.call(this, value);
    };
    w.HTMLAnchorElement.prototype.click = function () { filename = this.download; };
    try {
      const ready = () => get('state').value === 'Ready to export' && !get('export').disabled;
      get('sample').click();
      await waitFor(ready, 'sample traces in standalone HTML');
      assert(get('sourceSize').value === '480 × 360 px', 'Original PNG dimensions');
      const svg = get('drawing'), initial = svg.getAttribute('viewBox');
      get('zoomIn').click();
      assert(svg.getAttribute('viewBox') !== initial, 'Zoom changes view');
      get('fit').click();
      assert(svg.getAttribute('viewBox') === initial, 'Fit restores view');
      get('vertices').click();
      assert(svg.querySelectorAll('path').length === 2, 'Vertex marker overlay');
      get('vertices').click();
      log.push('PASS example PNG, vector preview, zoom, fit and markers');

      const baseOutline = svg.querySelector('[data-layer]').getAttribute('d');
      get('optimise').click();
      await waitFor(ready, 'edge optimisation');
      assert(svg.querySelector('[data-layer]').getAttribute('d') !== baseOutline, 'Optimised outline changes');
      assert(get('statHoles').textContent === '1', 'Optimised gear retains its hole');
      log.push('PASS edge optimisation updates the exported preview');

      get('lock').click();
      edit('width', 127);
      edit('height', 63.5);
      edit('unit', 'in');
      await waitFor(ready, 'output dimensions');
      assert(Number(get('width').value) === 5 && Number(get('height').value) === 2.5, 'Unit conversion');
      assert(get('statDimensions').textContent === '5 × 2.5 in', 'Scaled report');
      edit('mode', 'color');
      edit('colors', 2);
      await waitFor(ready, 'multicolour processing');
      assert(svg.querySelectorAll('[data-layer]').length === 2, 'Two colour preview layers');
      get('shade').click();
      await waitFor(ready, 'solid colour fills');
      assert(svg.querySelectorAll('[data-hatch]').length >= 2, 'Solid fill preview');
      get('export').click();
      assert(filename === 'gear-example.dxf' && blob instanceof w.Blob, 'Named DXF download');
      const content = await blob.text();
      assert(/\$INSUNITS\r\n70\r\n1\r\n/.test(content), 'DXF inches');
      assert(content.includes('\r\nHATCH\r\n') && content.includes('\r\nSOLID\r\n'), 'DXF solid hatches');

      const drawn = Array.from(svg.querySelectorAll('[data-layer]')).flatMap(path =>
        path.getAttribute('d').split('Z').filter(Boolean).map(ring =>
          ring.slice(1).split('L').map(pair => {
            const [x, y] = pair.split(' ').map(Number);
            return [x, -y];
          })));
      const entities = content.split('2\r\nENTITIES\r\n')[1].split('0\r\nENDSEC\r\n')[0];
      const exported = entities.split('0\r\nLWPOLYLINE\r\n').slice(1).map(entity =>
        Array.from(entity.matchAll(/(?:^|\r\n)10\r\n([^\r\n]+)\r\n20\r\n([^\r\n]+)/g),
          match => [Number(match[1]), Number(match[2])]));
      const keys = rings => rings.map(ring => JSON.stringify(ring)).sort();
      assert(JSON.stringify(keys(drawn)) === JSON.stringify(keys(exported)), 'SVG and DXF vertices are identical');
      log.push('PASS units, dimensions, multicolour layers and exact DXF-to-SVG parity');

      get('reset').click();
      await waitFor(ready, 'reset');
      assert(get('lock').checked && get('unit').value === 'mm' && get('mode').value === 'mono' &&
        !get('optimise').checked && !get('shade').checked, 'Default settings');
      const canvas = d.createElement('canvas');
      canvas.width = 30;
      canvas.height = 20;
      canvas.getContext('2d').fillRect(5, 3, 20, 10);
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      let transfer = new w.DataTransfer();
      transfer.items.add(new w.File([png], 'dropped.png', { type: 'image/png' }));
      get('drop').dispatchEvent(new w.DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
      await waitFor(() => ready() && get('fileLabel').textContent === 'dropped.png', 'drop import');
      assert(get('statVertices').textContent === '4' && get('statDimensions').textContent === '100 × 50 mm',
        'Drop PNG dimensions and simplified square');

      transfer = new w.DataTransfer();
      transfer.items.add(new w.File([png], 'selected.png', { type: 'image/png' }));
      get('file').files = transfer.files;
      get('file').dispatchEvent(new w.Event('change'));
      await waitFor(() => ready() && get('fileLabel').textContent === 'selected.png', 'file input import');
      assert(!w.performance.getEntriesByType('resource').some(entry => /^https?:/.test(entry.name)),
        'The standalone app loads no HTTP resources');
      log.push('PASS reset, drag and drop, file selection and no HTTP resources');
    } finally {
      w.URL.createObjectURL = originalURL;
      w.HTMLAnchorElement.prototype.click = originalClick;
    }
  } catch (error) {
    log.push('FAIL ' + error.message);
  }
  window.browserResult = log;
  results.textContent = log.join('\n');
  document.title = log.some(line => line.startsWith('FAIL')) ? 'FAIL — Browser tests' : 'PASS — Browser tests';
});

