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
 * Supports nested modals via an active trap stack (only the topmost trap handles Tab).
 */
export function useModalFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!open) return;
    const trapId = Symbol('modal-focus-trap');
    activeTrapStack.push(trapId);
    const prevFocused =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

    const getFocusable = (): HTMLElement[] => {
      const root = containerRef.current;
      if (!root) return [];
      return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
        if (el.closest('[inert]')) return false;
        if (el.offsetParent === null && el.getClientRects().length === 0) return false;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          const style = window.getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none') return false;
        }
        return true;
      });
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
          if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
          root.focus();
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
        if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
        root.focus();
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

    document.addEventListener('keydown', onKeyDown);
    return () => {
      const idx = activeTrapStack.lastIndexOf(trapId);
      if (idx >= 0) activeTrapStack.splice(idx, 1);
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown);
      if (prevFocused && typeof prevFocused.focus === 'function' && prevFocused.isConnected) {
        try {
          prevFocused.focus();
        } catch {
          // ignore if previous element is no longer focusable
        }
      }
    };
  }, [open, containerRef]);
}
