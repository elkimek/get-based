// Apply the persisted theme before stylesheets load to avoid a flash of the
// default theme. This file intentionally remains a classic blocking script.
(() => {
  const themeColors: Record<string, string> & { dark: string } = {
    dark: '#0a0a12',
    light: '#ffffff',
    cyberterm: '#0b0d0b',
    glass: '#0a0817',
    'synth-sunrise': '#0d0524',
    neuromancer: '#050608',
  };
  const darkAccents: Record<string, { color: string; light: string; onAccent: string; fill: string; gradient: string }> = {
    blue: { color: '#4f8cff', light: '#6ba0ff', onAccent: '#030712', fill: 'rgba(79, 140, 255, 0.10)', gradient: 'linear-gradient(135deg, #4f8cff 0%, #6366f1 100%)' },
    green: { color: '#34d399', light: '#6ee7b7', onAccent: '#030712', fill: 'rgba(52, 211, 153, 0.12)', gradient: 'linear-gradient(135deg, #34d399 0%, #14b8a6 100%)' },
    amber: { color: '#f59e0b', light: '#fbbf24', onAccent: '#030712', fill: 'rgba(245, 158, 11, 0.12)', gradient: 'linear-gradient(135deg, #f59e0b 0%, #f97316 100%)' },
    rose: { color: '#f43f5e', light: '#fb7185', onAccent: '#030712', fill: 'rgba(244, 63, 94, 0.12)', gradient: 'linear-gradient(135deg, #f43f5e 0%, #d946ef 100%)' },
    cyan: { color: '#06b6d4', light: '#22d3ee', onAccent: '#030712', fill: 'rgba(6, 182, 212, 0.12)', gradient: 'linear-gradient(135deg, #06b6d4 0%, #2563eb 100%)' },
  };
  const lightAccents: Record<string, { color: string; light: string; onAccent: string; fill: string; gradient: string }> = {
    blue: { color: '#2563eb', light: '#1d4ed8', onAccent: '#ffffff', fill: 'rgba(37, 99, 235, 0.10)', gradient: 'linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)' },
    green: { color: '#047857', light: '#065f46', onAccent: '#ffffff', fill: 'rgba(4, 120, 87, 0.10)', gradient: 'linear-gradient(135deg, #047857 0%, #0f766e 100%)' },
    amber: { color: '#b45309', light: '#92400e', onAccent: '#ffffff', fill: 'rgba(180, 83, 9, 0.10)', gradient: 'linear-gradient(135deg, #b45309 0%, #c2410c 100%)' },
    rose: { color: '#be123c', light: '#9f1239', onAccent: '#ffffff', fill: 'rgba(190, 18, 60, 0.10)', gradient: 'linear-gradient(135deg, #be123c 0%, #a21caf 100%)' },
    cyan: { color: '#0e7490', light: '#155e75', onAccent: '#ffffff', fill: 'rgba(14, 116, 144, 0.10)', gradient: 'linear-gradient(135deg, #0e7490 0%, #1d4ed8 100%)' },
  };
  const valid = ['dark', 'light', 'cyberterm', 'glass', 'synth-sunrise', 'neuromancer'];
  let theme = 'dark';
  let sunsetMode = false;
  let accentId = '';
  try {
    theme = localStorage.getItem('labcharts-theme') || 'dark';
    if (!valid.includes(theme)) theme = 'dark';
    if (valid.includes(theme)) document.documentElement.dataset.theme = theme;
    if (localStorage.getItem('labcharts-sunset-mode') === 'true') {
      sunsetMode = true;
      document.documentElement.dataset.sunsetMode = 'on';
    }
    if (localStorage.getItem('labcharts-crt-effects') === 'true') {
      document.documentElement.dataset.crtEffects = 'on';
    }
    accentId = localStorage.getItem('labcharts-accent-override') || '';
  } catch {}
  if (theme === 'dark') delete document.documentElement.dataset.theme;
  if (!sunsetMode && accentId) {
    const paletteMap = theme === 'light' ? lightAccents : darkAccents;
    const palette = Object.prototype.hasOwnProperty.call(paletteMap, accentId) ? paletteMap[accentId] : null;
    if (palette && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
      try {
        const s = document.documentElement.style;
        s.setProperty('--accent', palette.color);
        s.setProperty('--accent-light', palette.light);
        s.setProperty('--on-accent', palette.onAccent);
        s.setProperty('--accent-fill', palette.fill);
        s.setProperty('--accent-gradient', palette.gradient);
        s.setProperty('--shadow-glow', `0 0 0 1px ${palette.color}, 0 4px 12px ${palette.fill}`);
        s.setProperty('--ref-band', palette.fill);
        s.setProperty('--ref-border', palette.color);
      } catch {}
    }
  }
  document.documentElement.style.colorScheme = !sunsetMode && theme === 'light' ? 'light' : 'dark';
  const themeColor = sunsetMode ? '#120504' : (Object.prototype.hasOwnProperty.call(themeColors, theme) ? themeColors[theme]! : themeColors.dark);
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    if (typeof HTMLMetaElement !== 'undefined' ? meta instanceof HTMLMetaElement : 'content' in meta) {
      (meta as HTMLMetaElement).content = themeColor;
    }
  });
})();
