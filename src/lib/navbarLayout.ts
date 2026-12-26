/**
 * Pure Priority+ desktop navigation layout calculator.
 * Given each navigation item's measured pixel width, the remaining width between Brand and Actions,
 * and the "Altro" disclosure button width, returns the exact maximum number of leading items that fit
 * inline with guaranteed breathing room (preventing overlap at every viewport width, zoom, and badge state).
 */
export function computeVisibleDesktopNavCount(
  itemWidths: readonly number[],
  availableWidth: number,
  moreButtonWidth: number,
  gapPx = 4,
  safetyBufferPx = 10
): number {
  const total = itemWidths.length;
  if (total === 0) return 0;
  const usable = Math.max(0, availableWidth - safetyBufferPx);

  let allWidth = 0;
  for (let i = 0; i < total; i++) {
    allWidth += Math.max(0, itemWidths[i] || 0) + (i > 0 ? gapPx : 0);
  }
  if (allWidth <= usable) {
    return total;
  }

  let used = 0;
  let count = 0;
  const reservedMore = Math.max(0, moreButtonWidth);
  for (let i = 0; i < total; i++) {
    const itemW = Math.max(0, itemWidths[i] || 0);
    const nextUsed = used + (count > 0 ? gapPx : 0) + itemW;
    const totalWithMore = nextUsed + gapPx + reservedMore;
    if (totalWithMore <= usable) {
      used = nextUsed;
      count++;
    } else {
      break;
    }
  }
  return count;
}
