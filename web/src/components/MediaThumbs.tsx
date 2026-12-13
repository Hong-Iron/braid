import { useState } from "react";
import { FileText } from "lucide-react";
import { baseName, isPdfPath, mediaUrl } from "../lib/media";
import { useI18n } from "../lib/i18n";

interface MediaThumbsProps {
  paths: string[];
  projectId?: string | null;
  onOpen: (path: string) => void;
}

/** Small previews of images / PDFs an agent produced or touched; click opens the Preview panel. */
export function MediaThumbs({ paths, projectId, onOpen }: MediaThumbsProps) {
  const { tr } = useI18n();
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const shown = paths.filter((p) => !broken[p]).slice(0, 8);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {shown.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onOpen(p)}
          title={p}
          aria-label={tr(`Open ${baseName(p)} in Preview`, `${baseName(p)} 미리보기에서 열기`)}
          className="group relative h-16 w-24 overflow-hidden rounded-md border border-line bg-deep transition-colors hover:border-accent"
        >
          {isPdfPath(p) ? (
            <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-ink-3">
              <FileText className="h-5 w-5" strokeWidth={1.5} />
              <span className="w-full truncate text-center font-mono text-[10px]">{baseName(p)}</span>
            </span>
          ) : (
            <img
              src={mediaUrl(p, projectId)}
              alt={baseName(p)}
              loading="lazy"
              onError={() => setBroken((b) => ({ ...b, [p]: true }))}
              className="h-full w-full object-cover"
            />
          )}
        </button>
      ))}
    </div>
  );
}
