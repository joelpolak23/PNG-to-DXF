/* Deterministic Canvas fixtures shared by tests and example generation. */
const fixtures = {
  square(ctx) { ctx.fillRect(8, 8, 32, 32); },
  triangle(ctx) { polygon(ctx, [[8, 53], [51, 53], [8, 11]]); },
  circle(ctx) { disk(ctx, 32, 32, 22); },
  annulus(ctx) { disk(ctx, 32, 32, 25); clearDisk(ctx, 32, 32, 11); },
  disconnected(ctx) { ctx.fillRect(3, 7, 16, 20); ctx.fillRect(31, 40, 22, 13); },
  nested(ctx) {
    ctx.fillRect(4, 4, 56, 56); ctx.clearRect(13, 13, 38, 38);
    ctx.fillRect(22, 22, 20, 20); ctx.clearRect(28, 28, 8, 8);
  },
  letters(ctx) {
    ctx.fillRect(8, 5, 26, 54); ctx.clearRect(14, 12, 12, 13); ctx.clearRect(14, 34, 12, 17);
    ctx.fillRect(40, 5, 16, 54); ctx.clearRect(44, 11, 8, 42);
  },
  transparent(ctx) { ctx.fillStyle = '#fff'; ctx.fillRect(5, 13, 30, 15); },
  whiteLogo(ctx) {
    ctx.fillStyle = '#1b2026'; ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#fff'; ctx.fillRect(7, 19, 28, 19);
  },
  antialias(ctx) {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#102e31'; disk(ctx, 30.6, 29.35, 23.4);
    ctx.fillStyle = '#fff'; disk(ctx, 30.6, 29.35, 9.1);
  },
  colour(ctx) {
    ctx.fillStyle = '#ef4b2f'; ctx.fillRect(5, 11, 26, 40);
    ctx.fillStyle = '#168f81'; ctx.fillRect(31, 11, 24, 40);
    ctx.fillStyle = '#153c76'; ctx.fillRect(11, 18, 12, 15);
  },
  boundary(ctx) { polygon(ctx, [[0, 0], [64, 0], [64, 12], [21, 12], [21, 64], [0, 64]]); },
  noise(ctx) { ctx.fillRect(18, 18, 24, 24); ctx.fillRect(3, 4, 1, 1); ctx.fillRect(58, 59, 1, 1); }
};

function polygon(ctx, points) {
  ctx.beginPath();
  points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function disk(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();
}

function clearDisk(ctx, x, y, radius) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  disk(ctx, x, y, radius);
  ctx.restore();
}

function fixture(name) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#102e31';
  fixtures[name](ctx);
  return { canvas, source: { width: 64, height: 64, rgba: ctx.getImageData(0, 0, 64, 64).data } };
}

