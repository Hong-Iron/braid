import { getAppVersion } from "../runtime.js";

/**
 * Checks GitHub for a newer Braid release. Only the public "latest release" endpoint
 * is called and nothing about the user or their projects is sent.
 */

export const UPDATE_REPO = process.env.BRAID_UPDATE_REPO || "Hong-Iron/braid";
const CACHE_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  checkedAt: string;
  error: string | null;
}

/** Parses "v1.2.3", "1.2.3-beta.1" etc. Returns null when not a semantic version. */
export function parseVersion(raw: string): { core: [number, number, number]; pre: string | null } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

/** Semver precedence: negative if a < b, positive if a > b, 0 if equal or unparseable. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // 1.0.0 > 1.0.0-rc.1
  if (pb.pre === null) return -1;
  const ia = pa.pre.split(".");
  const ib = pb.pre.split(".");
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const na = /^\d+$/.test(ia[i]) ? Number(ia[i]) : null;
    const nb = /^\d+$/.test(ib[i]) ? Number(ib[i]) : null;
    if (na !== null && nb !== null && na !== nb) return na - nb;
    if (na !== null && nb === null) return -1;
    if (na === null && nb !== null) return 1;
    if (ia[i] !== ib[i]) return ia[i] < ib[i] ? -1 : 1;
  }
  return 0;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class UpdateCheckService {
  private cache: UpdateStatus | null = null;
  private inflight: Promise<UpdateStatus> | null = null;

  constructor(
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly currentVersion: () => string = getAppVersion
  ) {}

  async check(force = false): Promise<UpdateStatus> {
    if (!force && this.cache && Date.now() - Date.parse(this.cache.checkedAt) < CACHE_MS) {
      return this.cache;
    }
    if (!this.inflight) {
      this.inflight = this.fetchLatest().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async fetchLatest(): Promise<UpdateStatus> {
    const current = this.currentVersion();
    const base: UpdateStatus = {
      currentVersion: current,
      latestVersion: null,
      updateAvailable: false,
      releaseName: null,
      releaseUrl: null,
      publishedAt: null,
      checkedAt: new Date().toISOString(),
      error: null,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "braid-update-check",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        // Errors are not cached, so the next call retries.
        return { ...base, error: res.status === 404 ? "No published release found" : `GitHub responded ${res.status}` };
      }
      const body = (await res.json()) as {
        tag_name?: unknown;
        name?: unknown;
        html_url?: unknown;
        published_at?: unknown;
        draft?: unknown;
        prerelease?: unknown;
      };
      const tag = typeof body.tag_name === "string" ? body.tag_name : null;
      const latest = tag ? tag.replace(/^v/, "") : null;
      const status: UpdateStatus = {
        ...base,
        latestVersion: latest,
        updateAvailable: latest !== null && body.draft !== true && compareVersions(latest, current) > 0,
        releaseName: typeof body.name === "string" && body.name ? body.name : tag,
        releaseUrl: typeof body.html_url === "string" ? body.html_url : null,
        publishedAt: typeof body.published_at === "string" ? body.published_at : null,
      };
      this.cache = status;
      return status;
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      return { ...base, error: aborted ? "Update check timed out" : "Could not reach GitHub" };
    } finally {
      clearTimeout(timer);
    }
  }
}
