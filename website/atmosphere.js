(() => {
  const horizon = document.querySelector('.bw-horizon');
  if (!horizon) return;
  const hero = horizon.closest('.bw-hero');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  horizon.append(canvas);

  const toggle = document.querySelector('[data-atmosphere-toggle]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let playing = !motion.matches;
  let inView = hero.getBoundingClientRect().bottom > 0 && hero.getBoundingClientRect().top < innerHeight;
  let request = 0;
  let previousTime = 0;
  let elapsed = 0;
  let depth = 0;
  let width = 0;
  let height = 0;
  let distance = 0;
  let mobile = false;
  let brushes = [];

  // Back, middle and front sheets follow separate paths and have different depths.
  const ribbons = [
    {level: .51, amplitude: .18, tilt: -.11, phase: 2.25, breadth: .22, speed: -.58, hue: [221, 230, 225], light: .57},
    {level: .29, amplitude: .13, tilt: -.09, phase: .7, breadth: .18, speed: .75, hue: [201, 219, 230], light: .96},
    {level: .46, amplitude: .21, tilt: .13, phase: 3.95, breadth: .24, speed: .59, hue: [208, 219, 195], light: .84}
  ];

  function makeBrush(ribbon, amount) {
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    // The bright lip falls off into a shadow, then a soft secondary reflection.
    const lip = Math.exp(-amount * 17);
    const reflection = Math.exp(-Math.pow((amount - .53) / .19, 2));
    const light = (15 + 52 * lip + 15 * reflection + 8 * (1 - amount)) * ribbon.light;
    const opacity = (.17 + .73 * Math.pow(1 - amount, .72)) * ribbon.light;
    ribbon.hue.forEach((hue, i) => {
      gradient.addColorStop(i / 2, `hsla(${hue}, 88%, ${light}%, ${opacity})`);
    });
    return gradient;
  }

  function resize() {
    if (!horizon.clientWidth || !horizon.clientHeight) return;
    const nextDistance = Math.min(horizon.clientHeight, innerHeight * (horizon.clientWidth < 700 ? .91 : .96));
    if (width === horizon.clientWidth && height === horizon.clientHeight && distance === nextDistance) return;
    width = horizon.clientWidth;
    height = horizon.clientHeight;
    mobile = width < 700;
    distance = nextDistance;
    const scale = Math.min(mobile ? .94 : 1, 1344 / width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    const strips = mobile ? 38 : 56;
    brushes = ribbons.map(ribbon => Array.from({length: strips},
      (_, i) => makeBrush(ribbon, (i + .5) / strips)));
    paint();
    horizon.dataset.painted = '';
  }

  function sheet(ribbon, colors) {
    const steps = mobile ? 45 : 84;
    const positions = [];
    const phase = ribbon.phase;
    const time = elapsed * ribbon.speed;
    const mobileScale = mobile ? .78 : 1;
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      const arch = Math.sin(x * 7.4 + time + phase);
      const swell = Math.sin(x * 4.5 - time * .61 + phase * 1.7);
      const twist = Math.sin(x * 8.7 + time * .85 + phase * 1.32);
      const mid = ribbon.level + (x - .5) * ribbon.tilt +
        mobileScale * (ribbon.amplitude * arch + .065 * swell);
      positions.push({
        x: x * width,
        y: mid * distance + depth * (ribbon.level + .18),
        breadth: ribbon.breadth * distance * (.26 + .78 * twist),
        curve: distance * .037 * Math.cos(x * 6.7 - time * .81 + phase)
      });
    }
    // Overlap adjacent strips by a subpixel to avoid seams on high-contrast folds.
    const overlap = .36 / Math.max(1, distance * ribbon.breadth);
    for (let i = colors.length - 1; i >= 0; i--) {
      const from = i / colors.length;
      const to = (i + 1) / colors.length + overlap;
      const startBend = Math.sin(from * Math.PI);
      const endBend = Math.sin(to * Math.PI);
      ctx.beginPath();
      for (const p of positions) ctx.lineTo(p.x, p.y + p.breadth * from + p.curve * startBend);
      for (let j = steps; j >= 0; j--) {
        const p = positions[j];
        ctx.lineTo(p.x, p.y + p.breadth * to + p.curve * endBend);
      }
      ctx.closePath();
      ctx.fillStyle = colors[i];
      ctx.fill();
    }
  }

  function paint() {
    if (!brushes.length) return;
    ctx.clearRect(0, 0, width, height);
    ribbons.forEach((ribbon, i) => sheet(ribbon, brushes[i]));
  }

  function frame(now) {
    request = 0;
    const interval = 1000 / (mobile ? 24 : 30);
    if (!previousTime) previousTime = now - interval;
    const delta = now - previousTime;
    if (delta >= interval - .8) {
      elapsed += Math.min(.1, delta / 1000);
      depth = Math.min(125, Math.max(0, -hero.getBoundingClientRect().top) * .24);
      paint();
      previousTime = now;
    }
    schedule();
  }

  function schedule() {
    if (playing && inView && !document.hidden) {
      if (!request) request = requestAnimationFrame(frame);
    } else {
      cancelAnimationFrame(request);
      request = 0;
      previousTime = 0;
    }
  }

  function updatePlayback() {
    if (toggle) {
      toggle.dataset.playing = String(playing);
      toggle.textContent = playing ? '暂停背景动效' : '播放背景动效';
      toggle.hidden = false;
    }
    schedule();
  }

  toggle?.addEventListener('click', () => {
    playing = !playing;
    updatePlayback();
  });
  motion.addEventListener('change', () => {
    playing = !motion.matches;
    updatePlayback();
  });
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    schedule();
  }).observe(horizon);
  new ResizeObserver(resize).observe(horizon);
  document.addEventListener('visibilitychange', schedule);
  resize();
  updatePlayback();
})();
