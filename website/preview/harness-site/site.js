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
