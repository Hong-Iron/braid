import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

export interface UpdateStatus {
  currentVersion: string;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  releaseName?: string | null;
  releaseUrl?: string | null;
  publishedAt?: string | null;
  checkedAt?: string;
  error?: string | null;
  /** True when automatic checks are turned off in Settings. */
  disabled?: boolean;
}

const RECHECK_MS = 6 * 60 * 60 * 1000;
const DISMISS_KEY = "braid_update_dismissed";

/**
 * Asks the local server whether a newer Braid release exists: on load and every 6 hours
 * while automatic checks are on. `checkNow` forces a fresh check (used by Settings).
 */
export function useUpdateCheck(enabled: boolean) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async (force: boolean) => {
    setChecking(true);
    try {
      setStatus(await api<UpdateStatus>(`/api/update${force ? "?refresh=1" : ""}`));
    } catch {
      // keep the last known status
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    if (!enabled) return;
    const timer = window.setInterval(() => void load(false), RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [enabled, load]);

  return { status, checking, checkNow: () => load(true) };
}

export function isUpdateDismissed(version: string): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === version;
  } catch {
    return false;
  }
}

export function dismissUpdate(version: string): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, version);
  } catch {
    // ignore storage errors
  }
}
