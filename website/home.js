(() => {
  const views = {
    welcome: {
      file: 'welcome-workspace.webp', width: 1916, height: 1227,
      title: '新会话',
      caption: '选择工作区和工作模式，从本地项目开始新会话。',
      alt: 'Bob Work 新会话窗口。左侧是工作区和工具，右侧可选择工作区、工作模式并输入任务。'
    },
    search: {
      file: 'task-search-full.webp', width: 2560, height: 1640,
      title: '联网检索',
      caption: '查找 Node.js 24 的发布资料，在回复中核对三个来源。',
      alt: 'Bob Work 完整窗口。会话中显示 Node.js 24 的查询词和三个来源链接。'
    },
    delivery: {
      file: 'logo-workspace.webp', width: 1922, height: 1241,
      title: '项目交付',
      caption: '40 款 Logo 的设计索引、交付文件和图稿预览。',
      alt: 'Bob Work 完整三栏窗口。左侧选择项目，中间是 40 款 Logo 的设计索引和压缩包，右侧预览第 33 至 40 款方案。'
    }
  };
  const tour = document.querySelector('.bw-tour');
  const shot = document.querySelector('#tour-shot');
  const choices = [...tour.querySelectorAll('[data-view]')];
  const magnifiers = [...tour.querySelectorAll('[data-zoom]')];
  const caption = document.querySelector('#tour-caption');
  const play = document.querySelector('#tour-play');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let selected = 'delivery';
  let timer = 0;
  let firstTour = true;
  let shotTransition;
  function showView(name) {
    if (name === selected) return;
    selected = name;
    const view = views[name];
    const path = './assets/' + view.file;
    shot.width = view.width;
    shot.height = view.height;
    shot.alt = view.alt;
    shot.src = path;
    caption.textContent = view.caption;
    magnifiers.forEach(link => { link.href = path; });
    choices.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === name)));
    shotTransition?.cancel();
    shot.decode().then(() => {
      if (selected === name && !motion.matches) {
        shotTransition = shot.animate([{opacity: .55}, {opacity: 1}], {duration: 300, easing: 'ease-out'});
      }
    }).catch(() => {});
  }
  function stop() {
    clearTimeout(timer);
    timer = 0;
    play.dataset.playing = 'false';
    caption.setAttribute('aria-live','polite');
    play.querySelector('.play-label').textContent = '播放导览';
  }
  function advance() {
    const i = choices.findIndex(button => button.dataset.view === selected);
    const next = (i + 1) % choices.length;
    showView(choices[next].dataset.view);
    if (next === choices.length - 1) stop();
    else timer = setTimeout(advance, 4500);
  }
  function begin(automatic) {
    firstTour = false;
    if (!automatic && selected === choices.at(-1).dataset.view) showView(choices[0].dataset.view);
    timer = setTimeout(advance, automatic ? 7500 : 4500);
    play.dataset.playing = 'true';
    caption.setAttribute('aria-live','off');
    play.querySelector('.play-label').textContent = '暂停导览';
  }
  choices.forEach(button => button.addEventListener('click', () => {
    firstTour = false;
    stop();
    showView(button.dataset.view);
  }));
  play.addEventListener('click', () => {
    if (timer) return stop();
    begin(false);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) stop(); }).observe(tour);
  new IntersectionObserver(([entry]) => {
    if (firstTour && entry.isIntersecting && !document.hidden && !motion.matches) begin(true);
  }, {threshold: 1}).observe(play);
  tour.querySelector('.bw-tour__views').hidden = false;
  play.hidden = false;

  const dialog = document.querySelector('#bw-viewer');
  const canvas = dialog.querySelector('.bw-viewer__canvas');
  const large = document.querySelector('#viewer-shot');
  const zoom = document.querySelector('#viewer-zoom');
  let trigger;
  function scale() {
    if (!dialog.open || !large.naturalWidth) return;
    const fit = Math.min(canvas.clientWidth, canvas.clientHeight * large.naturalWidth / large.naturalHeight);
    large.style.width = (fit * Number(zoom.value) / 100) + 'px';
    dialog.querySelector('output').textContent = zoom.value + '%';
  }
  magnifiers.forEach(link => link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !dialog.showModal) return;
    event.preventDefault();
    firstTour = false;
    stop();
    trigger = link;
    large.src = link.href;
    large.alt = shot.alt;
    dialog.querySelector('strong').textContent = 'Bob Work · ' + views[selected].title;
    zoom.value = 100;
    dialog.showModal();
    scale();
    canvas.scrollTo(0, 0);
    document.querySelector('#close-viewer').focus();
  }));
  large.addEventListener('load', scale);
  zoom.addEventListener('input', scale);
  window.addEventListener('resize', scale);
  document.querySelector('#close-viewer').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => trigger?.focus({preventScroll: true}));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });

  const commands = document.querySelector('#commands');
  const requirements = document.querySelector('#requirements');
  const baseCommand = 'git clone https://github.com/d100000/BobWork.git';
  const setups = {
    workspace: {code: commands.textContent, requirements: requirements.textContent},
    tauri: {
      code: [baseCommand, 'cd BobWork', 'pnpm install --frozen-lockfile', 'pnpm dev'].join('\n'),
      requirements: '需要 Node.js 22.12.0、pnpm 10.12.3、Rust 1.95 和 Tauri 2 开发依赖。项目对话还需配置 Harness 运行时。'
    }
  };
  const copy = document.querySelector('#copy-command');
  const label = copy.querySelector('span');
  const status = document.querySelector('#copy-status');
  let reset;
  function clearCopy() {
    clearTimeout(reset);
    label.textContent = '复制命令';
    status.textContent = '';
  }
  const modes = [...document.querySelectorAll('[data-setup]')];
  modes.forEach(button => button.addEventListener('click', () => {
    const mode = setups[button.dataset.setup];
    commands.textContent = mode.code;
    requirements.textContent = mode.requirements;
    modes.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
    clearCopy();
  }));
  const menu = document.querySelector('.bw-launch__options');
  menu.hidden = false;
  document.querySelectorAll('[data-start-mode]').forEach(link => link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const button = modes.find(option => option.dataset.setup === link.dataset.startMode);
    button.click();
    menu.open = false;
    button.focus({preventScroll: true});
  }));
  document.addEventListener('click', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  menu.addEventListener('keydown', event => {
    if (menu.open && event.key === 'Escape') {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  document.querySelector('.bw-setup__switch').hidden = false;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    clearCopy();
    const text = commands.textContent;
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; }
    catch {
      if (commands.textContent !== text) return;
      const range = document.createRange();
      range.selectNodeContents(commands);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      try { copied = document.execCommand('copy'); } catch { /* The selection remains available for manual copying. */ }
      if (copied) selection.removeAllRanges();
    }
    if (commands.textContent !== text) return;
    label.textContent = copied ? '已复制' : '请手动复制';
    status.textContent = copied ? '启动命令已复制' : '命令已选中，可使用系统复制操作';
    reset = setTimeout(clearCopy, 2400);
  });

  const links = [...document.querySelectorAll('.bw-nav nav a')];
  const sections = links.map(link => document.querySelector(link.hash));
  const nav = document.querySelector('.bw-nav');
  const hero = document.querySelector('.bw-hero');
  const launch = document.querySelector('.bw-launch');
  let updating = false;
  function currentChapter() {
    updating = false;
    const top = nav.offsetHeight + 80;
    nav.classList.toggle('is-floating',launch.getBoundingClientRect().bottom < top);
    if (!motion.matches && window.scrollY < hero.offsetHeight + 80) {
      hero.style.setProperty('--sky-offset', Math.min(26, window.scrollY * .06) + 'px');
    }
    const last = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const current = last ? sections.at(-1) : sections.filter(section => section.getBoundingClientRect().top <= top).at(-1);
    links.forEach((link,i) => {
      if (sections[i] === current) link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    });
  }
  function scheduleUpdate() {
    if (updating) return;
    updating = true;
    requestAnimationFrame(currentChapter);
  }
  document.addEventListener('scroll',scheduleUpdate,{passive: true});
  window.addEventListener('resize',scheduleUpdate);
  currentChapter();
  new IntersectionObserver(([entry]) => hero.classList.toggle('is-offscreen',!entry.isIntersecting)).observe(hero);
  const chapterRows = ['.bw-memory__intro','.bw-memory__tabs','.bw-memory__panel:not([hidden])',
    '.image-studio-header','.image-studio-layout','.bw-deliverables__files','.bw-deliverables__previews',
    '.bw-start__intro','.bw-setup'];
  const reveal = new IntersectionObserver(entries => {
    entries.filter(entry => entry.isIntersecting).sort((a,b) => a.target.compareDocumentPosition(b.target) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).forEach((entry,i) => {
      reveal.unobserve(entry.target);
      if (motion.matches) return;
      entry.target.animate([{opacity: 0, transform: 'translateY(18px)'}, {opacity: 1, transform: 'translateY(0)'}],
        {duration: 620, delay: i * 70, easing: 'cubic-bezier(.2,.7,.24,1)', fill: 'backwards'});
    });
  }, {rootMargin: '0px 0px -4% 0px'});
  document.querySelectorAll(chapterRows.join(',')).forEach(row => reveal.observe(row));
  motion.addEventListener('change',() => {
    stop();
    if (motion.matches) {
      hero.style.removeProperty('--sky-offset');
      document.getAnimations().forEach(animation => animation.cancel());
    }
  });
})();
