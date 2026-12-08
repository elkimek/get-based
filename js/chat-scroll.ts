// chat-scroll.ts — transcript follow state and the jump-to-latest control.

const NEAR_LATEST_PX = 80;

interface ChatScrollState {
  followingLatest: boolean;
  hasNewContent: boolean;
  scrollingToLatest: boolean;
  userScrolledUp: boolean;
  lastScrollTop: number;
  lastVisible: boolean | null;
  lastAnnouncedNew: boolean | null;
  button: HTMLButtonElement | null;
  label: Element | null;
}
const scrollStates = new WeakMap<HTMLElement, ChatScrollState>();
const installedContainers = new WeakSet<HTMLElement>();

export function preferredChatScrollBehavior(behavior: ScrollBehavior = 'smooth'): ScrollBehavior {
  return behavior === 'smooth' && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : behavior;
}

function getScrollState(container: HTMLElement) {
  let scrollState = scrollStates.get(container);
  if (!scrollState) {
    scrollState = {
      followingLatest: isChatNearLatest(container),
      hasNewContent: false,
      scrollingToLatest: false,
      userScrolledUp: false,
      lastScrollTop: container.scrollTop,
      lastVisible: null,
      lastAnnouncedNew: null,
      button: null,
      label: null,
    };
    scrollStates.set(container, scrollState);
  }
  return scrollState;
}

function getLatestButton(container: HTMLElement, scrollState?: ChatScrollState) {
  if (typeof document === 'undefined' || container.id !== 'chat-messages') return null;
  if (scrollState?.button?.isConnected) return scrollState.button;
  const button = document.getElementById('chat-jump-latest') as HTMLButtonElement | null;
  if (scrollState) {
    scrollState.button = button;
    scrollState.label = button?.querySelector('.chat-jump-latest-label') || null;
    scrollState.lastVisible = null;
    scrollState.lastAnnouncedNew = null;
  }
  return button;
}

function refreshLatestButton(container: HTMLElement, nearLatestOverride?: boolean) {
  const scrollState = getScrollState(container);
  const button = getLatestButton(container, scrollState);
  if (!button) return;
  const nearLatest = nearLatestOverride ?? isChatNearLatest(container);
  const visible = !scrollState.followingLatest && !nearLatest;
  const announcedNew = visible && scrollState.hasNewContent;
  if (scrollState.lastVisible === visible && scrollState.lastAnnouncedNew === announcedNew) return;
  scrollState.lastVisible = visible;
  scrollState.lastAnnouncedNew = announcedNew;
  button.hidden = !visible;
  button.classList.toggle('has-new-content', announcedNew);
  const label = scrollState.label?.isConnected ? scrollState.label : button.querySelector('.chat-jump-latest-label');
  scrollState.label = label;
  if (label) label.textContent = scrollState.hasNewContent ? 'New response' : 'Jump to latest';
  button.setAttribute('aria-label', scrollState.hasNewContent
    ? 'New response available. Jump to latest message'
    : 'Jump to latest message');
}

export function isChatNearLatest(container: HTMLElement) {
  return container.scrollHeight - container.scrollTop - container.clientHeight < NEAR_LATEST_PX;
}

/** Capture before rendering: replacing transcript nodes can clamp scrollTop to zero. */
export function captureChatScrollPosition(container: HTMLElement) {
  const scrollState = getScrollState(container);
  return { top: container.scrollTop, followingLatest: scrollState.scrollingToLatest || (!scrollState.userScrolledUp && isChatNearLatest(container)),
    hasNewContent: scrollState.hasNewContent };
}

/** Restore the reader's intent after the DOM has settled, never from its temporary height. */
export function restoreChatScrollPosition(container: HTMLElement, position: ReturnType<typeof captureChatScrollPosition>, hasNewContent = false) {
  if (position.followingLatest) { followChatLatest(container, { behavior: 'auto' }); return; }
  const scrollState = getScrollState(container);
  scrollState.followingLatest = false;
  scrollState.scrollingToLatest = false;
  scrollState.hasNewContent = position.hasNewContent || hasNewContent;
  container.scrollTop = position.top;
  scrollState.lastScrollTop = container.scrollTop;
  refreshLatestButton(container);
}

/**
 * Keep following new transcript content when the reader is already at the
 * bottom. Otherwise, surface the control without changing their position.
 */
export function notifyChatContentAdded(container: HTMLElement) {
  const scrollState = getScrollState(container);
  const shouldFollow = scrollState.followingLatest || (!scrollState.userScrolledUp && isChatNearLatest(container));
  if (shouldFollow) {
    scrollState.followingLatest = true;
    scrollState.userScrolledUp = false;
    scrollState.hasNewContent = false;
    container.scrollTop = container.scrollHeight;
    scrollState.lastScrollTop = container.scrollTop;
    refreshLatestButton(container, true);
    return true;
  }
  scrollState.hasNewContent = true;
  refreshLatestButton(container, false);
  return false;
}

/**
 * Reset an empty/onboarding chat view to the top (or a preserved offset when
 * updating the same tall onboarding surface in place) and clear transcript
 * jump-to-latest state so onboarding steps never jump straight to the bottom.
 */
export function resetChatScrollToTop(container: HTMLElement, top = 0) {
  const scrollState = getScrollState(container);
  scrollState.followingLatest = true;
  scrollState.userScrolledUp = false;
  scrollState.hasNewContent = false;
  scrollState.scrollingToLatest = false;
  const targetTop = Math.max(0, top);
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: targetTop, behavior: 'auto' });
  } else {
    container.scrollTop = targetTop;
  }
  scrollState.lastScrollTop = container.scrollTop;
  refreshLatestButton(container, true);
}

/**
 * Resume transcript following and move to the newest content.
 */
export function followChatLatest(container: HTMLElement, { behavior = 'smooth' }: { behavior?: ScrollBehavior } = {}) {
  behavior = preferredChatScrollBehavior(behavior);
  const scrollState = getScrollState(container);
  scrollState.followingLatest = true;
  scrollState.userScrolledUp = false;
  scrollState.hasNewContent = false;
  scrollState.scrollingToLatest = behavior === 'smooth';
  refreshLatestButton(container, true);

  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: container.scrollHeight, behavior });
  } else {
    container.scrollTop = container.scrollHeight;
  }
  scrollState.lastScrollTop = container.scrollTop;

  if (behavior !== 'smooth') {
    scrollState.scrollingToLatest = false;
  } else {
    setTimeout(() => {
      if (!scrollState.scrollingToLatest) return;
      scrollState.scrollingToLatest = false;
      const near = isChatNearLatest(container);
      scrollState.followingLatest = near;
      refreshLatestButton(container, near);
    }, 750);
  }
}

/** Install the scroll and button listeners for the primary transcript. */
export function initChatScrollControls() {
  if (typeof document === 'undefined') return;
  const container = (document.getElementById('chat-messages') as HTMLElement | null);
  if (!container || installedContainers.has(container)) return;
  installedContainers.add(container);
  getScrollState(container);

  container.addEventListener('scroll', () => {
    const scrollState = getScrollState(container);
    const currentTop = container.scrollTop;
    const scrolledUp = currentTop < scrollState.lastScrollTop - 2;
    scrollState.lastScrollTop = currentTop;
    const nearLatest = isChatNearLatest(container);
    if (scrolledUp) {
      scrollState.scrollingToLatest = false;
      scrollState.followingLatest = false;
      scrollState.userScrolledUp = true;
      refreshLatestButton(container, nearLatest);
      return;
    }
    if (scrollState.scrollingToLatest) {
      if (nearLatest) {
        scrollState.scrollingToLatest = false;
        scrollState.followingLatest = true;
        scrollState.userScrolledUp = false;
        scrollState.hasNewContent = false;
      }
      refreshLatestButton(container, nearLatest);
      return;
    }
    scrollState.followingLatest = nearLatest;
    if (nearLatest) {
      scrollState.userScrolledUp = false;
      scrollState.hasNewContent = false;
    }
    refreshLatestButton(container, nearLatest);
  }, { passive: true });

  const button = getLatestButton(container);
  button?.addEventListener('click', () => followChatLatest(container));
  refreshLatestButton(container);
}
