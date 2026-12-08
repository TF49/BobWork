(() => {
  const views = {
    delivery: {
      title: '设计交付', file: 'logo-workspace.webp', width: 1922, height: 1241,
      alt: 'Bob Work 完整三栏窗口。左侧选择项目，中间是 40 款 Logo 的设计索引和压缩包，右侧预览第 33 至 40 款方案。',
      steps: [
        {caption: '打开含有 40 款 Logo 的项目，查看这次任务的设计索引。', bounds: [24,23,29,13]},
        {caption: '在右侧预览第 33 至 40 款图稿，逐个比较配色和造型。', bounds: [56,35,43.3,40]},
        {caption: '回到会话，可以看到更新后的设计索引和整套 PNG 压缩包。', bounds: [24,59,28.5,21]}
      ]
    },
    illustration: {
      title: '插画过程', width: 2560, height: 1640,
      steps: [
        {file: 'task-sent-full.webp', caption: '用户写下橘猫、红围巾、咖啡馆和水彩风格，发起插画任务。', bounds: [54,10,35,8], alt: 'Bob Work 完整工作区，显示用户提交的橘猫插画请求及任务记录。'},
        {file: 'task-running-full.webp', caption: 'Bob Work 调用图像工具，生成进度显示在同一段对话里。', bounds: [33,21,55,39], alt: 'Bob Work 完整工作区，展示插画生成中的工具调用与进度。'},
        {file: 'task-result-full.webp', caption: '插画生成完成，PNG 预览直接出现在会话里。', bounds: [33,26,30,46], alt: 'Bob Work 完整工作区，展示生成好的橘猫水彩插画及图片文件。'}
      ]
    },
    welcome: {
      title: '新会话', file: 'welcome-workspace.webp', width: 1916, height: 1227,
      alt: 'Bob Work 新会话完整窗口，左侧工作区列表，中央可选择工作区和工作模式。',
      steps: [
        {caption: '选择工作区，指定这次任务要用的项目目录。', bounds: [32,44,12,5]},
        {caption: '在同一个窗口选择工作模式，输入需要完成的任务。', bounds: [32,49,57,15]}
      ]
    },
    search: {
      title: '联网检索', file: 'task-search-full.webp', width: 2560, height: 1640,
      alt: 'Bob Work 完整窗口，会话里列出 Node.js 24 的查询词和三个来源链接。',
      steps: [
        {caption: '让 Bob Work 查找 Node.js 24 的发布资料。', bounds: [32,19,57,17]},
        {caption: '展开检索结果，在回复里核对三个来源链接。', bounds: [33,40,49,22]}
      ]
    }
  };
  const tour = document.querySelector('.bw-tour');
  const shot = document.querySelector('#tour-shot');
  const focusBox = tour.querySelector('.bw-tour__focus');
  const choices = [...tour.querySelectorAll('[data-view]')];
  const magnifiers = [...tour.querySelectorAll('[data-zoom]')];
  const caption = document.querySelector('#tour-caption');
  const count = document.querySelector('#tour-count');
  const play = document.querySelector('#tour-play');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let selected = 'delivery', step = 0, timer = 0;
  let autoPending = true, finished = false;
  function showStep() {
    const scene = views[selected];
    const frame = scene.steps[step];
    const path = './assets/' + (frame.file || scene.file);
    if (shot.getAttribute('src') !== path) {
      shot.width = scene.width;
      shot.height = scene.height;
      shot.src = path;
      shot.decode().then(() => {
        if (!motion.matches && shot.getAttribute('src') === path) {
          shot.animate([{opacity: .5}, {opacity: 1}], {duration: 300, easing: 'ease-out'});
        }
      }).catch(() => {});
    }
    shot.alt = frame.alt || scene.alt;
    magnifiers.forEach(link => { link.href = path; });
    choices.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === selected)));
    caption.textContent = frame.caption;
    count.textContent = (step + 1) + ' / ' + scene.steps.length;
    const [left, top, width, height] = frame.bounds;
    Object.assign(focusBox.style,{left: left+'%',top: top+'%',width: width+'%',height: height+'%'});
    focusBox.hidden = false;
  }
  function stop() {
    clearTimeout(timer);
    timer = 0;
    play.dataset.playing = 'false';
    play.querySelector('.play-label').textContent = finished ? '重播导览' : '播放导览';
    caption.setAttribute('aria-live','polite');
  }
  function advance() {
    if (step === views[selected].steps.length - 1) {
      finished = true;
      return stop();
    }
    step++;
    showStep();
    timer = setTimeout(advance, 2700);
  }
  function begin() {
    autoPending = false;
    if (finished) step = 0;
    finished = false;
    play.dataset.playing = 'true';
    play.querySelector('.play-label').textContent = '暂停导览';
    caption.setAttribute('aria-live','off');
    showStep();
    timer = setTimeout(advance, 2700);
  }
  choices.forEach(button => button.addEventListener('click', () => {
    autoPending = false;
    selected = button.dataset.view;
    step = 0;
    finished = false;
    stop();
    if (motion.matches) showStep();
    else begin();
  }));
  play.addEventListener('click', () => { if (timer) stop(); else begin(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) stop();
    else if (autoPending && !document.hidden && !motion.matches) begin();
  }).observe(tour.querySelector('.bw-tour__tools'));
  tour.querySelector('.bw-tour__views').hidden = false;
  play.hidden = false;
  count.hidden = false;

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
    autoPending = false;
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
  menu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => { menu.open = false; }));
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
  const download = nav.querySelector('.bw-nav__download');
  const chapters = nav.querySelector('.bw-nav__chapters');
  nav.classList.add('is-ready');
  let updating = false;
  function currentChapter() {
    updating = false;
    const compact = innerWidth <= 740;
    const height = compact ? 56 : 68;
    const distance = height + 156 - launch.getBoundingClientRect().bottom;
    const fraction = Math.max(0, Math.min(1, distance / 156));
    const progress = motion.matches ? Number(fraction > .5) : fraction * fraction * (3 - 2 * fraction);
    const wide = Math.min(1280, innerWidth - (compact ? 24 : 64));
    const narrow = Math.min(innerWidth - 18, compact ? 320 : 420);
    const folded = progress >= (compact ? .15 : .44);
    nav.style.setProperty('--dock-progress',progress.toFixed(3));
    nav.style.setProperty('--dock-width',(wide + (narrow-wide)*progress).toFixed(1)+'px');
    nav.style.setProperty('--dock-height',(height - (compact ? 10 : 17)*progress).toFixed(1)+'px');
    nav.style.setProperty('--dock-pad',((compact ? 12 : 17)*progress).toFixed(1)+'px');
    nav.style.setProperty('--dock-radius',(28*progress).toFixed(1)+'px');
    nav.style.setProperty('--dock-y',((compact ? 6 : 9)*progress).toFixed(1)+'px');
    nav.style.setProperty('--chapters-opacity',Math.max(0,1-progress/(compact ? .15 : .44)).toFixed(2));
    nav.classList.toggle('is-floating',folded);
    chapters.inert = folded;
    download.hidden = !folded;
    const top = height + 80;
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
    '.bw-install__inner','.bw-start__intro','.bw-setup'];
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
    scheduleUpdate();
    if (motion.matches) {
      document.getAnimations().filter(animation => animation instanceof CSSAnimation && animation.animationName === 'bw-enter').forEach(animation => animation.cancel());
    }
  });
})();
