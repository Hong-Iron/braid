import { useCallback, useEffect, useRef, useState } from "react";

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Persisted numeric pane-size hook backed by localStorage with safe min/max clamping.
 */
export function useResizableSize(
  storageKey: string,
  defaultValue: number,
  min: number,
  max: number
): [number, (next: number | ((prev: number) => number)) => void, () => void] {
  const [size, setSizeState] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return clamp(parsed, min, max);
        }
      }
    } catch {
      // ignore storage errors
    }
    return clamp(defaultValue, min, max);
  });

  const setSize = useCallback(
    (next: number | ((prev: number) => number)) => {
      setSizeState((prev) => {
        const resolved = clamp(typeof next === "function" ? next(prev) : next, min, max);
        try {
          window.localStorage.setItem(storageKey, String(resolved));
        } catch {
          // ignore storage errors
        }
        return resolved;
      });
    },
    [storageKey, min, max]
  );

  const resetSize = useCallback(() => {
    setSize(defaultValue);
  }, [setSize, defaultValue]);

  return [size, setSize, resetSize];
}

interface ResizeHandleProps {
  orientation: "vertical" | "horizontal";
  /** Set true when dragging left/up should INCREASE the pane size (e.g., right sidebar or bottom composer). */
  reverse?: boolean;
  onDelta: (deltaPx: number) => void;
  onReset?: () => void;
  label?: string;
  className?: string;
}

/**
 * Unslop hairline drag-resize divider.
 * - Vertical: renders a 5px hit target spanning full height with a crisp 2px rail on hover/drag.
 * - Horizontal: renders a 5px hit target spanning full width with a crisp 2px rail on hover/drag.
 * - Double-click (or Home key) resets the pane to its default size.
 */
export function ResizeHandle({
  orientation,
  reverse = false,
  onDelta,
  onReset,
  label = "Resize pane",
  className = "",
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef<number>(0);
  const onDeltaRef = useRef(onDelta);
  onDeltaRef.current = onDelta;

  const isVertical = orientation === "vertical";

  useEffect(() => {
    if (!dragging) return;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = isVertical ? "col-resize" : "row-resize";

    const handleMove = (e: PointerEvent) => {
      const pos = isVertical ? e.clientX : e.clientY;
      const rawDelta = pos - lastPosRef.current;
      if (rawDelta !== 0) {
        lastPosRef.current = pos;
        onDeltaRef.current(reverse ? -rawDelta : rawDelta);
      }
    };

    const handleUp = () => {
      setDragging(false);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);

    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [dragging, isVertical, reverse]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    lastPosRef.current = isVertical ? e.clientX : e.clientY;
    setDragging(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 16;
    if (isVertical) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        onDelta(reverse ? -step : step);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onDelta(reverse ? step : -step);
      }
    } else {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        onDelta(reverse ? -step : step);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        onDelta(reverse ? step : -step);
      }
    }
    if (e.key === "Home" && onReset) {
      e.preventDefault();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      title={`${label} (double-click to reset)`}
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      className={`group relative z-20 shrink-0 select-none touch-none ${
        isVertical
          ? "w-[5px] -mx-[2px] cursor-col-resize"
          : "h-[5px] -my-[2px] w-full cursor-row-resize"
      } ${className}`}
    >
      <div
        className={`pointer-events-none absolute transition-colors duration-150 ${
          isVertical
            ? "inset-y-0 left-1/2 w-[2px] -translate-x-1/2"
            : "inset-x-0 top-1/2 h-[2px] -translate-y-1/2"
        } ${
          dragging
            ? "bg-accent"
            : "bg-transparent group-hover:bg-accent/60 group-focus-visible:bg-accent"
        }`}
      />
    </div>
  );
}

interface CornerResizeHandleProps {
  onDelta: (dx: number, dy: number) => void;
  onReset?: () => void;
  label?: string;
}

/**
 * Bottom-right 2D corner resize grip for modal windows (e.g., FileViewerModal).
 */
export function CornerResizeHandle({
  onDelta,
  onReset,
  label = "Resize window",
}: CornerResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const onDeltaRef = useRef(onDelta);
  onDeltaRef.current = onDelta;

  useEffect(() => {
    if (!dragging) return;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "nwse-resize";

    const handleMove = (e: PointerEvent) => {
      const dx = e.clientX - lastRef.current.x;
      const dy = e.clientY - lastRef.current.y;
      if (dx !== 0 || dy !== 0) {
        lastRef.current = { x: e.clientX, y: e.clientY };
        onDeltaRef.current(dx, dy);
      }
    };
    const handleUp = () => setDragging(false);

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [dragging]);

  return (
    <div
      role="separator"
      aria-label={label}
      title={`${label} (double-click to reset)`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        lastRef.current = { x: e.clientX, y: e.clientY };
        setDragging(true);
      }}
      onDoubleClick={onReset}
      className="group absolute bottom-0 right-0 z-20 flex h-4 w-4 cursor-nwse-resize select-none touch-none items-end justify-end p-0.5"
    >
      <svg
        width="10"
        height="10"
        viewBox="0 0 10 10"
        fill="none"
        aria-hidden="true"
        className={`transition-colors ${
          dragging ? "text-accent" : "text-ink-3/60 group-hover:text-accent"
        }`}
      >
        <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    </div>
  );
}
