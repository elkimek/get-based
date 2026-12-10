type RGB = {r: number; g: number; b: number};
type RGBA = RGB & {a: number};
import { expect, test } from './coverage-fixture.js';

const THEMES = ['dark', 'cyberterm', 'glass', 'synth-sunrise', 'neuromancer'];

function parseCssColor(value: unknown) {
  const match = String(value || '').match(/rgba?\(([^)]+)\)/i);
  if (!match) return null;
  const parts = match[1]!.split(',').map(part => part.trim());
  return {
    r: Number(parts[0]),
    g: Number(parts[1]),
    b: Number(parts[2]),
    a: parts[3] === undefined ? 1 : Number(parts[3]),
  };
}

function compositeOver(color: RGBA, under: RGB) {
  const alpha = Number.isFinite(color.a) ? color.a : 1;
  return {
    r: color.r * alpha + under.r * (1 - alpha),
    g: color.g * alpha + under.g * (1 - alpha),
    b: color.b * alpha + under.b * (1 - alpha),
  };
}

function luminance(channel: number) {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrastRatio(foreground: RGB, background: RGB) {
  const fg = 0.2126 * luminance(foreground.r) + 0.7152 * luminance(foreground.g) + 0.0722 * luminance(foreground.b);
  const bg = 0.2126 * luminance(background.r) + 0.7152 * luminance(background.g) + 0.0722 * luminance(background.b);
  const light = Math.max(fg, bg);
  const dark = Math.min(fg, bg);
  return (light + 0.05) / (dark + 0.05);
}

test('dark theme primary dashboard CTA hover text stays readable', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'networkidle' });

  for (const theme of THEMES) {
    await page.evaluate(async (nextTheme) => {
      await (await import('/js/theme.js')).setTheme(nextTheme);
      document.body.insertAdjacentHTML(
        'beforeend',
        `<button id="hover-contrast-cta" class="dashboard-action-btn dashboard-action-btn-primary" style="position:fixed;left:24px;top:24px;z-index:9999">Primary CTA</button>`
      );
      await new Promise(requestAnimationFrame);
    }, theme);

    const button = page.locator('#hover-contrast-cta');
    await button.hover();
    const styles = await button.evaluate((el) => {
      const buttonStyle = getComputedStyle(el);
      const bodyStyle = getComputedStyle(document.body);
      return {
        color: buttonStyle.color,
        backgroundColor: buttonStyle.backgroundColor,
        bodyBackgroundColor: bodyStyle.backgroundColor,
      };
    });
    await button.evaluate(el => el.remove());

    const foreground = parseCssColor(styles.color);
    const background = parseCssColor(styles.backgroundColor);
    const bodyBackground = parseCssColor(styles.bodyBackgroundColor) || { r: 0, g: 0, b: 0, a: 1 };
    expect(foreground, `${theme} foreground ${styles.color}`).toBeTruthy();
    expect(background, `${theme} background ${styles.backgroundColor}`).toBeTruthy();

    const compositedBackground = compositeOver(background!, bodyBackground);
    const ratio = contrastRatio(foreground!, compositedBackground);
    expect(ratio, `${theme} hover contrast ${ratio.toFixed(2)} (${styles.color} on ${styles.backgroundColor})`).toBeGreaterThanOrEqual(4.5);
  }
});

test('all themes, sunset combinations, and Glass Tweaks preserve contrast and active/mobile styling', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'networkidle' });

  const allThemes = ['dark', 'light', 'cyberterm', 'glass', 'synth-sunrise', 'neuromancer'];
  for (const theme of allThemes) {
    for (const sunset of [false, true]) {
      const sample = await page.evaluate(async ({ nextTheme, nextSunset }) => {
        const mod = await import('/js/theme.js');
        mod.setSunsetMode(false);
        await mod.setTheme(nextTheme);
        mod.setSunsetMode(nextSunset);
        const btn = document.createElement('button');
        btn.id = 'on-accent-audit-btn';
        btn.className = 'confirm-btn-primary';
        btn.textContent = 'Save';
        btn.style.cssText = 'position:fixed;left:24px;top:24px;z-index:9999;background:var(--accent)';
        document.body.appendChild(btn);
        await new Promise(requestAnimationFrame);
        const cs = getComputedStyle(document.documentElement);
        const bs = getComputedStyle(btn);
        const result = {
          btnColor: bs.color,
          btnBg: bs.backgroundColor,
          syncBg: cs.getPropertyValue('--sync-popover-bg').trim(),
          textPrimary: cs.getPropertyValue('--text-primary').trim(),
        };
        btn.remove();
        return result;
      }, { nextTheme: theme, nextSunset: sunset });

      const fg = parseCssColor(sample.btnColor)!;
      const bg = parseCssColor(sample.btnBg)!;
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${theme} sunset=${sunset} on-accent contrast ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      if (sunset) {
        expect(sample.syncBg, `${theme} sunset sync popover bg`).toBe('#21100a');
      }
    }
  }

  // Verify Glass Tweaks active border isn't clobbered by glass button base rule
  const glassActive = await page.evaluate(async () => {
    const mod = await import('/js/theme.js');
    mod.setSunsetMode(false);
    await mod.setTheme('glass');
    const loader = await import('/js/settings-loader.js');
    await loader.openTweaksPanel();
    await new Promise(requestAnimationFrame);
    const activeBtn = document.querySelector<HTMLElement>('.tweaks-theme-btn.active')!;
    const inactiveBtn = document.querySelector<HTMLElement>('.tweaks-theme-btn:not(.active)')!;
    const out = {
      activePressed: activeBtn.getAttribute('aria-pressed'),
      activeBorder: getComputedStyle(activeBtn).borderTopColor,
      inactiveBorder: getComputedStyle(inactiveBtn).borderTopColor,
    };
    await loader.closeTweaksPanel();
    return out;
  });
  expect(glassActive.activePressed).toBe('true');
  expect(glassActive.activeBorder).not.toBe(glassActive.inactiveBorder);

  // Verify mobile Neuromancer square corners
  await page.setViewportSize({ width: 393, height: 844 });
  const mobileNeuroRadius = await page.evaluate(async () => {
    const mod = await import('/js/theme.js');
    mod.setSunsetMode(false);
    await mod.setTheme('neuromancer');
    const card = document.createElement('div');
    card.className = 'm-stat-card';
    document.body.appendChild(card);
    await new Promise(requestAnimationFrame);
    const radius = getComputedStyle(card).borderTopLeftRadius;
    card.remove();
    return radius;
  });
  expect(mobileNeuroRadius).toBe('0px');
});
