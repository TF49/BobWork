const screens = {
  skills: {
    file: './assets/skills.webp',
    title: 'Bob Work 技能广场',
    alt: 'Bob Work 客户端中的周报整理、会议纪要、代码审查和提交说明四个技能。',
    caption: 'Bob Work 桌面客户端 · 技能广场，截图使用内置预览数据。'
  },
  image: {
    file: './assets/image-edit-full.webp',
    title: 'Harness 图像编辑',
    alt: 'Harness 会话根据参考图将窗外改成夜景，保留橘猫和红围巾，并返回 PNG 文件。',
    caption: 'Harness 桌面工作区 · 保留橘猫和窗边构图，将窗外改成夜景。'
  }
};
const stageImage = document.querySelector('#screen-preview');
const openShot = document.querySelector('#open-shot');
const caption = document.querySelector('#screen-caption');
let screen = screens.skills;

function selectScreen(key) {
  screen = screens[key];
  stageImage.src = screen.file;
  stageImage.alt = screen.alt;
  openShot.href = screen.file;
  caption.textContent = screen.caption;
  document.querySelectorAll('[data-screen]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.screen === key));
  });
}
document.querySelectorAll('[data-screen]').forEach(button => {
  button.addEventListener('click', () => selectScreen(button.dataset.screen));
});
selectScreen('skills');

const viewer = document.querySelector('#viewer');
const viewerImage = document.querySelector('#viewer-image');
const viewport = document.querySelector('.viewer-scroll');
const zoom = document.querySelector('#zoom');
function sizeImage() {
  if (!viewer.open || !viewerImage.naturalWidth) return;
  const fit = Math.min(viewport.clientWidth, viewport.clientHeight * viewerImage.naturalWidth / viewerImage.naturalHeight);
  const width = fit * Number(zoom.value) / 100;
  viewerImage.style.width = width + 'px';
  document.querySelector('#zoom-output').textContent = zoom.value + '%';
}
let viewerTrigger;
function showShot(event, file, alt, title) {
  if (typeof viewer.showModal !== 'function' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  viewerTrigger = event.currentTarget;
  viewerImage.src = file;
  viewerImage.alt = alt;
  document.querySelector('#viewer-title').textContent = title;
  zoom.value = 100;
  viewer.showModal();
  sizeImage();
  viewport.scrollTo(0, 0);
  document.querySelector('#close-viewer').focus();
}
openShot.addEventListener('click', event => showShot(event, screen.file, screen.alt, screen.title));
const heroImage = document.querySelector('.hero-shot img');
document.querySelectorAll('.hero-shot a').forEach(link => {
  link.addEventListener('click', event => showShot(event, link.href, heroImage.alt, 'Bob Work · 40 款 Logo 设计'));
});
stageImage.addEventListener('click', () => openShot.click());
viewerImage.addEventListener('load', sizeImage);
zoom.addEventListener('input', sizeImage);
window.addEventListener('resize', sizeImage);
document.querySelector('#close-viewer').addEventListener('click', () => viewer.close());
viewer.addEventListener('close', () => viewerTrigger?.focus({ preventScroll: true }));
viewer.addEventListener('click', event => {
  if (event.target !== viewer) return;
  const box = viewer.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) viewer.close();
});

const clone = 'git clone https://github.com/d100000/BobWork.git';
const setups = {
  desktop: {
    commands: [clone, 'cd BobWork', 'pnpm install --frozen-lockfile', 'pnpm dev'],
    description: '桌面端需要 Node.js 22.12.0、pnpm 10.12.3、Rust 1.95 和 Tauri 2 开发依赖。使用对话功能还需配置 Harness 运行时。'
  },
  harness: {
    commands: [clone, 'cd BobWork/harness', 'pnpm install --frozen-lockfile', 'pnpm run dev:desktop'],
    description: 'Harness 工作区使用 pnpm 11.28.5，Node.js 版本范围为 ^24.22.3 或 >=26.13.1。首次启动会下载运行组件并构建界面。'
  }
};
const commands = document.querySelector('#commands');
const copyButton = document.querySelector('#copy-command');
const copyLabel = copyButton.querySelector('span');
const copyResult = document.querySelector('#copy-result');
let copyTimer;
function resetCopy() {
  clearTimeout(copyTimer);
  copyLabel.textContent = '复制';
  copyResult.textContent = '';
}
document.querySelectorAll('[data-setup]').forEach(button => {
  button.addEventListener('click', () => {
    const setup = setups[button.dataset.setup];
    document.querySelectorAll('[data-setup]').forEach(choice => {
      choice.setAttribute('aria-pressed', String(choice === button));
    });
    commands.textContent = setup.commands.join('\n');
    document.querySelector('#setup-description').textContent = setup.description;
    resetCopy();
  });
});
copyButton.addEventListener('click', async () => {
  resetCopy();
  const content = commands.textContent;
  let copied = false;
  try {
    await navigator.clipboard.writeText(content);
    copied = true;
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(commands);
    selection.removeAllRanges();
    selection.addRange(range);
    copied = document.execCommand('copy');
    if (copied) selection.removeAllRanges();
  }
  if (content !== commands.textContent) return;
  copyLabel.textContent = copied ? '已复制' : '请手动复制';
  copyResult.textContent = copied ? '已复制启动命令' : '命令已选中，请使用系统复制操作';
  copyTimer = setTimeout(resetCopy, 2400);
});

const chapterLinks = [...document.querySelectorAll('.sections a')];
const chapters = chapterLinks.map(link => document.querySelector(link.hash));
function markChapter() {
  const top = document.querySelector('.topbar').getBoundingClientRect().bottom + 55;
  let current = chapters.filter(section => section.getBoundingClientRect().top <= top).at(-1);
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) current = chapters.at(-1);
  chapterLinks.forEach((link, index) => {
    if (chapters[index] === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
}
window.addEventListener('scroll', markChapter, { passive: true });
window.addEventListener('resize', markChapter);
markChapter();
