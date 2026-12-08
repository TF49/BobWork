(() => {
  const root = document.getElementById('task-gallery');
  if (!root) return;

  const scenarios = [
    {
      id: 'notes',
      title: '整理会议纪要',
      file: 'meeting-notes.md',
      prompt: '把会议转写整理成纪要，把已确认的安排和待确认事项分开。',
      source: '会议转写.txt',
      action: '读取会议转写',
      reply: '我把发布安排和负责人写进了纪要。预算还没定，已单独列出。',
      document: `
        <h3>发布筹备会纪要</h3>
        <h4>已确认的安排</h4>
        <ul>
          <li>小周周四前完成中文文案。</li>
          <li>小林周五核对最终版本。</li>
        </ul>
        <h4>待确认事项</h4>
        <p>宣传预算待财务确认，再安排投放。</p>`
    },
    {
      id: 'review',
      title: '审查代码改动',
      file: 'review.md',
      prompt: '看一下当前改动，标出需要调整的位置，写一份简短的审查记录。',
      source: 'git diff',
      action: '查看工作区改动',
      reply: '我检查了列表渲染的改动，把空列表时的显示问题和修复建议写进了审查记录。',
      document: `
        <h3>列表页改动审查</h3>
        <h4>发现一处边界情况</h4>
        <p><code>src/List.tsx · 42</code></p>
        <p>空数组也会进入列表分支，页面上只剩一个表头。</p>
        <h4>建议修改</h4>
        <p>按条目数量判断，无数据时显示空状态。</p>`
    },
    {
      id: 'weekly',
      title: '汇总本周进展',
      file: 'weekly.md',
      prompt: '根据工作日志写一份周报，列出已完成的工作和下周要跟进的事。',
      source: '工作日志.md',
      action: '读取本周工作日志',
      reply: '本周完成了两项交付，移动端验收安排在下周。我按进度整理好了。',
      document: `
        <h3>项目周报</h3>
        <h4>本周已完成</h4>
        <ul>
          <li>上线新版搜索筛选。</li>
          <li>更新新成员入门文档。</li>
        </ul>
        <h4>下周计划</h4>
        <p>在移动端验收搜索流程，并跟进反馈。</p>`
    }
  ];

  function panel(scenario, index) {
    return `
      <div class="tg-slide" role="tabpanel" id="tg-panel-${scenario.id}"
        aria-labelledby="tg-tab-${scenario.id}" ${index ? 'inert' : ''}>
        <div class="tg-conversation">
          <div class="tg-section-label"><span class="tg-chat-mark" aria-hidden="true"></span>示例对话</div>
          <div class="tg-bubble">${scenario.prompt}</div>
          <div class="tg-speaker"><img class="tg-avatar" src="./assets/bob-work.svg" alt="" width="24" height="24">Bob Work</div>
          <p class="tg-answer">${scenario.reply}</p>
          <div class="tg-trace">
            <div><i aria-hidden="true"></i><span>${scenario.action}</span><code>${scenario.source}</code></div>
            <div><i aria-hidden="true"></i><span>写入文件</span><code>${scenario.file}</code></div>
          </div>
        </div>
        <div class="tg-desk">
          <article class="tg-paper" aria-label="示例产物 ${scenario.file}">
            <div class="tg-filename"><span class="tg-file-mark" aria-hidden="true"></span>${scenario.file}</div>
            <div class="tg-document">${scenario.document}</div>
          </article>
        </div>
      </div>`;
  }

  root.innerHTML = `
    <div class="tg-tabs" role="tablist" aria-label="任务场景">
      ${scenarios.map(({ id, title }, i) => `<button type="button" role="tab" id="tg-tab-${id}"
        aria-controls="tg-panel-${id}" aria-selected="${i === 0}" tabindex="${i ? -1 : 0}">${title}</button>`).join('')}
    </div>
    <div class="tg-track" tabindex="0" role="region" aria-label="任务演示，可使用左右方向键切换">
      ${scenarios.map(panel).join('')}
    </div>
    <div class="tg-controls">
      <div class="tg-dots" role="group" aria-label="选择演示">
        ${scenarios.map(({ title }, i) => `<button class="tg-dot" type="button" aria-label="转到${title}"
          aria-pressed="${i === 0}"><span><i></i></span></button>`).join('')}
      </div>
      <button type="button" class="tg-playback"><span aria-hidden="true"></span></button>
    </div>`;

  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const slides = [...root.querySelectorAll('[role="tabpanel"]')];
  const dots = [...root.querySelectorAll('.tg-dot')];
  const track = root.querySelector('.tg-track');
  const playback = root.querySelector('.tg-playback');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const duration = 8500;
  let active = 0;
  let elapsed = 0;
  let lastFrame = 0;
  let frame = 0;
  let playing = !reducedMotion.matches;
  let visible = false;
  let scrolling = false;
  let scrollTimer;
  let target = null;

  function playbackLabel() {
    const label = playing ? '暂停自动播放' : '播放任务演示';
    playback.dataset.playing = String(playing);
    playback.setAttribute('aria-label', label);
    playback.title = label;
  }

  function updateControls(index) {
    active = index;
    elapsed = 0;
    root.style.setProperty('--tg-progress', '0');
    slides.forEach((slide, i) => {
      const selected = i === index;
      slide.inert = !selected;
      tabs[i].setAttribute('aria-selected', String(selected));
      tabs[i].tabIndex = selected ? 0 : -1;
      dots[i].setAttribute('aria-pressed', String(selected));
    });
  }

  function tick(now) {
    elapsed += lastFrame ? now - lastFrame : 0;
    lastFrame = now;
    root.style.setProperty('--tg-progress', String(Math.min(elapsed / duration, 1)));
    if (elapsed >= duration) {
      goTo((active + 1) % slides.length);
      return;
    }
    frame = requestAnimationFrame(tick);
  }

  function syncClock() {
    cancelAnimationFrame(frame);
    lastFrame = 0;
    if (visible && playing && !document.hidden && !scrolling) {
      frame = requestAnimationFrame(tick);
    }
  }

  function pause() {
    playing = false;
    playbackLabel();
    syncClock();
  }

  function goTo(index) {
    if (index === active && !scrolling) return;
    target = index;
    updateControls(index);
    track.scrollTo({ left: slides[index].offsetLeft, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    syncClock();
  }

  function choose(index) {
    pause();
    goTo(index);
  }

  function handleKey(event) {
    const next = {
      ArrowRight: (active + 1) % slides.length,
      ArrowLeft: (active + slides.length - 1) % slides.length,
      Home: 0,
      End: slides.length - 1
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(next);
    if (event.currentTarget !== track) tabs[next].focus({ preventScroll: true });
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => choose(i));
    tab.addEventListener('keydown', handleKey);
    dots[i].addEventListener('click', () => choose(i));
  });
  track.addEventListener('keydown', handleKey);
  track.addEventListener('focus', pause);
  root.querySelector('.tg-tabs').addEventListener('focusin', pause);
  track.addEventListener('pointerdown', () => {
    target = null;
    pause();
  });

  function settleScroll() {
    scrolling = false;
    const index = slides.reduce((nearest, slide, i) =>
      Math.abs(track.scrollLeft - slide.offsetLeft) < Math.abs(track.scrollLeft - slides[nearest].offsetLeft) ? i : nearest, 0);
    if (index !== active) {
      if (target === null) pause();
      updateControls(index);
    }
    target = null;
    syncClock();
  }

  track.addEventListener('scroll', () => {
    if (!scrolling) {
      scrolling = true;
      syncClock();
    }
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(settleScroll, 140);
  }, { passive: true });
  playback.addEventListener('click', () => {
    playing = !playing;
    playbackLabel();
    syncClock();
  });
  document.addEventListener('visibilitychange', syncClock);
  reducedMotion.addEventListener('change', event => {
    if (event.matches) pause();
  });
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && entry.intersectionRatio >= 0.3;
    syncClock();
  }, { threshold: [0, 0.3] });
  observer.observe(track);
  playbackLabel();
})();
