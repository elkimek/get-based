// table-scroll-sync.js — Delegated horizontal scroll sync for sticky table headers

export interface TableScrollDelegateRoot {
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: { capture: true; passive: true },
  ): unknown;
}
interface TableScrollTarget { closest?: unknown }
interface TableScrollEventRoot { contains?: ((element: HTMLElement) => unknown) | undefined }

const tableScrollSyncRoots: WeakSet<TableScrollDelegateRoot> = new WeakSet();

function handleTableScrollSync(event: Event) {
  const target = event.target as TableScrollTarget | null;
  if (!target || typeof target.closest !== 'function') return;
  const scrollEl = ((target.closest as (selector: string) => unknown)('[data-gb-table-scroll-sync]') as HTMLElement | null);
  if (!scrollEl || !(event.currentTarget as TableScrollEventRoot | null)?.contains?.(scrollEl)) return;
  const shell = (scrollEl.closest('.gb-table-shell') as HTMLElement | null);
  shell?.style.setProperty('--gb-table-scroll-x', `${scrollEl.scrollLeft}px`);
}

export function installTableScrollSyncDelegate(
  root: TableScrollDelegateRoot | null = typeof document !== 'undefined' ? document : null,
) {
  if (!root || typeof root.addEventListener !== 'function' || tableScrollSyncRoots.has(root)) return;
  tableScrollSyncRoots.add(root);
  root.addEventListener('scroll', handleTableScrollSync, { capture: true, passive: true });
}
