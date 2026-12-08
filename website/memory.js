(() => {
  const memory = document.getElementById('memory');
  if (!memory || !window.createBobDemo) return;
  const tablist = memory.querySelector('.bw-memory__tabs');
  const tabs = [...tablist.querySelectorAll('button')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const quote = panels[0].querySelector('blockquote');
  const example = quote.closest('figure');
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
  example.querySelector('figcaption').append(replay);
  const record = document.createElement('div');
  record.className = 'bw-memory__record';
  record.innerHTML = '<span>已记录的项目约定</span><strong>标志文件名使用两位编号，后接方案名。</strong>';
  example.append(record);
  let timer;
  function finishQuote() {
    clearInterval(timer);
    quote.classList.remove('is-typing');
    overlay.textContent = '';
  }
  function typeQuote() {
    const letters = [...original.textContent];
    let count = 1;
    overlay.textContent = letters[0];
    quote.classList.add('is-typing');
    timer = setInterval(() => {
      if (++count >= letters.length) finishQuote();
      else overlay.textContent = letters.slice(0, count).join('');
    }, 48);
  }
  function render(step, animate) {
    const index = Math.max(0, step - 1);
    finishQuote();
    tabs.forEach((tab, i) => {
      const selected = i === index;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[i].hidden = !selected;
    });
    record.hidden = step !== 1;
    if (step === 0 && animate) typeQuote();
    if (animate && step > 0) {
      const detail = step === 1 ? record : panels[index].querySelector('figure');
      detail.animate([{ opacity: 0.3, transform: 'translateY(12px)', clipPath: 'inset(0 0 45% 0)' },
        { opacity: 1, transform: 'none', clipPath: 'inset(0)' }], { duration: 480, easing: 'ease-out' });
    }
  }
  const player = window.createBobDemo({
    root: memory, viewport: memory.querySelector('.bw-memory__inner'), mount: memory.querySelector('.bw-memory__inner'),
    name: '项目记忆', stages: ['输入约定', '保存为记忆', '新对话沿用', '更新约定'], render, onPause: finishQuote
  });
  function chooseTab(i, animate) { player.choose(i === 0 ? 0 : i + 1, animate); }
  tablist.setAttribute('role', 'tablist');
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', event => chooseTab(i, event.detail > 0));
    tab.addEventListener('keydown', event => {
      const index = { ArrowLeft: (i + tabs.length - 1) % tabs.length, ArrowRight: (i + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
      if (index === undefined) return;
      event.preventDefault();
      chooseTab(index, false);
      tabs[index].focus();
    });
  });
  replay.addEventListener('click', () => player.choose(0));
  tablist.hidden = false;
})();
