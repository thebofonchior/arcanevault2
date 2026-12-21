import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface UseModalFocusTrapOptions {
  onEscape?: () => void;
}

interface ActiveTrapEntry {
  id: symbol;
  containerRef: RefObject<HTMLElement | null>;
}

const activeTrapStack: ActiveTrapEntry[] = [];
let savedBodyOverflow: string | null = null;

function syncBodyScrollLock(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (activeTrapStack.length > 0) {
    if (savedBodyOverflow === null) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
  } else if (savedBodyOverflow !== null) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = null;
  }
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const raw = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.closest('[inert]')) return false;
    if (el.matches(':disabled')) return false;
    if (el.tabIndex < 0) return false;
    if (el.offsetParent === null && el.getClientRects().length === 0) return false;
    if (typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
    }
    return true;
  });
  // Collapse named radio groups to their single active tab stop (checked radio, or first in group)
  const radioGroupsSeen = new Set<string>();
  const out: HTMLElement[] = [];
  for (const el of raw) {
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
      if (radioGroupsSeen.has(el.name)) continue;
      radioGroupsSeen.add(el.name);
      const checked = raw.find(
        (cand) =>
          cand instanceof HTMLInputElement && cand.type === 'radio' && cand.name === el.name && cand.checked
      );
      out.push(checked || el);
    } else {
      out.push(el);
    }
  }
  return out;
}

function restoreFocusFallback(): void {
  if (typeof document === 'undefined') return;
  // 1. Prefer the next remaining active modal in the trap stack
  for (let i = activeTrapStack.length - 1; i >= 0; i--) {
    const nextRoot = activeTrapStack[i].containerRef.current;
    if (nextRoot && nextRoot.isConnected) {
      const items = getFocusableElements(nextRoot);
      if (items.length > 0) {
        items[0].focus({ preventScroll: true });
        return;
      }
      if (!nextRoot.hasAttribute('tabindex')) {
        nextRoot.setAttribute('tabindex', '-1');
      }
      nextRoot.focus({ preventScroll: true });
      return;
    }
  }
  // 2. Fall back to <main> landmark or first focusable document control so focus never drops to document.body
  const mainEl = document.querySelector<HTMLElement>('main');
  if (mainEl && mainEl.isConnected) {
    if (!mainEl.hasAttribute('tabindex')) {
      mainEl.setAttribute('tabindex', '-1');
      mainEl.addEventListener('blur', () => mainEl.removeAttribute('tabindex'), { once: true });
    }
    mainEl.focus({ preventScroll: true });
    if (document.activeElement === mainEl) return;
  }
  if (document.body) {
    const firstDocFocusable = getFocusableElements(document.body)[0];
    if (firstDocFocusable) {
      firstDocFocusable.focus({ preventScroll: true });
    }
  }
}

/**
 * Traps keyboard Tab / Shift+Tab navigation within a modal container while open,
 * ref-counts document.body scroll locking across nested modals, dispatches Escape
 * strictly to the topmost active trap, and safely restores focus when closed.
 */
export function useModalFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options?: UseModalFocusTrapOptions
): void {
  const onEscapeRef = useRef<(() => void) | undefined>(options?.onEscape);
  useLayoutEffect(() => {
    onEscapeRef.current = options?.onEscape;
  }, [options?.onEscape]);

  useEffect(() => {
    if (!open || typeof window === 'undefined' || typeof document === 'undefined') return;
    const trapId = Symbol('modal-focus-trap');
    activeTrapStack.push({ id: trapId, containerRef });
    syncBodyScrollLock();

    const prevFocused = document.activeElement as HTMLElement | null;
    let addedTempTabIndex = false;

    const isTopmost = () => activeTrapStack[activeTrapStack.length - 1]?.id === trapId;

    const getFocusable = (): HTMLElement[] => {
      const root = containerRef.current;
      return root ? getFocusableElements(root) : [];
    };

    const focusRootFallback = (root: HTMLElement) => {
      if (!root.hasAttribute('tabindex')) {
        root.setAttribute('tabindex', '-1');
        addedTempTabIndex = true;
      }
      root.focus();
    };

    const rafId = window.requestAnimationFrame(() => {
      if (!isTopmost()) return;
      const root = containerRef.current;
      if (!root) return;
      if (!root.contains(document.activeElement)) {
        const items = getFocusable();
        if (items.length > 0) {
          items[0].focus();
        } else {
          focusRootFallback(root);
        }
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      // Only the topmost active modal trap handles Escape and Tab so nested dialogs never collide
      if (!isTopmost()) return;

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        const target = e.target as Node | null;
        if (
          target instanceof Element &&
          target.closest('dialog[open]') &&
          !containerRef.current?.contains(target)
        ) {
          return;
        }
        const escHandler = onEscapeRef.current;
        if (escHandler) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          escHandler();
        }
        return;
      }

      if (e.key !== 'Tab') return;
      const root = containerRef.current;
      if (!root) return;
      const items = getFocusable();
      if (items.length === 0) {
        e.preventDefault();
        focusRootFallback(root);
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !root.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !root.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!isTopmost()) return;
      const root = containerRef.current;
      if (!root) return;
      const target = e.target as Node | null;
      if (target && !root.contains(target)) {
        // Never steal focus from native top-layer overlays (e.g. <dialog open> or [popover] toasts/menus)
        if (
          target instanceof Element &&
          (target.closest('dialog[open]') || target.closest('[popover]'))
        ) {
          return;
        }
        const items = getFocusable();
        if (items.length > 0) {
          items[0].focus();
        } else {
          focusRootFallback(root);
        }
      }
    };

    // Capture phase on window ensures the topmost trap's Escape stops propagation before any underlying bubble listener
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      const wasTopmost = isTopmost();
      const idx = activeTrapStack.findIndex((entry) => entry.id === trapId);
      if (idx >= 0) activeTrapStack.splice(idx, 1);
      syncBodyScrollLock();
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
      if (addedTempTabIndex && containerRef.current) {
        containerRef.current.removeAttribute('tabindex');
      }
      if (wasTopmost) {
        let restored = false;
        if (
          prevFocused &&
          typeof prevFocused.focus === 'function' &&
          prevFocused.isConnected &&
          prevFocused !== document.body &&
          prevFocused !== document.documentElement
        ) {
          try {
            prevFocused.focus({ preventScroll: true });
            restored = document.activeElement === prevFocused;
          } catch {
            restored = false;
          }
        }
        if (!restored) {
          try {
            restoreFocusFallback();
          } catch {
            // ignore focus restoration errors in detached environments
          }
        }
      }
    };
  }, [open, containerRef]);
}
