(() => {
  const memory = document.getElementById('memory');
  if (!memory) return;
  const tablist = memory.querySelector('.bw-memory__tabs');
  const tabs = [...tablist.querySelectorAll('button')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));

  const quote = panels[0].querySelector('blockquote');
  const original = document.createElement('span');
  original.className = 'memory-quote-text';
  original.textContent = quote.textContent;
  const overlay = document.createElement('span');
  overlay.className = 'memory-quote-reveal';
  overlay.setAttribute('aria-hidden', 'true');
  quote.replaceChildren(original, overlay);

  const replay = document.createElement('button');
  replay.type = 'button';
  replay.className = 'memory-quote-replay';
  replay.textContent = '重播示例';
  quote.closest('figure').querySelector('figcaption').append(replay);

  const letters = [...original.textContent];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let pending = true;
  let onScreen = false;
  let timer;

  function finish() {
    clearInterval(timer);
    quote.classList.remove('is-typing');
    overlay.textContent = '';
  }

  function playWhenVisible() {
    if (!pending || !onScreen || document.hidden || panels[0].hidden) return;
    pending = false;
    finish();
    if (motion.matches) return;
    let count = 1;
    overlay.textContent = letters[0];
    quote.classList.add('is-typing');
    timer = setInterval(() => {
      if (++count >= letters.length) finish();
      else overlay.textContent = letters.slice(0, count).join('');
    }, 50);
  }

  function select(index, animate = false) {
    tabs.forEach((tab, i) => {
      const selected = i === index;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[i].hidden = !selected;
    });
    finish();
    pending = index === 0 && animate;
    playWhenVisible();
  }

  tablist.setAttribute('role', 'tablist');
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', event => select(i, event.detail > 0));
    tab.addEventListener('keydown', event => {
      let index;
      switch (event.key) {
        case 'ArrowLeft': index = (i + tabs.length - 1) % tabs.length; break;
        case 'ArrowRight': index = (i + 1) % tabs.length; break;
        case 'Home': index = 0; break;
        case 'End': index = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      select(index);
      tabs[index].focus();
    });
  });

  replay.addEventListener('click', () => {
    pending = true;
    playWhenVisible();
  });
  memory.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) {
      pending = false;
      finish();
    }
  });
  memory.addEventListener('keydown', () => {
    pending = false;
    finish();
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) finish();
    else playWhenVisible();
  });
  motion.addEventListener('change', finish);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      onScreen = entries[entries.length - 1].isIntersecting;
      if (onScreen) playWhenVisible();
      else finish();
    }).observe(quote);
  } else {
    onScreen = true;
  }
  select(0, 'IntersectionObserver' in window);
  tablist.hidden = false;
})();
