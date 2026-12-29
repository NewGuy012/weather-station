import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_ZOOM,
  INITIAL_MAP_VIEW,
  type MapViewState,
  type StageSize,
  ZOOM_BUTTON_STEP,
  clampPan,
  getArrowPanDelta,
  getWheelZoomFactor,
  getZoomShortcutAction,
  isEditableTarget,
  isInteractiveTarget,
  isSpaceKey,
  panByOffset,
  zoomViewState,
} from './mapViewport';
import { usePointerDrag } from './usePointerDrag';

const WHEEL_INTERACT_IDLE_MS = 140;

interface PinchState {
  dist: number;
  midX: number;
  midY: number;
}

function isStatePathTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.hasAttribute('data-state-code');
}

function computePinchGeometry(
  touches: Map<number, { x: number; y: number }>,
  vpRect: DOMRect,
): PinchState | null {
  if (touches.size < 2) return null;
  const [a, b] = touches.values();
  if (!a || !b) return null;
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist <= 0) return null;
  return {
    dist,
    midX: (a.x + b.x) / 2 - (vpRect.left + vpRect.width / 2),
    midY: (a.y + b.y) / 2 - (vpRect.top + vpRect.height / 2),
  };
}

/** Manage map zoom/pan, wheel zoom, space-pan, keyboard shortcuts, and two-finger pinch-zoom. */
export function useMapViewport({
  initialView = INITIAL_MAP_VIEW,
  shortcutsEnabled = true,
  mapContainerRef,
  onZoomChange,
  onInteractStart,
}: {
  initialView?: MapViewState;
  shortcutsEnabled?: boolean;
  mapContainerRef?: React.RefObject<HTMLDivElement | null>;
  onZoomChange?: (zoom: number) => void;
  onInteractStart?: () => void;
}) {
  const [view, setView] = useState<MapViewState>(initialView);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const spacePanAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const wheelIdleTimerRef = useRef<number | null>(null);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<PinchState | null>(null);
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;
  const viewRef = useRef(view);
  viewRef.current = view;
  const onInteractStartRef = useRef(onInteractStart);
  onInteractStartRef.current = onInteractStart;

  const setStageRef = useCallback(
    (node: HTMLDivElement | null) => {
      stageElRef.current = node;
      if (mapContainerRef) {
        mapContainerRef.current = node;
      }
    },
    [mapContainerRef],
  );

  const getStageSize = useCallback((): StageSize => {
    const el = stageElRef.current;
    return {
      width: el?.clientWidth || 1000,
      height: el?.clientHeight || 625,
    };
  }, []);

  const scheduleSuppressClickClear = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const zoomByStep = useCallback(
    (delta: number) => {
      const stageSize = getStageSize();
      setView((prev) =>
        zoomViewState(prev, prev.zoom + delta, stageSize, {
          preservePanAtMinZoom: spaceHeldRef.current || prev.zoom <= DEFAULT_ZOOM,
        }),
      );
    },
    [getStageSize],
  );

  const resetView = useCallback(() => {
    setView(INITIAL_MAP_VIEW);
  }, []);

  const { active: dragActive, start: startPanDrag } = usePointerDrag<{
    origX: number;
    origY: number;
    startedInPanMode: boolean;
  }>(
    (dx, dy, session) => {
      if (pinchRef.current) return;
      if (session.moved) {
        suppressClickRef.current = true;
        setIsDragging(true);
        onInteractStartRef.current?.();
      }
      if (session.moved || session.meta.startedInPanMode) {
        const stageSize = getStageSize();
        setView((prev) => ({
          zoom: prev.zoom,
          pan: clampPan(
            { x: session.meta.origX + dx, y: session.meta.origY + dy },
            prev.zoom,
            stageSize,
          ),
        }));
      }
    },
    (session, canceled) => {
      const shouldSuppress = Boolean(
        !canceled && session && (session.moved || session.meta.startedInPanMode),
      );
      setIsDragging(false);
      if (canceled) {
        suppressClickRef.current = false;
      } else if (shouldSuppress) {
        scheduleSuppressClickClear();
      }
    },
  );
  const dragActiveRef = useRef(dragActive);
  dragActiveRef.current = dragActive;

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const factor = getWheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      if (factor === 1) return;

      setIsInteracting(true);
      if (wheelIdleTimerRef.current !== null) {
        window.clearTimeout(wheelIdleTimerRef.current);
      }
      wheelIdleTimerRef.current = window.setTimeout(() => {
        wheelIdleTimerRef.current = null;
        if (!pinchRef.current) setIsInteracting(false);
      }, WHEEL_INTERACT_IDLE_MS);

      const vpRect = vp.getBoundingClientRect();
      const focalOffset = {
        x: e.clientX - (vpRect.left + vpRect.width / 2),
        y: e.clientY - (vpRect.top + vpRect.height / 2),
      };
      const stageSize = getStageSize();
      setView((prev) =>
        zoomViewState(prev, prev.zoom * factor, stageSize, {
          focalOffset,
          preservePanAtMinZoom: spaceHeldRef.current || prev.zoom <= DEFAULT_ZOOM,
        }),
      );
    };

    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      vp.removeEventListener('wheel', onWheel);
      if (wheelIdleTimerRef.current !== null) {
        window.clearTimeout(wheelIdleTimerRef.current);
        wheelIdleTimerRef.current = null;
      }
    };
  }, [getStageSize]);

  useEffect(() => {
    const touches = touchPointersRef.current;

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const prevPinch = pinchRef.current;
      const vp = viewportRef.current;
      if (!prevPinch || !vp || touches.size < 2) return;

      const nextPinch = computePinchGeometry(touches, vp.getBoundingClientRect());
      if (!nextPinch) return;
      pinchRef.current = nextPinch;
      suppressClickRef.current = true;
      const ratio = nextPinch.dist / prevPinch.dist;
      const stageSize = getStageSize();
      setView((prev) => {
        const zoomed = zoomViewState(prev, prev.zoom * ratio, stageSize, {
          focalOffset: { x: prevPinch.midX, y: prevPinch.midY },
          preservePanAtMinZoom: prev.zoom <= DEFAULT_ZOOM,
        });
        return panByOffset(
          zoomed,
          nextPinch.midX - prevPinch.midX,
          nextPinch.midY - prevPinch.midY,
          stageSize,
        );
      });
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
      touches.delete(e.pointerId);
      if (touches.size < 2 && pinchRef.current) {
        pinchRef.current = null;
        if (wheelIdleTimerRef.current === null) setIsInteracting(false);
        scheduleSuppressClickClear();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      touches.clear();
      pinchRef.current = null;
    };
  }, [getStageSize, scheduleSuppressClickClear]);

  useEffect(
    () => () => {
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    },
    [],
  );

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') {
        touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touchPointersRef.current.size >= 2) {
          const vp = viewportRef.current;
          if (vp) {
            pinchRef.current = computePinchGeometry(
              touchPointersRef.current,
              vp.getBoundingClientRect(),
            );
          }
          suppressClickRef.current = true;
          setIsDragging(false);
          setIsInteracting(true);
          onInteractStartRef.current?.();
          return;
        }
      }

      const isMiddleButton = e.button === 1;
      if (!isMiddleButton && e.button !== 0) return;
      // Allow drag-panning over keyboard-focusable state paths while blocking buttons/city pins
      if (isInteractiveTarget(e.target) && !isStatePathTarget(e.target)) return;

      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      const startedInPanMode = spaceHeldRef.current || isMiddleButton;
      if (startedInPanMode) {
        e.preventDefault();
        setIsDragging(true);
        onInteractStartRef.current?.();
      }
      suppressClickRef.current = startedInPanMode;
      startPanDrag(e.pointerId, e.clientX, e.clientY, {
        origX: viewRef.current.pan.x,
        origY: viewRef.current.pan.y,
        startedInPanMode,
      });
    },
    [startPanDrag],
  );

  useEffect(() => {
    if (!spaceHeld) {
      spacePanAnchorRef.current = null;
      return;
    }

    const handleSpaceMove = (e: PointerEvent) => {
      if (dragActiveRef.current) {
        spacePanAnchorRef.current = null;
        return;
      }
      const anchor = spacePanAnchorRef.current;
      if (!anchor) {
        spacePanAnchorRef.current = { x: e.clientX, y: e.clientY };
        onInteractStartRef.current?.();
        return;
      }
      const dx = e.clientX - anchor.x;
      const dy = e.clientY - anchor.y;
      if (dx === 0 && dy === 0) return;
      spacePanAnchorRef.current = { x: e.clientX, y: e.clientY };
      setView((prev) => panByOffset(prev, dx, dy, getStageSize()));
    };

    window.addEventListener('pointermove', handleSpaceMove);
    return () => {
      window.removeEventListener('pointermove', handleSpaceMove);
      spacePanAnchorRef.current = null;
    };
  }, [spaceHeld, getStageSize]);

  useEffect(() => {
    if (!shortcutsEnabled) {
      setSpaceHeld(false);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (isSpaceKey(e)) {
        if (isInteractiveTarget(e.target)) return;
        e.preventDefault();
        if (!e.repeat) setSpaceHeld(true);
        return;
      }

      if (isEditableTarget(e.target)) return;

      const zoomAction = getZoomShortcutAction(e);
      if (zoomAction) {
        e.preventDefault();
        if (zoomAction === 'in') {
          zoomByStep(ZOOM_BUTTON_STEP);
        } else if (zoomAction === 'out') {
          zoomByStep(-ZOOM_BUTTON_STEP);
        } else {
          setView(INITIAL_MAP_VIEW);
        }
        return;
      }

      if (spaceHeldRef.current) {
        const delta = getArrowPanDelta(e);
        if (delta) {
          e.preventDefault();
          setView((prev) => panByOffset(prev, delta.x, delta.y, getStageSize()));
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isSpaceKey(e)) setSpaceHeld(false);
    };

    const handleBlur = () => setSpaceHeld(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [shortcutsEnabled, getStageSize, zoomByStep]);

  useEffect(() => {
    onZoomChange?.(view.zoom);
  }, [view.zoom, onZoomChange]);

  return {
    view,
    setView,
    spaceHeld,
    isDragging,
    isInteracting,
    viewportRef,
    setStageRef,
    getStageSize,
    suppressClickRef,
    resetView,
    handlePointerDown,
  };
}
