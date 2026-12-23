(() => {
  if (!['https:', 'http:'].includes(location.protocol)) return;
  const settings = document.getElementById('usage-settings');
  const toggle = document.getElementById('usage-enabled');
  const key = 'bobwork.usage';
  const disabled = navigator.globalPrivacyControl || navigator.doNotTrack === '1';
  if (disabled || !crypto.randomUUID) return;

  function channel() {
    const params = new URLSearchParams(location.search);
    const source = (params.get('utm_source') || params.get('ref') || '').trim().toLowerCase();
    if (/^[\p{L}\p{N}._-]{1,48}$/u.test(source)) return source;
    if (document.referrer) {
      try {
        const ref = new URL(document.referrer);
        if (/^https?:$/.test(ref.protocol) && ref.hostname !== location.hostname) {
          return ref.hostname.replace(/^www\./, '').slice(0, 100);
        }
      } catch {}
    }
    return 'direct';
  }

  const source = channel();
  function record(platform) {
    try {
      const visitor = localStorage.getItem(key);
      if (!visitor || visitor === 'off') return;
      fetch('/stats/event', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ visitor, source, platform }),
      }).catch(() => {});
    } catch {
      // 浏览器禁用存储或网络请求时，保留原有下载行为。
    }
  }

  try {
    if (!localStorage.getItem(key)) localStorage.setItem(key, crypto.randomUUID());
    toggle.checked = localStorage.getItem(key) !== 'off';
    settings.hidden = false;
    toggle.addEventListener('change', () => {
      localStorage.setItem(key, toggle.checked ? crypto.randomUUID() : 'off');
      if (toggle.checked) record(null);
    });
  } catch { return; }

  function download(event) {
    if (event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
    const link = event.target.closest?.('a[data-dl], a[data-dl-primary]');
    if (!link) return;
    const platform = link.dataset.dl || (/macos-arm64\.dmg$/i.test(link.pathname) ? 'mac-arm64' : 'win-exe');
    if (['win-exe', 'win-zip', 'win-mirror', 'mac-arm64', 'mac-x64'].includes(platform)) {
      record(platform);
    }
  }
  document.addEventListener('click', download, true);
  document.addEventListener('auxclick', download, true);
  if (document.prerendering) {
    document.addEventListener('prerenderingchange', () => record(null), { once: true });
  } else {
    record(null);
  }
})();
