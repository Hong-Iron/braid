import { useEffect, useRef, useState } from "react";
import type { ActivityHeatmapDay } from "../types";

interface ContributionHeatmapProps {
  /** Sunday..Saturday columns; null pads days outside the range. */
  weeks: Array<Array<ActivityHeatmapDay | null>>;
  monthLabels: Array<{ weekIdx: number; label: string }>;
  selectedDate: string;
  todayIso: string;
  weekdayLabels: [string, string, string];
  ariaLabel: string;
  onHover: (day: ActivityHeatmapDay | null) => void;
  onSelect: (date: string) => void;
}

const GAP = 3;
const MIN_CELL = 10;
const MAX_CELL = 20;
const AXIS_W = 28;

/**
 * GitHub-style contribution grid. Cells are fixed squares sized to fit the card
 * (10–20px) with a constant 3px gap, instead of being stretched across the width,
 * so short ranges stay compact and long ranges never overflow.
 */
export function ContributionHeatmap({
  weeks,
  monthLabels,
  selectedDate,
  todayIso,
  weekdayLabels,
  ariaLabel,
  onHover,
  onSelect,
}: ContributionHeatmapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setWidth(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cols = Math.max(1, weeks.length);
  const fit = width > 0 ? Math.floor((width - AXIS_W - GAP * (cols - 1)) / cols) : MIN_CELL;
  const cell = Math.max(MIN_CELL, Math.min(MAX_CELL, fit));
  const step = cell + GAP;
  const gridW = cols * step - GAP;
  const gridH = 7 * step - GAP;

  return (
    <div ref={containerRef} className="w-full overflow-x-auto">
      <div style={{ width: AXIS_W + gridW }} className="relative">
        {/* Month labels, positioned on the exact week column they start */}
        <div className="relative h-4" style={{ marginLeft: AXIS_W }}>
          {monthLabels.map((m) => (
            <span
              key={`${m.weekIdx}-${m.label}`}
              style={{ left: m.weekIdx * step }}
              className="absolute top-0 whitespace-nowrap font-mono text-[10.5px] leading-none text-ink-3"
            >
              {m.label}
            </span>
          ))}
        </div>

        <div className="mt-1.5 flex">
          {/* Mon / Wed / Fri axis on rows 1, 3, 5 */}
          <div className="relative shrink-0" style={{ width: AXIS_W, height: gridH }}>
            {[1, 3, 5].map((row, i) => (
              <span
                key={row}
                style={{ top: row * step, height: cell }}
                className="absolute left-0 flex items-center font-mono text-[10px] leading-none text-ink-3"
              >
                {weekdayLabels[i]}
              </span>
            ))}
          </div>

          <div
            role="grid"
            aria-label={ariaLabel}
            onMouseLeave={() => onHover(null)}
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${cols}, ${cell}px)`,
              gridTemplateRows: `repeat(7, ${cell}px)`,
              gridAutoFlow: "column",
              gap: GAP,
            }}
          >
            {weeks.flatMap((week, wIdx) =>
              week.map((day, dIdx) => {
                if (!day) return <span key={`pad-${wIdx}-${dIdx}`} aria-hidden="true" />;
                const isSelected = day.date === selectedDate;
                const isToday = day.date === todayIso;
                return (
                  <button
                    key={day.date}
                    type="button"
                    onMouseEnter={() => onHover(day)}
                    onFocus={() => onHover(day)}
                    onClick={() => onSelect(day.date)}
                    aria-label={`${day.date}: ${day.count}`}
                    aria-pressed={isSelected}
                    className={`heat-cell-${day.level} rounded-[3px] outline-offset-1 transition-[outline-color] duration-100 hover:outline hover:outline-1 hover:outline-ink-2 ${
                      isSelected
                        ? "outline outline-2 outline-ink"
                        : isToday
                          ? "outline outline-1 outline-ink-3"
                          : ""
                    }`}
                  />
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
