import type { OrchestratorDB } from "../db.js";
import type { ExecutionRunner } from "./runner.js";
import type { ScheduleItem } from "../types.js";
import { execQuick, resolveBinary } from "../adapters/base.js";

function parseField(expr: string, min: number, max: number, allowSevenAsZero = false): Set<number> {
  const result = new Set<number>();
  const parts = expr.split(",");
  if (parts.length === 0) return result;

  const normalizeVal = (raw: string): number | null => {
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    if (allowSevenAsZero && n === 7) return 0;
    if (n < min || n > max) return null;
    return n;
  };

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) return new Set();
    const slashParts = trimmed.split("/");
    if (slashParts.length > 2) return new Set();
    const [rangePart, stepPart] = slashParts;

    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return new Set();
      step = Number(stepPart);
      if (step < 1) return new Set();
    }

    if (rangePart === "*") {
      for (let v = min; v <= max; v += step) result.add(v);
    } else if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2) return new Set();
      const a = normalizeVal(bounds[0]);
      const b = normalizeVal(bounds[1]);
      if (a === null || b === null || a > b) return new Set();
      for (let v = a; v <= b; v += step) result.add(v);
    } else {
      const v = normalizeVal(rangePart);
      if (v === null) return new Set();
      result.add(v);
    }
  }
  return result;
}

export function validateCronExpr(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const mins = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const doms = parseField(parts[2], 1, 31);
  const mons = parseField(parts[3], 1, 12);
  const dows = parseField(parts[4], 0, 6, true);
  return mins.size > 0 && hours.size > 0 && doms.size > 0 && mons.size > 0 && dows.size > 0;
}

export function computeNextCronRun(expr: string, fromMs = Date.now()): number | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const mins = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const doms = parseField(parts[2], 1, 31);
  const mons = parseField(parts[3], 1, 12);
  const dows = parseField(parts[4], 0, 6, true);
  if (!mins.size || !hours.size || !doms.size || !mons.size || !dows.size) return null;

  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const limit = 366 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (
      mons.has(cursor.getMonth() + 1) &&
      doms.has(cursor.getDate()) &&
      dows.has(cursor.getDay()) &&
      hours.has(cursor.getHours()) &&
      mins.has(cursor.getMinutes())
    ) {
      return cursor.getTime();
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

function parseHm(hm: string | null | undefined): number | null {
  if (!hm) return null;
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Computes exact rolling next execution timestamp: `fromMs + intervalMinutes * 60_000`,
 * optionally clamped into the configured daily active window (e.g. "07:00" ~ "23:00").
 * Ideal for rolling 5-hour quota window renewals (e.g. 302 min = 5h 2m after last send).
 */
export function computeNextIntervalRun(
  intervalMinutes: number,
  fromMs = Date.now(),
  activeWindowStart?: string | null,
  activeWindowEnd?: string | null
): number {
  const safeFrom = Number.isFinite(fromMs) ? fromMs : Date.now();
  const finiteInterval = Number.isFinite(intervalMinutes) ? intervalMinutes : 60;
  const safeInterval = Math.max(1, Math.min(43_200, Math.round(finiteInterval)));
  const candidate = new Date(safeFrom + safeInterval * 60_000);

  const startMin = parseHm(activeWindowStart);
  const endMin = parseHm(activeWindowEnd);
  if (startMin === null || endMin === null || startMin === endMin) {
    return candidate.getTime();
  }

  const curMin = candidate.getHours() * 60 + candidate.getMinutes();

  if (startMin < endMin) {
    // Daytime window (e.g. 07:00 - 23:00)
    if (curMin < startMin) {
      candidate.setHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
    } else if (curMin >= endMin) {
      candidate.setDate(candidate.getDate() + 1);
      candidate.setHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
    }
  } else {
    // Overnight window (e.g. 22:00 - 06:00)
    if (curMin >= endMin && curMin < startMin) {
      candidate.setHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
    }
  }

  return candidate.getTime();
}

export function computeNextRunForSchedule(sch: Pick<
  ScheduleItem,
  "scheduleType" | "cronExpr" | "intervalMinutes" | "activeWindowStart" | "activeWindowEnd" | "runAt"
>, fromMs = Date.now()): number | null {
  if (sch.scheduleType === "interval" && sch.intervalMinutes && sch.intervalMinutes > 0) {
    return computeNextIntervalRun(
      sch.intervalMinutes,
      fromMs,
      sch.activeWindowStart,
      sch.activeWindowEnd
    );
  }
  if (sch.scheduleType === "cron" && sch.cronExpr) {
    return computeNextCronRun(sch.cronExpr, fromMs);
  }
  if (sch.scheduleType === "once") {
    return sch.runAt ?? null;
  }
  return null;
}

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningIds = new Set<string>();

  constructor(
    private readonly db: OrchestratorDB,
    private readonly runner: ExecutionRunner
  ) {}

  start(): void {
    if (this.timer) return;
    for (const s of this.db.listSchedules()) {
      if (s.enabled && !s.nextRunAt) {
        const next = computeNextRunForSchedule(s);
        if (next) this.db.updateSchedule(s.id, { nextRunAt: next });
      }
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, 15_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    const now = Date.now();
    const schedules = this.db.listSchedules();
    for (const sch of schedules) {
      if (!sch.enabled || !sch.nextRunAt) continue;
      if (sch.nextRunAt > now) continue;
      if (this.runningIds.has(sch.id)) continue;

      this.runningIds.add(sch.id);
      const nextAfter =
        sch.scheduleType === "once" ? null : computeNextRunForSchedule(sch, now);

      this.db.updateSchedule(sch.id, {
        nextRunAt: nextAfter,
        enabled: sch.scheduleType === "once" ? false : sch.enabled,
        lastStatus: "running",
      });

      this.runner
        .runSchedule(sch.id)
        .then(() => {
          // For rolling interval jobs (like 5h renewal), anchor the next run to actual completion time
          if (sch.scheduleType === "interval" && sch.intervalMinutes) {
            const latest = this.db.getSchedule(sch.id);
            if (latest?.enabled) {
              const alignedNext = computeNextIntervalRun(
                sch.intervalMinutes,
                Date.now(),
                latest.activeWindowStart,
                latest.activeWindowEnd
              );
              this.db.updateSchedule(sch.id, { nextRunAt: alignedNext });
            }
          }
        })
        .catch(() => {
          // status already logged in runner
        })
        .finally(() => {
          this.runningIds.delete(sch.id);
        });
    }
  }

  async readNativeHermesCrons(): Promise<{ available: boolean; raw: string }> {
    const bin = resolveBinary("hermes");
    if (!bin) return { available: false, raw: "" };
    const res = await execQuick(bin, ["cron", "list"], 5000);
    return { available: res.ok, raw: res.stdout.trim() || res.stderr.trim() };
  }

  async listHermesSendTargets(): Promise<{ available: boolean; targets: string[]; raw: string }> {
    const bin = resolveBinary("hermes");
    if (!bin) return { available: false, targets: [], raw: "" };
    const res = await execQuick(bin, ["send", "--list"], 5000);
    const raw = (res.stdout || res.stderr).trim();
    const targets: string[] = [];
    if (res.ok) {
      for (const line of raw.split("\n")) {
        const cleaned = line.trim();
        if (!cleaned) continue;
        const m = cleaned.match(
          /^((?:telegram|discord|slack|whatsapp|signal|matrix|mattermost|imessage|email|sms)(?::[^\s]+)?)/i
        );
        if (m?.[1]) targets.push(m[1]);
      }
    }
    return { available: res.ok, targets: Array.from(new Set(targets)), raw };
  }
}
