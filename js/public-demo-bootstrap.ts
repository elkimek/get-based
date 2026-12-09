import {isPublicDemoOrigin} from '../shared/hosted-transition.js';
import {getActiveProfileId, getProfiles, switchProfile} from './profile.js';
import {loadDemoData} from './export-loader.js';
import {isPublicDemoMode} from './public-demo-mode.js';
import {VERCEL_DEPLOY_URL, CLOUDFLARE_DEPLOY_URL} from './migration-handoff.js';

const PUBLIC_DEMO_STATE_VERSION_KEY = 'getbased-public-demo-v';
const PUBLIC_DEMO_STATE_VERSION = '2';
let pendingDemoSelect: Promise<void> | null = null;
let queuedDemoSex: 'female' | 'male' | null = null;
let profileSwitchListenerBound = false;

function isDemoProfile(profile: {tags?: unknown}): boolean {
  return Array.isArray(profile.tags) && profile.tags.includes('demo');
}

function findDemoProfile(sex: 'female' | 'male') {
  return getProfiles().find(profile => isDemoProfile(profile) && profile.sex === sex) || null;
}

export function resetLegacyPublicDemoStateIfNeeded(): void {
  if (typeof location === 'undefined' || !isPublicDemoOrigin(location.origin)) return;
  try {
    if (localStorage.getItem(PUBLIC_DEMO_STATE_VERSION_KEY) === PUBLIC_DEMO_STATE_VERSION) return;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && /^(?:labcharts-|getbased-)/.test(key)) toRemove.push(key);
    }
    for (const key of toRemove) localStorage.removeItem(key);
    localStorage.setItem(PUBLIC_DEMO_STATE_VERSION_KEY, PUBLIC_DEMO_STATE_VERSION);
  } catch { /* ignore storage errors */ }
}

function syncPublicDemoBannerState(): void {
  const banner = document.getElementById('public-demo-banner');
  if (!banner) return;
  const activeId = getActiveProfileId();
  const sarah = findDemoProfile('female');
  const alex = findDemoProfile('male');
  const sarahBtn = banner.querySelector<HTMLButtonElement>('[data-public-demo-switch="female"]');
  const alexBtn = banner.querySelector<HTMLButtonElement>('[data-public-demo-switch="male"]');
  if (sarahBtn) {
    const active = Boolean(sarah && sarah.id === activeId);
    sarahBtn.setAttribute('aria-pressed', String(active));
    sarahBtn.classList.toggle('active', active);
  }
  if (alexBtn) {
    const active = Boolean(alex && alex.id === activeId);
    alexBtn.setAttribute('aria-pressed', String(active));
    alexBtn.classList.toggle('active', active);
  }
}

export function selectPublicDemoProfile(sex: 'female' | 'male'): Promise<void> {
  if (!isPublicDemoMode()) return Promise.resolve();
  queuedDemoSex = sex;
  if (pendingDemoSelect) return pendingDemoSelect;
  const done = (async () => {
    let lastError: unknown = null;
    let hadError = false;
    while (queuedDemoSex !== null) {
      const targetSex = queuedDemoSex;
      queuedDemoSex = null;
      hadError = false;
      lastError = null;
      try {
        const existing = findDemoProfile(targetSex);
        if (existing) {
          if (getActiveProfileId() !== existing.id) {
            await switchProfile(existing.id);
          }
        } else {
          await loadDemoData(targetSex);
        }
      } catch (error) {
        hadError = true;
        lastError = error;
      } finally {
        syncPublicDemoBannerState();
      }
    }
    if (hadError) throw lastError;
  })().finally(() => {
    const next = queuedDemoSex;
    if (pendingDemoSelect === done) {
      pendingDemoSelect = null;
    }
    if (next !== null) {
      void selectPublicDemoProfile(next).catch(() => {});
    }
  });
  pendingDemoSelect = done;
  return done;
}

export function mountPublicDemoBanner(): void {
  if (!isPublicDemoMode() || typeof document === 'undefined') return;
  document.body.classList.add('public-demo-mode');
  if (document.getElementById('public-demo-banner')) {
    syncPublicDemoBannerState();
    return;
  }
  if (!document.querySelector('link[href="/css/hosted-transition.css"]')) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/css/hosted-transition.css';
    document.head.appendChild(style);
  }

  const banner = document.createElement('aside');
  banner.id = 'public-demo-banner';
  banner.className = 'hosted-transition-banner public-demo-banner';
  banner.setAttribute('aria-label', 'Public demo mode');

  const text = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = 'Interactive demo — ';
  text.append(strong, 'explore Demo Sarah or Demo Alex. Deploy your own personal copy to use your own data.');

  const switcher = document.createElement('div');
  switcher.className = 'public-demo-switcher';
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', 'Switch demo profile');

  const makeSwitchButton = (sex: 'female' | 'male', label: string) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.publicDemoSwitch = sex;
    button.textContent = label;
    button.addEventListener('click', () => {
      selectPublicDemoProfile(sex).catch(() => {});
    });
    return button;
  };
  switcher.append(makeSwitchButton('female', 'Demo Sarah'), makeSwitchButton('male', 'Demo Alex'));

  const makeLink = (href: string, label: string, sameTab = false) => {
    const link = document.createElement('a');
    link.href = href;
    if (!sameTab) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.textContent = label;
    return link;
  };

  const migrationHref = typeof location !== 'undefined' && isPublicDemoOrigin(location.origin)
    ? 'https://app.getbased.health/app/migration.html'
    : '/app/migration.html';

  banner.append(
    text,
    switcher,
    makeLink(VERCEL_DEPLOY_URL, 'Deploy with Vercel'),
    makeLink(CLOUDFLARE_DEPLOY_URL, 'Deploy to Cloudflare'),
    makeLink('https://docs.getbased.health/guides/self-hosting', 'Self-host guide'),
    makeLink(migrationHref, 'Move hosted data', true),
  );
  document.body.prepend(banner);
  if (!profileSwitchListenerBound) {
    profileSwitchListenerBound = true;
    globalThis.addEventListener('profile-switched', syncPublicDemoBannerState);
  }
  syncPublicDemoBannerState();
}
