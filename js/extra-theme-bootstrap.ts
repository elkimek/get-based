// Named theme CSS is deferred for the default dark/light modes.
(() => {
  const extraThemes = ['cyberterm', 'glass', 'synth-sunrise', 'neuromancer'];
  const selectedTheme = document.documentElement.dataset.theme;
  if (!selectedTheme || selectedTheme === 'light' || !extraThemes.includes(selectedTheme)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  const currentScript = document.currentScript;
  const scriptSrc = currentScript && 'src' in currentScript ? currentScript.src : '';
  link.href = scriptSrc ? new URL('../themes-extra.css', scriptSrc).href : 'themes-extra.css';
  link.dataset.extraThemesStylesheet = '';
  link.addEventListener('error', () => {
    link.remove();
    if (document.documentElement.dataset.theme !== selectedTheme) return;
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = 'dark';
    const fallbackColor = document.documentElement.dataset.sunsetMode === 'on' ? '#120504' : '#0a0a12';
    document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
      if (typeof HTMLMetaElement !== 'undefined' ? meta instanceof HTMLMetaElement : 'content' in meta) {
        (meta as HTMLMetaElement).content = fallbackColor;
      }
    });
    try { localStorage.setItem('labcharts-theme', 'dark'); } catch {}
  }, { once: true });
  const anchor = document.querySelector('[data-extra-themes-stylesheet-anchor]');
  const parent = anchor?.parentNode || document.head;
  parent?.insertBefore(link, anchor || null);
})();
