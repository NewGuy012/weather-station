import { type RefObject, useEffect, useRef } from 'react';

type DismissRef = RefObject<HTMLElement | null>;
type DismissRefs = DismissRef | ReadonlyArray<DismissRef>;

/** Close an open popover/modal on Escape and optionally on pointerdown outside `ref`. */
export function useDismiss(open: boolean, onClose: () => void, ref?: DismissRefs): void {
  const onCloseRef = useRef(onClose);
  const refTarget = useRef<DismissRefs | undefined>(ref);
  onCloseRef.current = onClose;
  refTarget.current = ref;
  const hasRef = Boolean(ref);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    const onPointerDown = (e: PointerEvent) => {
      const current = refTarget.current;
      if (!current || !(e.target instanceof Node)) return;
      const refs: readonly DismissRef[] = Array.isArray(current)
        ? current
        : [current as DismissRef];
      const mounted = refs.filter((r) => r.current !== null);
      if (mounted.length > 0 && mounted.every((r) => !r.current!.contains(e.target as Node))) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    if (hasRef) window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, hasRef]);
}
