import { useEffect, useRef, useState, type TouchEvent } from 'react';

export const DEVICE_MEDIA_QUERIES = {
  phone: '(max-width: 767.98px)',
  compactViewport: '(max-width: 1023.98px)',
  touchDevice: '(pointer: coarse) and (hover: none)',
  mobileOrTablet: '(max-width: 1023.98px), (pointer: coarse) and (hover: none)',
  landscape: '(orientation: landscape)',
} as const;

export interface DeviceMode {
  /** Narrow phone viewport (< 768px) */
  isPhone: boolean;
  /** Compact viewport (< 1024px: phones + portrait tablets) */
  isCompactViewport: boolean;
  /** Primary pointer is coarse touch with no hover (phones & tablets, incl. landscape iPad Pro; excludes mouse PCs & touch laptops) */
  isTouchDevice: boolean;
  /** True on phones, portrait tablets, AND touch landscape tablets. Always false on desktop/laptop PC >= 1024px with mouse. */
  isMobileOrTablet: boolean;
  /** Current viewport orientation is landscape */
  isLandscape: boolean;
}

function readMatch(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(query).matches;
}

function getSnapshot(): DeviceMode {
  const isPhone = readMatch(DEVICE_MEDIA_QUERIES.phone);
  const isCompactViewport = readMatch(DEVICE_MEDIA_QUERIES.compactViewport);
  const isTouchDevice = readMatch(DEVICE_MEDIA_QUERIES.touchDevice);
  const isLandscape = readMatch(DEVICE_MEDIA_QUERIES.landscape);
  return {
    isPhone,
    isCompactViewport,
    isTouchDevice,
    isMobileOrTablet: isCompactViewport || isTouchDevice,
    isLandscape,
  };
}

export function useDeviceMode(): DeviceMode {
  const [mode, setMode] = useState<DeviceMode>(() => getSnapshot());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const queries = [
      window.matchMedia(DEVICE_MEDIA_QUERIES.phone),
      window.matchMedia(DEVICE_MEDIA_QUERIES.compactViewport),
      window.matchMedia(DEVICE_MEDIA_QUERIES.touchDevice),
      window.matchMedia(DEVICE_MEDIA_QUERIES.landscape),
    ];
    const update = () =>
      setMode((prev) => {
        const next = getSnapshot();
        if (
          prev.isPhone === next.isPhone &&
          prev.isCompactViewport === next.isCompactViewport &&
          prev.isTouchDevice === next.isTouchDevice &&
          prev.isMobileOrTablet === next.isMobileOrTablet &&
          prev.isLandscape === next.isLandscape
        ) {
          return prev;
        }
        return next;
      });
    update();
    for (const mq of queries) {
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', update);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(update);
      }
    }
    return () => {
      for (const mq of queries) {
        if (typeof mq.removeEventListener === 'function') {
          mq.removeEventListener('change', update);
        } else if (typeof mq.removeListener === 'function') {
          mq.removeListener(update);
        }
      }
    };
  }, []);

  return mode;
}

export interface HorizontalSwipeOptions {
  enabled?: boolean;
  minDistancePx?: number;
  maxVerticalDriftPx?: number;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
}

/**
 * Lightweight horizontal touch-swipe detector (for Binder pages, Card Detail prev/next, etc.).
 * Completely inert on mouse/PC since it only handles TouchEvent.
 */
export function useHorizontalTouchSwipe({
  enabled = true,
  minDistancePx = 56,
  maxVerticalDriftPx = 70,
  onSwipeLeft,
  onSwipeRight,
}: HorizontalSwipeOptions) {
  const startRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const onTouchStart = (e: TouchEvent) => {
    if (!enabled || e.touches.length !== 1) {
      startRef.current = null;
      return;
    }
    const rawTarget = e.target;
    const targetEl = rawTarget instanceof Element ? rawTarget : (rawTarget as Node | null)?.parentElement ?? null;
    if (targetEl && targetEl.closest('input, select, textarea, [data-no-swipe="true"]')) {
      startRef.current = null;
      return;
    }
    const touch = e.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!enabled || !startRef.current || e.changedTouches.length !== 1) {
      startRef.current = null;
      return;
    }
    const touch = e.changedTouches[0];
    const dx = touch.clientX - startRef.current.x;
    const dy = touch.clientY - startRef.current.y;
    const dt = Date.now() - startRef.current.t;
    startRef.current = null;

    if (dt > 750) return;
    if (Math.abs(dy) > maxVerticalDriftPx) return;
    if (Math.abs(dx) < minDistancePx) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.4) return;

    if (dx < 0) {
      onSwipeLeft?.();
    } else {
      onSwipeRight?.();
    }
  };

  const onTouchCancel = () => {
    startRef.current = null;
  };

  return { onTouchStart, onTouchEnd, onTouchCancel };
}
