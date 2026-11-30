export interface DrawerOffset {
  x: number;
  y: number;
}

export interface DrawerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

export const DRAWER_DRAG_THRESHOLD_PX = 4;
export const DRAWER_VIEWPORT_MARGIN_PX = 8;

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Recover a floating panel's untransformed layout rect from its current screen rect and offset. */
export function getBaseRectFromRendered(
  renderedRect: DrawerRect,
  currentOffset: DrawerOffset,
): DrawerRect {
  return {
    left: renderedRect.left - currentOffset.x,
    top: renderedRect.top - currentOffset.y,
    width: renderedRect.width,
    height: renderedRect.height,
  };
}

/**
 * Clamp a floating panel's translation offset so it stays within the visible viewport
 * with `margin` px of breathing room on all sides.
 */
export function clampDrawerOffset(
  rawOffset: DrawerOffset,
  baseRect: DrawerRect,
  viewport: ViewportBounds,
  margin: number = DRAWER_VIEWPORT_MARGIN_PX,
): DrawerOffset {
  const safeVpW = viewport.width > 0 ? viewport.width : 1024;
  const safeVpH = viewport.height > 0 ? viewport.height : 768;

  const minLeft = Math.min(margin, Math.max(0, safeVpW - baseRect.width));
  const maxLeft = Math.max(minLeft, safeVpW - baseRect.width - margin);
  const minTop = margin;
  const maxTop = Math.max(minTop, safeVpH - baseRect.height - margin);

  const clampedLeft = Math.min(maxLeft, Math.max(minLeft, baseRect.left + rawOffset.x));
  const clampedTop = Math.min(maxTop, Math.max(minTop, baseRect.top + rawOffset.y));

  return {
    x: cleanZero(Math.round(clampedLeft - baseRect.left)),
    y: cleanZero(Math.round(clampedTop - baseRect.top)),
  };
}
