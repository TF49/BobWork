{
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 交付文件轮播与用量柱：数据在这里，结构在 HTML 里
  const files = [['W','w','周报.docx','Word 文档'],['X','x','账单.xlsx','Excel 表格'],['PNG','p','poster-01.png','PNG 图片'],['<>','h','index.html','HTML 页面'],['TS','t','format.ts','TypeScript 代码'],['Py','y','analyze.py','Python 脚本'],['PDF','d','纪要.pdf','PDF 文档'],['MD','m','README.md','Markdown 文档']];
  const fc = f => `<div class="fc"><span class="iw"><span class="fi ${f[1]}">${f[0].replace('<','&lt;').replace('>','&gt;')}</span></span><span><b>${f[2]}</b><small>${f[3]}</small></span></div>`;
  document.getElementById('ftr').innerHTML = files.map(fc).join('') + files.map(fc).join('');
  const usage = [38,52,44,61,35,28,57,66,49,72,58,41,63,84];
  document.getElementById('bars').innerHTML = usage.map((v,i)=>`<span class="bar${i===usage.length-1?' td':''}" style="--v:${v}%" data-t="${(0.3+i*0.07).toFixed(2)}"></span>`).join('');

  // 按设计尺寸缩放窗口和动画舞台
  const ro = new ResizeObserver(es => { for (const e of es) e.target.style.setProperty('--k', e.target.clientWidth / +e.target.dataset.w); });
  document.querySelectorAll('[data-w]').forEach(el => ro.observe(el));

  // 卡片时间线：data-t 起、data-u 止，data-type 打字
  const S = [...document.querySelectorAll('.media[data-d]')].map(m => ({
    m, D: +m.dataset.d, P: +m.dataset.p, t: 0, vis: false, paused: false,
    ks: [...m.querySelectorAll('[data-t]')].map(e => ({ e, a: +e.dataset.t, b: e.dataset.u ? +e.dataset.u : 1e9 })),
    ty: [...m.querySelectorAll('[data-type]')].map(e => { const [a, b] = e.dataset.type.split(',').map(Number); return { e, a, b, s: Array.from(e.textContent) }; })
  }));
  const render = st => {
    const t = st.t;
    for (const k of st.ks) k.e.classList.toggle('on', t >= k.a && t < k.b);
    for (const y of st.ty) {
      const p = Math.min(1, Math.max(0, (t - y.a) / (y.b - y.a)));
      const txt = y.s.slice(0, Math.round(p * y.s.length)).join('');
      if (y.e.textContent !== txt) y.e.textContent = txt;
      y.e.classList.toggle('typing', !RM && t >= y.a - 0.4 && t < y.b + 0.8);
    }
    st.m.classList.toggle('fade', !RM && t > st.D - 0.7);
  };
  const snapTo = (st, t) => { st.t = t; st.m.classList.add('snap'); render(st); void st.m.offsetWidth; st.m.classList.remove('snap'); };
  S.forEach(st => snapTo(st, RM ? st.P : 0));

  S.forEach(st => {
    const b = st.m.querySelector('.pause');
    b.addEventListener('click', () => {
      st.paused = !st.paused;
      st.m.classList.toggle('paused', st.paused);
      b.setAttribute('aria-label', st.paused ? '播放动画' : '暂停动画');
    });
  });

  const io = new IntersectionObserver(es => { for (const e of es) { const st = S.find(s => s.m === e.target); if (st) st.vis = e.isIntersecting; } }, { threshold: 0.25 });
  S.forEach(st => io.observe(st.m));

  let last = performance.now();
  const tick = now => {
    const dt = Math.min(1, (now - last) / 1000); last = now;
    if (!RM) for (const st of S) {
      if (!st.vis || st.paused) continue;
      st.t += dt;
      if (st.t >= st.D) snapTo(st, 0); else render(st);
    }
    requestAnimationFrame(tick);
  };
  if (!RM) requestAnimationFrame(tick);

  // 入场
  const rio = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { e.target.classList.add('in'); rio.unobserve(e.target); } }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.rise').forEach(el => RM ? el.classList.add('in') : rio.observe(el));

  // 导航与首屏窗口倾斜
  const hdr = document.getElementById('hdr'), surf = document.getElementById('surface');
  let queued = false;
  const onScroll = () => {
    queued = false;
    const y = scrollY;
    hdr.classList.toggle('scrolled', y > 40);
    if (!RM) { const a = Math.min(y / 600 * 3.4, 8); surf.style.transform = a > 0 ? `perspective(1600px) rotateX(${a.toFixed(3)}deg) scale(${(1 - a * 0.003).toFixed(4)})` : ''; }
  };
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  // 下载菜单
  const splits = [...document.querySelectorAll('[data-split]')];
  const closeAll = except => splits.forEach(s => { if (s !== except) { s.removeAttribute('data-open'); s.querySelector('.arrow').setAttribute('aria-expanded', 'false'); } });
  splits.forEach(s => {
    const btn = s.querySelector('.arrow');
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const open = !s.hasAttribute('data-open');
      closeAll(s);
      s.toggleAttribute('data-open', open);
      btn.setAttribute('aria-expanded', String(open));
      if (open) s.querySelector('.menu a').focus();
    });
  });
  document.addEventListener('click', e => { if (!e.target.closest('[data-split]')) closeAll(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { const open = splits.find(s => s.hasAttribute('data-open')); closeAll(); if (open) open.querySelector('.arrow').focus(); } });

  // 复制命令
  document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {
    const done = msg => { b.textContent = msg; setTimeout(() => { b.textContent = '复制'; }, 1600); };
    if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(() => done('已复制'), () => done('请手动复制'));
    else done('请手动复制');
  }));

  // 首屏背景：缓慢漂移的光斑
  const cv = document.getElementById('sky'), cx = cv.getContext('2d');
  const blobs = [
    { x: .80, y: .36, r: .52, c: '170,182,200', a: .30, sx: .05, sy: .04, p: 0 },
    { x: .22, y: .28, r: .58, c: '46,96,170', a: .42, sx: .07, sy: .05, p: 2 },
    { x: .52, y: .62, r: .50, c: '24,58,118', a: .50, sx: .06, sy: .04, p: 4 },
    { x: .95, y: .70, r: .40, c: '96,128,170', a: .22, sx: .04, sy: .06, p: 1 }
  ];
  let W = 0, H = 0, heroVis = true;
  const size = () => { const r = cv.getBoundingClientRect(); W = cv.width = Math.max(1, Math.round(r.width / 2)); H = cv.height = Math.max(1, Math.round(r.height / 2)); };
  const paint = t => {
    cx.clearRect(0, 0, W, H);
    cx.globalCompositeOperation = 'lighter';
    for (const b of blobs) {
      const x = (b.x + Math.sin(t / 9000 + b.p) * b.sx) * W, y = (b.y + Math.cos(t / 11000 + b.p) * b.sy) * H, r = b.r * Math.max(W, H);
      const g = cx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${b.c},${b.a})`); g.addColorStop(1, `rgba(${b.c},0)`);
      cx.fillStyle = g; cx.fillRect(0, 0, W, H);
    }
  };
  const sky = now => { if (heroVis) paint(now); if (!RM) requestAnimationFrame(sky); };
  new ResizeObserver(() => { size(); paint(performance.now()); }).observe(cv);
  new IntersectionObserver(es => { heroVis = es[0].isIntersecting; }).observe(document.getElementById('top'));
  size(); paint(0); if (!RM) requestAnimationFrame(sky);
}

// 按平台预设主下载按钮并静默同步 GitHub 最新 Release（失败时保留静态兜底链接）
{
  const REPO = 'TF49/BobWork';
  const MIRROR = 'https://gh-proxy.com/';
  const ua = (navigator.userAgent || '').toLowerCase();
  const isMac = /macintosh|mac os x/.test(ua) && !/windows/.test(ua);
  const links = {
    'win-exe': 'https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64.exe',
    'win-zip': 'https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64-standalone.zip',
    'win-mirror': 'https://gh-proxy.com/https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64.exe',
    'mac-arm64': 'https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-arm64.dmg',
    'mac-x64': 'https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-x64.dmg',
    'checksums': 'https://github.com/TF49/BobWork/releases/download/v0.0.5/SHA256SUMS.txt',
  };
  const applyLinks = (tag) => {
    if (tag) document.querySelectorAll('[data-ver]').forEach(el => { el.textContent = tag; });
    Object.entries(links).forEach(([k, url]) => {
      if (!url) return;
      document.querySelectorAll(`[data-dl="${k}"]`).forEach(a => { a.href = url; });
    });
    const primaryUrl = isMac ? links['mac-arm64'] : links['win-exe'];
    const primaryLabel = isMac ? '下载 macOS 版' : '下载 Windows 版';
    document.querySelectorAll('[data-dl-primary]').forEach(a => { if (primaryUrl) a.href = primaryUrl; });
    document.querySelectorAll('[data-dl-label]').forEach(el => { el.textContent = primaryLabel; });
  };
  applyLinks('v0.0.5');

  const fmtSize = bytes => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    return ` · ${Math.round(bytes / 1048576)} MB`;
  };
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 5000) : null;
  fetch(`https://api.github.com/repos/${REPO}/releases/latest`, ac ? { signal: ac.signal } : undefined)
    .then(r => (r.ok ? r.json() : null))
    .then(rel => {
      if (!rel || !Array.isArray(rel.assets)) return;
      const find = re => rel.assets.find(a => re.test(a.name));
      const aWinExe = find(/^BobWork-.*-windows-x64\.exe$/i);
      const aWinZip = find(/^BobWork-.*-windows-x64-standalone\.zip$/i);
      const aMacArm = find(/^BobWork-.*-macos-arm64\.dmg$/i);
      const aMacX64 = find(/^BobWork-.*-macos-x64\.dmg$/i);
      const aSums = find(/^SHA256SUMS\.txt$/i);
      if (aWinExe?.browser_download_url) {
        links['win-exe'] = aWinExe.browser_download_url;
        links['win-mirror'] = MIRROR + aWinExe.browser_download_url;
        document.querySelectorAll('[data-dl="win-exe"] small').forEach(el => {
          el.textContent = `Windows 10/11 x64 · EXE${fmtSize(aWinExe.size)}`;
        });
      }
      if (aWinZip?.browser_download_url) {
        links['win-zip'] = aWinZip.browser_download_url;
        document.querySelectorAll('[data-dl="win-zip"] small').forEach(el => {
          el.textContent = `解压运行 Bob Work.exe · ZIP${fmtSize(aWinZip.size)}`;
        });
      }
      if (aMacArm?.browser_download_url) {
        links['mac-arm64'] = aMacArm.browser_download_url;
        document.querySelectorAll('[data-dl="mac-arm64"] small').forEach(el => {
          el.textContent = `M1 及后续 · DMG${fmtSize(aMacArm.size)}`;
        });
      }
      if (aMacX64?.browser_download_url) {
        links['mac-x64'] = aMacX64.browser_download_url;
        document.querySelectorAll('[data-dl="mac-x64"] small').forEach(el => {
          el.textContent = `x64 · DMG${fmtSize(aMacX64.size)}`;
        });
      }
      if (aSums?.browser_download_url) links['checksums'] = aSums.browser_download_url;
      applyLinks(rel.tag_name || 'v0.0.5');
    })
    .catch(() => {})
    .finally(() => { if (timer) clearTimeout(timer); });
}
