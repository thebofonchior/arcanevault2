import { useRef, useSyncExternalStore, type TouchEvent } from 'react';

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

const SERVER_DEVICE_SNAPSHOT: DeviceMode = {
  isPhone: false,
  isCompactViewport: false,
  isTouchDevice: false,
  isMobileOrTablet: false,
  isLandscape: false,
};

function readMatch(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(query).matches;
}

function computeDeviceMode(): DeviceMode {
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

let sharedSnapshot: DeviceMode | null = null;
const deviceListeners = new Set<() => void>();
let activeMediaQueries: MediaQueryList[] | null = null;

function isSameDeviceMode(a: DeviceMode, b: DeviceMode): boolean {
  return (
    a.isPhone === b.isPhone &&
    a.isCompactViewport === b.isCompactViewport &&
    a.isTouchDevice === b.isTouchDevice &&
    a.isMobileOrTablet === b.isMobileOrTablet &&
    a.isLandscape === b.isLandscape
  );
}

function refreshSharedSnapshot(): void {
  const next = computeDeviceMode();
  if (sharedSnapshot && isSameDeviceMode(sharedSnapshot, next)) {
    return;
  }
  sharedSnapshot = next;
  deviceListeners.forEach((listener) => listener());
}

function getDeviceSnapshot(): DeviceMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return SERVER_DEVICE_SNAPSHOT;
  }
  if (!sharedSnapshot) {
    sharedSnapshot = computeDeviceMode();
  } else if (!activeMediaQueries) {
    // Re-evaluate lazily when no media-query listeners are attached (e.g. after dropping to 0 subscribers)
    // while keeping object identity stable when values did not change (useSyncExternalStore contract).
    const next = computeDeviceMode();
    if (!isSameDeviceMode(sharedSnapshot, next)) {
      sharedSnapshot = next;
    }
  }
  return sharedSnapshot;
}

function getServerDeviceSnapshot(): DeviceMode {
  return SERVER_DEVICE_SNAPSHOT;
}

function subscribeDeviceMode(listener: () => void): () => void {
  deviceListeners.add(listener);
  if (
    !activeMediaQueries &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    activeMediaQueries = [
      window.matchMedia(DEVICE_MEDIA_QUERIES.phone),
      window.matchMedia(DEVICE_MEDIA_QUERIES.compactViewport),
      window.matchMedia(DEVICE_MEDIA_QUERIES.touchDevice),
      window.matchMedia(DEVICE_MEDIA_QUERIES.landscape),
    ];
    for (const mq of activeMediaQueries) {
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', refreshSharedSnapshot);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(refreshSharedSnapshot);
      }
    }
    refreshSharedSnapshot();
  }
  return () => {
    deviceListeners.delete(listener);
    if (deviceListeners.size === 0 && activeMediaQueries) {
      for (const mq of activeMediaQueries) {
        if (typeof mq.removeEventListener === 'function') {
          mq.removeEventListener('change', refreshSharedSnapshot);
        } else if (typeof mq.removeListener === 'function') {
          mq.removeListener(refreshSharedSnapshot);
        }
      }
      activeMediaQueries = null;
    }
  };
}

/**
 * Shared singleton media-query hook backed by useSyncExternalStore:
 * attaches at most 4 matchMedia listeners app-wide regardless of mounted components.
 */
export function useDeviceMode(): DeviceMode {
  return useSyncExternalStore(subscribeDeviceMode, getDeviceSnapshot, getServerDeviceSnapshot);
}

export interface HorizontalSwipeOptions {
  enabled?: boolean;
  minDistancePx?: number;
  maxVerticalDriftPx?: number;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
}

function isInsideHorizontallyScrollable(startEl: Element | null, boundary: EventTarget | null): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
  let cur: Element | null = startEl;
  while (cur && cur !== boundary) {
    if (cur.scrollWidth > cur.clientWidth + 2) {
      const ox = window.getComputedStyle(cur).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Lightweight horizontal touch-swipe detector (for Binder pages, Card Detail prev/next, etc.).
 * Tracks touch identifier, ignores multi-touch gestures and horizontally scrollable descendants,
 * and is completely inert on mouse/PC since it only handles TouchEvent.
 */
export function useHorizontalTouchSwipe({
  enabled = true,
  minDistancePx = 56,
  maxVerticalDriftPx = 70,
  onSwipeLeft,
  onSwipeRight,
}: HorizontalSwipeOptions) {
  const startRef = useRef<{ id: number; x: number; y: number; t: number } | null>(null);

  const onTouchStart = (e: TouchEvent) => {
    if (!enabled || e.touches.length !== 1) {
      startRef.current = null;
      return;
    }
    const rawTarget = e.target;
    const targetEl = rawTarget instanceof Element ? rawTarget : (rawTarget as Node | null)?.parentElement ?? null;
    if (
      targetEl &&
      (targetEl.closest('input, select, textarea, [data-no-swipe="true"]') ||
        isInsideHorizontallyScrollable(targetEl, e.currentTarget))
    ) {
      startRef.current = null;
      return;
    }
    const touch = e.touches[0];
    startRef.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY, t: Date.now() };
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!enabled || !startRef.current || e.touches.length > 0) {
      startRef.current = null;
      return;
    }
    const start = startRef.current;
    startRef.current = null;
    let matchedTouch: React.Touch | null = null;
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === start.id) {
        matchedTouch = e.changedTouches[i];
        break;
      }
    }
    if (!matchedTouch) return;

    const dx = matchedTouch.clientX - start.x;
    const dy = matchedTouch.clientY - start.y;
    const dt = Date.now() - start.t;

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
