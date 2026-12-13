import { useEffect, useState } from "react";
import { FileText, FolderOpen, Maximize2, Minimize2 } from "lucide-react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { baseName, isPdfPath, mediaUrl } from "../../lib/media";

interface PreviewPaneProps {
  /** The file shown now. */
  path: string | null;
  /** Images and PDFs seen in this thread, newest last. */
  recent: string[];
  projectId?: string | null;
  onSelect: (path: string) => void;
}

/** Image and PDF viewer for files agents produce (screenshots, renders, reports). */
export function PreviewPane({ path, recent, projectId, onSelect }: PreviewPaneProps) {
  const { tr } = useI18n();
  const [fit, setFit] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setFit(true);
  }, [path]);

  const src = path ? mediaUrl(path, projectId) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3 text-[12px]">
        <span className="min-w-0 flex-1 truncate font-mono text-ink-2" title={path ?? ""}>
          {path ? baseName(path) : tr("No file selected", "선택한 파일 없음")}
        </span>
        {path && !isPdfPath(path) && (
          <button
            type="button"
            onClick={() => setFit((f) => !f)}
            aria-label={fit ? tr("Actual size", "원본 크기") : tr("Fit to panel", "패널에 맞추기")}
            title={fit ? tr("Actual size", "원본 크기") : tr("Fit to panel", "패널에 맞추기")}
            className="rounded p-1 text-ink-3 hover:bg-card hover:text-ink"
          >
            {fit ? <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.5} /> : <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.5} />}
          </button>
        )}
        {path && (
          <button
            type="button"
            onClick={() => void api("/api/files/reveal", { method: "POST", body: JSON.stringify({ path, projectId }) }).catch(() => undefined)}
            aria-label={tr("Show in Finder", "Finder에서 보기")}
            title={tr("Show in Finder", "Finder에서 보기")}
            className="rounded p-1 text-ink-3 hover:bg-card hover:text-ink"
          >
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-deep">
        {!src ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-[12.5px] text-ink-3">
            {tr(
              "Images and PDFs from the conversation open here. Click a thumbnail in the chat.",
              "대화에 나온 이미지와 PDF가 여기에 열립니다. 채팅의 썸네일을 눌러 보세요."
            )}
          </div>
        ) : error ? (
          <div className="p-4 text-[12.5px] text-negative">{error}</div>
        ) : isPdfPath(path!) ? (
          <iframe src={src} title={baseName(path!)} className="h-full w-full border-0 bg-white" />
        ) : (
          <div className={fit ? "flex h-full items-center justify-center p-3" : "p-3"}>
            <img
              src={src}
              alt={baseName(path!)}
              onError={() => setError(tr("Couldn't open this file.", "이 파일을 열 수 없습니다."))}
              className={fit ? "max-h-full max-w-full object-contain" : "max-w-none"}
            />
          </div>
        )}
      </div>

      {recent.length > 1 && (
        <div className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-line p-2">
          {[...recent].reverse().map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onSelect(p)}
              title={p}
              aria-label={tr(`Show ${baseName(p)}`, `${baseName(p)} 보기`)}
              className={`h-12 w-16 shrink-0 overflow-hidden rounded border bg-canvas ${p === path ? "border-accent" : "border-line hover:border-line-strong"}`}
            >
              {isPdfPath(p) ? (
                <FileText className="mx-auto h-4 w-4 text-ink-3" strokeWidth={1.5} />
              ) : (
                <img src={mediaUrl(p, projectId)} alt="" loading="lazy" className="h-full w-full object-cover" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
