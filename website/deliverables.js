(() => {
  const list = document.querySelector('.bw-deliverables__list');
  if (!list || !window.createBobDemo) return;
  const root = list.closest('.bw-deliverables');
  const tabs = [...list.querySelectorAll('a')];
  const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
  if (!tabs.length || panels.some(panel => !panel)) return;

  function render(index, animate) {
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
      panels[i].hidden = i !== index;
    });
    const crop = panels[index].querySelector('.bw-deliverables__crop');
    if (animate) crop.animate([
      { opacity: 0.25, clipPath: 'inset(0 0 45% 0)', transform: 'translateY(9px) scale(.95)' },
      { opacity: 1, clipPath: 'inset(0)', transform: 'none' }
    ], { duration: 540, easing: 'cubic-bezier(.22,.7,.25,1)' });
  }
  const previews = root.querySelector('.bw-deliverables__previews');
  const player = window.createBobDemo({
    root, viewport: previews, mount: previews, name: '文件交付',
    stages: ['预览 PNG 总览', '查看索引改动', '查看 ZIP 附件'], render
  });

  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-orientation', 'vertical');
  tabs.forEach((tab, index) => {
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels[index].id);
    panels[index].setAttribute('role', 'tabpanel');
    panels[index].setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      player.choose(index);
    });
    tab.addEventListener('keydown', event => {
      const next = {
        ArrowDown: (index + 1) % tabs.length,
        ArrowUp: (index + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1, ' ': index
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      player.choose(next, false);
      tabs[next].focus();
    });
  });

  function selectFromHash() {
    const index = tabs.findIndex(tab => tab.hash === location.hash);
    if (index >= 0) player.choose(index, false);
  }
  selectFromHash();
  window.addEventListener('hashchange', selectFromHash);
})();
