import { useState } from "react";
import { FolderOpen, Loader2 } from "lucide-react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";

interface FolderPathInputProps {
  value: string;
  onChange: (path: string) => void;
  /** Called after the user picks a folder in the system dialog. */
  onPicked?: (path: string) => void;
  onEnter?: () => void;
  placeholder?: string;
  className?: string;
  "aria-label"?: string;
}

/** A path field with a "Choose…" button that opens Finder (or the OS folder dialog). */
export function FolderPathInput({
  value,
  onChange,
  onPicked,
  onEnter,
  placeholder = "/Users/.../my-project",
  className = "",
  "aria-label": ariaLabel,
}: FolderPathInputProps) {
  const { tr } = useI18n();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async () => {
    setPicking(true);
    setError(null);
    try {
      const res = await api<{ path?: string; cancelled?: boolean; error?: string }>("/api/system/pick-folder", {
        method: "POST",
        body: JSON.stringify({ prompt: tr("Choose a project folder", "프로젝트 폴더를 선택하세요") }),
      });
      if (res.path) {
        onChange(res.path);
        onPicked?.(res.path);
      } else if (res.error) {
        setError(res.error);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className={`space-y-1 ${className}`}>
      <div className="flex gap-1.5">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onEnter?.()}
          placeholder={placeholder}
          aria-label={ariaLabel ?? tr("Local folder path", "로컬 폴더 경로")}
          className="surface-input h-9 min-w-0 flex-1 px-3 font-mono text-[12px]"
        />
        <button
          type="button"
          onClick={() => void choose()}
          disabled={picking}
          className="btn-secondary inline-flex h-9 shrink-0 items-center gap-1.5 px-3 text-[12.5px] disabled:opacity-60"
        >
          {picking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
          ) : (
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
          )}
          {picking ? tr("Waiting…", "선택 중…") : tr("Choose…", "폴더 선택…")}
        </button>
      </div>
      {error && <div className="text-[11.5px] text-negative">{error}</div>}
    </div>
  );
}

/** The folder name, used to prefill an empty project name. */
export function folderBaseName(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}
