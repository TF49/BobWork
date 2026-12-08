(() => {
  const studio = document.getElementById('image-studio');
  if (!studio) return;

  const choices = [...studio.querySelectorAll('.image-studio-choice')];
  const display = studio.querySelector('.image-studio-display');
  const picture = studio.querySelector('.image-studio-picture');
  const image = picture.querySelector('img');
  const fullSize = studio.querySelector('.image-studio-original');
  const caption = studio.querySelector('#studio-caption');
  const frameTime = 3400;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let autoStartPending = true;
  let visibleForAutoStart = false;
  let active = 0;
  let playing = false;
  let timer;
  let deadline = 0;
  let remaining = frameTime;
  let started = false;
  let finished = false;
  let revealOnLoad = false;

  const controls = document.createElement('div');
  controls.className = 'image-studio-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '案例播放控制');
  controls.innerHTML = `
    <div class="image-studio-meter" aria-hidden="true"></div>
    <button type="button" class="studio-play"><span class="studio-play-icon" aria-hidden="true"></span><span class="studio-play-label">播放案例</span></button>
    <button type="button" class="studio-restart" hidden>重播案例</button>
    <div class="studio-stepper">
      <button type="button" class="studio-prev" aria-label="上一个案例">←</button>
      <span class="studio-position" aria-live="off"></span>
      <button type="button" class="studio-next" aria-label="下一个案例">→</button>
    </div>`;
  controls.style.setProperty('--frame-time', frameTime + 'ms');
  picture.after(controls);

  const playButton = controls.querySelector('.studio-play');
  const playLabel = controls.querySelector('.studio-play-label');
  const position = controls.querySelector('.studio-position');
  const restart = controls.querySelector('.studio-restart');
  const meter = controls.querySelector('.image-studio-meter');
  const steps = choices.map(() => meter.appendChild(document.createElement('span')));

  studio.querySelector('.image-studio-choices').setAttribute('role', 'tablist');
  display.setAttribute('role', 'tabpanel');
  display.tabIndex = 0;

  function renderControls() {
    playLabel.textContent = playing ? '暂停播放' : finished ? '重播案例' : started ? '继续播放' : '播放案例';
    restart.hidden = !started || finished;
    playButton.classList.toggle('is-playing', playing);
    position.textContent = (active + 1) + ' / ' + choices.length;
    steps.forEach((step, i) => {
      step.classList.toggle('is-past', i < active);
      step.classList.toggle('is-current', i === active);
      step.classList.remove('is-timed');
    });
  }

  function pause() {
    if (playing && deadline) remaining = Math.max(0, deadline - performance.now());
    clearTimeout(timer);
    deadline = 0;
    playing = false;
    renderControls();
  }

  function startTimer() {
    clearTimeout(timer);
    if (!playing || !image.complete || !image.naturalWidth) return;
    deadline = performance.now() + remaining;
    controls.style.setProperty('--frame-time', remaining + 'ms');
    steps[active].classList.add('is-timed');
    timer = setTimeout(() => {
      if (active === choices.length - 1) {
        finished = true;
        pause();
      } else select(active + 1);
    }, remaining);
  }

  function select(index) {
    active = index;
    finished = false;
    deadline = 0;
    remaining = frameTime;
    const choice = choices[index];
    const file = choice.getAttribute('href');
    const title = choice.querySelector('strong').textContent;
    choices.forEach((item, i) => {
      const selected = i === index;
      item.classList.toggle('is-active', selected);
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
    });
    display.setAttribute('aria-labelledby', choice.id);
    image.alt = choice.dataset.alt;
    if (image.getAttribute('src') !== file) {
      revealOnLoad = true;
      image.src = file;
    } else if (playing) {
      reveal();
    }
    picture.href = file;
    picture.setAttribute('aria-label', '在新标签页打开' + title + '原图');
    fullSize.href = file;
    caption.textContent = choice.dataset.caption;
    renderControls();
    startTimer();
  }

  function choose(index) {
    autoStartPending = false;
    pause();
    started = true;
    select(index);
  }

  choices.forEach((choice, i) => {
    choice.setAttribute('role', 'tab');
    choice.setAttribute('aria-controls', display.id);
    choice.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      choose(i);
    });
    choice.addEventListener('keydown', event => {
      const next = {
        ArrowLeft: (i + choices.length - 1) % choices.length,
        ArrowUp: (i + choices.length - 1) % choices.length,
        ArrowRight: (i + 1) % choices.length,
        ArrowDown: (i + 1) % choices.length,
        Home: 0,
        End: choices.length - 1,
        ' ': i
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      choose(next);
      choices[next].focus({ preventScroll: true });
    });
  });

  function play(fromStart) {
    autoStartPending = false;
    started = true;
    playing = true;
    if (fromStart || finished) select(0);
    else { renderControls(); startTimer(); }
  }
  playButton.addEventListener('click', () => playing ? pause() : play(false));
  restart.addEventListener('click', () => play(true));
  controls.querySelector('.studio-prev').addEventListener('click', () => choose((active + choices.length - 1) % choices.length));
  controls.querySelector('.studio-next').addEventListener('click', () => choose((active + 1) % choices.length));
  function reveal() {
    if (!reducedMotion.matches) picture.animate([
      { opacity: .35, clipPath: 'inset(0 0 22% 0)', transform: 'translateY(8px) scale(.98)' },
      { opacity: 1, clipPath: 'inset(0)', transform: 'none' }
    ], { duration: 500, easing: 'cubic-bezier(.22,.7,.25,1)' });
  }
  image.addEventListener('load', () => {
    if (revealOnLoad) reveal();
    revealOnLoad = false;
    startTimer();
  });
  image.addEventListener('error', pause);

  function pauseOnInteraction(event) {
    autoStartPending = false;
    if (playing && !playButton.contains(event.target) && !restart.contains(event.target)) pause();
  }
  studio.addEventListener('focusin', pauseOnInteraction);
  studio.addEventListener('pointerdown', pauseOnInteraction);
  picture.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && playing) pause();
  });
  function tryAutoStart() {
    if (!autoStartPending || !visibleForAutoStart || document.hidden || reducedMotion.matches) return;
    play(true);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
    else tryAutoStart();
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) pause();
    else tryAutoStart();
  });
  window.addEventListener('pagehide', pause);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visibleForAutoStart = entry.intersectionRatio >= 0.35;
      if (!entry.isIntersecting && playing) pause();
      else tryAutoStart();
    }, { threshold: [0, 0.35] }).observe(display);
  }
  select(0);
})();
