import { useState } from "react";
import { ArrowUpCircle, X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { dismissUpdate, isUpdateDismissed, type UpdateStatus } from "../lib/updates";

interface UpdateBannerProps {
  status: UpdateStatus | null;
}

/** A slim notice above the current view when a newer release exists. Dismissed per version. */
export function UpdateBanner({ status }: UpdateBannerProps) {
  const { tr } = useI18n();
  const latest = status?.latestVersion ?? null;
  const [dismissed, setDismissed] = useState<string | null>(null);

  if (!status?.updateAvailable || !latest || dismissed === latest || isUpdateDismissed(latest)) {
    return null;
  }

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-b border-line bg-raised px-4 py-2 text-[12.5px]"
    >
      <ArrowUpCircle className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate text-ink">
        {tr(
          `Braid ${latest} is available. You're on ${status.currentVersion}.`,
          `Braid ${latest} 버전이 나왔습니다. 지금은 ${status.currentVersion} 버전입니다.`
        )}
      </span>
      {status.releaseUrl && (
        <a
          href={status.releaseUrl}
          target="_blank"
          rel="noreferrer"
          className="btn-secondary inline-flex h-7 shrink-0 items-center px-2.5 text-[12px]"
        >
          {tr("See what's new", "변경 사항 보기")}
        </a>
      )}
      <button
        type="button"
        onClick={() => {
          dismissUpdate(latest);
          setDismissed(latest);
        }}
        aria-label={tr("Dismiss update notice", "업데이트 알림 닫기")}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-card hover:text-ink"
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.5} />
      </button>
    </div>
  );
}
