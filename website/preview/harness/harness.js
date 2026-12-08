(() => {
  const frames = [
    {
      file: 'task-sent.webp',
      time: '00:45',
      caption: '会话已加载生图技能，并调用 generate_image。',
      alt: '会话中可见水彩橘猫的提示词、生图技能和 generate_image 工具调用。'
    },
    {
      file: 'task-running.webp',
      time: '00:53',
      caption: '任务仍在执行，对话区显示经过的时间和调用记录。',
      alt: '同一会话的生成过程，执行状态显示已用 53 秒。'
    },
    {
      file: 'task-result.webp',
      time: '00:56',
      caption: '插图已生成，可从会话打开保存目录。',
      alt: 'Bob Work 会话显示任务已完成，一只戴红围巾的水彩橘猫坐在咖啡馆窗边，下方提供图片保存目录。'
    }
  ];
  const image = document.getElementById('frame');
  const original = document.getElementById('original');
  const time = document.getElementById('frame-time');
  const caption = document.getElementById('frame-caption');
  const stages = [...document.querySelectorAll('[data-frame]')];
  const play = document.getElementById('play');
  let index = frames.length - 1;
  let timer = 0;

  function updatePlayback() {
    const label = timer ? '暂停' : index === frames.length - 1 ? '重播' : '继续';
    play.dataset.playing = String(Boolean(timer));
    play.querySelector('span').textContent = label;
    play.setAttribute('aria-label', label + '任务过程');
  }

  function stop() {
    clearTimeout(timer);
    timer = 0;
    updatePlayback();
  }

  function show(next) {
    index = next;
    const frame = frames[index];
    const source = '../../assets/' + frame.file;
    original.href = source;
    image.alt = frame.alt;
    image.src = source;
    time.textContent = frame.time;
    caption.textContent = frame.caption;
    stages.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    updatePlayback();
  }

  function schedule() {
    timer = window.setTimeout(() => {
      show(index + 1);
      if (index === frames.length - 1) stop();
      else schedule();
    }, 3200);
    updatePlayback();
  }

  function select(next) {
    stop();
    show(next);
  }

  stages.forEach((button, i) => {
    button.addEventListener('click', () => select(i));
    button.addEventListener('keydown', event => {
      const next = {
        ArrowLeft: (i + stages.length - 1) % stages.length,
        ArrowRight: (i + 1) % stages.length,
        Home: 0,
        End: stages.length - 1
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next);
      stages[next].focus({ preventScroll: true });
    });
  });
  play.addEventListener('click', () => {
    if (timer) {
      stop();
      return;
    }
    if (index === frames.length - 1) show(0);
    schedule();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && timer) stop();
    }).observe(document.getElementById('record'));
  }
  document.querySelector('.record-toolbar').hidden = false;

  const copy = document.getElementById('copy');
  const commands = document.getElementById('commands');
  const feedback = document.getElementById('copy-feedback');
  let resetLabel;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    clearTimeout(resetLabel);
    try {
      await navigator.clipboard.writeText(commands.textContent);
      copy.textContent = '已复制';
      feedback.textContent = '启动命令已复制到剪贴板。';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(commands);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copy.textContent = '请手动复制';
      feedback.textContent = '命令已选中，请使用系统复制操作。';
    }
    resetLabel = setTimeout(() => { copy.textContent = '复制命令'; }, 2200);
  });
})();
