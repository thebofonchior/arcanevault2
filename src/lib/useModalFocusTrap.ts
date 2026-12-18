import { useEffect, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const activeTrapStack: symbol[] = [];

/**
 * Traps keyboard Tab / Shift+Tab navigation within a modal container while open
 * and restores focus to the previously focused trigger element when closed.
 * Supports nested modals via an active trap stack (only the topmost trap handles Tab),
 * collapses radio groups to a single tab stop, and guards against focusin escapes.
 */
export function useModalFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!open || typeof window === 'undefined' || typeof document === 'undefined') return;
    const trapId = Symbol('modal-focus-trap');
    activeTrapStack.push(trapId);
    const prevFocused = document.activeElement as HTMLElement | null;
    let addedTempTabIndex = false;

    const getFocusable = (): HTMLElement[] => {
      const root = containerRef.current;
      if (!root) return [];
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
            (cand) => cand instanceof HTMLInputElement && cand.type === 'radio' && cand.name === el.name && cand.checked
          );
          out.push(checked || el);
        } else {
          out.push(el);
        }
      }
      return out;
    };

    const focusRootFallback = (root: HTMLElement) => {
      if (!root.hasAttribute('tabindex')) {
        root.setAttribute('tabindex', '-1');
        addedTempTabIndex = true;
      }
      root.focus();
    };

    const rafId = window.requestAnimationFrame(() => {
      if (activeTrapStack[activeTrapStack.length - 1] !== trapId) return;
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
      if (e.key !== 'Tab') return;
      // Only the topmost active modal trap handles Tab so nested dialogs don't steal focus
      if (activeTrapStack[activeTrapStack.length - 1] !== trapId) return;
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
      if (activeTrapStack[activeTrapStack.length - 1] !== trapId) return;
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

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      const wasTopmost = activeTrapStack[activeTrapStack.length - 1] === trapId;
      const idx = activeTrapStack.lastIndexOf(trapId);
      if (idx >= 0) activeTrapStack.splice(idx, 1);
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      if (addedTempTabIndex && containerRef.current) {
        containerRef.current.removeAttribute('tabindex');
      }
      if (wasTopmost && prevFocused && typeof prevFocused.focus === 'function' && prevFocused.isConnected) {
        try {
          prevFocused.focus();
        } catch {
          // ignore if previous element is no longer focusable
        }
      }
    };
  }, [open, containerRef]);
}
