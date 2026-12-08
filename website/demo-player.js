// Each showcase owns its playback state. Switching a step by hand cancels automatic advance.
window.createBobDemo = function ({ root, viewport, mount, name, stages, render, onPause, delay = 3300 }) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let index = 0, playing = false, started = false, finished = false;
  let waiting = true, visible = false, remaining = delay, due = 0, timer;

  const bar = document.createElement('div');
  bar.className = 'bw-demo-controls';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', name + '演示控制');
  bar.innerHTML = '<button type="button" class="bw-demo-toggle"></button><span class="bw-demo-stage"></span><button type="button" class="bw-demo-replay">重播演示</button>';
  mount.append(bar);
  const toggle = bar.querySelector('.bw-demo-toggle');
  const status = bar.querySelector('.bw-demo-stage');
  function update() {
    toggle.textContent = playing ? '暂停演示' : finished ? '再看一次' : started ? '继续播放' : '播放演示';
    toggle.dataset.playing = String(playing);
    status.textContent = (index + 1) + ' / ' + stages.length + ' · ' + stages[index];
    bar.querySelector('.bw-demo-replay').hidden = !started || finished;
  }

  function schedule() {
    clearTimeout(timer);
    due = performance.now() + remaining;
    timer = setTimeout(() => {
      if (index < stages.length - 1) {
        show(index + 1, true);
      } else {
        playing = false;
        finished = true;
        update();
      }
    }, remaining);
  }

  function show(next, animate) {
    clearTimeout(timer);
    index = next;
    remaining = delay;
    finished = false;
    render(index, animate && !motion.matches);
    update();
    if (playing) schedule();
  }

  function pause() {
    if (playing) remaining = Math.max(0, due - performance.now());
    clearTimeout(timer);
    playing = false;
    onPause?.();
    update();
  }

  function choose(next, animate = true) {
    waiting = false;
    pause();
    started = true;
    show(next, animate);
  }

  function play(fromStart) {
    waiting = false;
    const first = !started;
    started = true;
    playing = true;
    if (fromStart || finished || first) show(0, true);
    else { update(); schedule(); }
  }
  function tryStart() {
    if (waiting && visible && !document.hidden && !motion.matches) play(true);
  }
  function stopForInput(event) {
    waiting = false;
    if (bar.contains(event.target)) return;
    pause();
  }

  toggle.addEventListener('click', () => playing ? pause() : play(false));
  bar.querySelector('.bw-demo-replay').addEventListener('click', () => play(true));
  root.addEventListener('pointerdown', stopForInput);
  root.addEventListener('focusin', stopForInput);
  document.addEventListener('visibilitychange', () => document.hidden ? pause() : tryStart());
  motion.addEventListener('change', () => motion.matches ? pause() : tryStart());
  window.addEventListener('pagehide', pause);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.intersectionRatio >= 0.36;
      if (!entry.isIntersecting) pause();
      else tryStart();
    }, { threshold: [0, 0.36] }).observe(viewport);
  }
  show(0, false);
  return { choose, pause };
};
