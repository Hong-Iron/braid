import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight } from "lucide-react";
import type { HandoffMetadata } from "../types";
import { formatPercent, formatTokens, HARNESS_META } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { MarkdownView } from "./MarkdownView";

export function HandoffCard({ meta }: { meta: HandoffMetadata }) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const from = HARNESS_META[meta.fromHarness];
  const to = HARNESS_META[meta.toHarness];
  const pct =
    meta.rawEstimatedTokens > 0
      ? Math.max(0, Math.round((meta.tokensSaved / meta.rawEstimatedTokens) * 100))
      : 0;

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-line bg-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left transition-colors duration-150 hover:bg-raised/60"
      >
        <div className="flex items-center gap-2 text-[13px]">
          {open ? (
            <ChevronDown className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
          )}
          <span className="font-medium text-ink">{tr("Handoff", "핸드오프")}</span>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-raised px-2 py-0.5 text-[12px] text-ink">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: from.dotColor }} />
            {from.label}
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
          <span className="inline-flex items-center gap-1.5 rounded-md bg-raised px-2 py-0.5 text-[12px] text-ink">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: to.dotColor }} />
            {to.label}
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[12px] tabular-nums">
          {meta.compressor === "raw" ? (
            <span className="text-ink-2">{formatTokens(meta.compressedTokens)} tok</span>
          ) : (
            <span className="text-accent">
              {formatTokens(meta.rawEstimatedTokens)} → {formatTokens(meta.compressedTokens)} tok (
              {tr(`${formatPercent(pct)} compressed`, `${formatPercent(pct)} 압축`)})
            </span>
          )}
          <span className="text-ink-3">
            {meta.compressor === "hermes-local"
              ? tr("Hermes local compression", "Hermes 로컬 압축")
              : meta.compressor === "raw"
                ? tr("Previous stage output, uncompressed", "이전 단계 결과 원문 전달")
                : tr("Structured compression", "구조화 압축")}
          </span>
        </div>
      </button>

      {open && (
        <div className="space-y-3 border-t border-line bg-canvas px-4 py-3">
          {meta.touchedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {meta.touchedFiles.slice(0, 12).map((f) => (
                <span
                  key={f}
                  className="rounded bg-raised px-2 py-0.5 font-mono text-[11px] text-ink-2"
                >
                  {f}
                </span>
              ))}
            </div>
          )}
          <MarkdownView content={meta.packet} />
        </div>
      )}
    </div>
  );
}
