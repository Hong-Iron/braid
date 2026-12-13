import { useState } from "react";
import { Check, Copy, Globe, RotateCcw } from "lucide-react";
import type {
  AppLanguage,
  AppSettings,
  EffortLevel,
  FontScale,
  HarnessId,
  HarnessStatus,
  PermissionMode,
  ThemeAccent,
  ThemeMode,
  ThemeRamp,
  UiDensity,
} from "../types";
import { ALL_HARNESSES, formatTokens, formatUsdFixed, HARNESS_META } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { RoutingMatrixCard } from "../components/RoutingMatrixCard";
import type { UpdateStatus } from "../lib/updates";

interface SettingsViewProps {
  settings: AppSettings;
  dbPath: string;
  harnesses: HarnessStatus[];
  onRefreshHarnesses: () => Promise<void>;
  onUpdate: (patch: Partial<AppSettings>) => Promise<void>;
  onReset: () => Promise<void>;
  updateStatus: UpdateStatus | null;
  checkingUpdate: boolean;
  onCheckUpdate: () => Promise<void>;
}

const RAMP_SWATCHES: Array<{
  id: ThemeRamp;
  label: string;
  descEn: string;
  descKo: string;
  dark: [string, string, string];
  light: [string, string, string];
}> = [
  {
    id: "graphite",
    label: "Graphite",
    descEn: "Pure achromatic neutral ramp",
    descKo: "순수 무채색 뉴트럴 램프",
    dark: ["#0f0f10", "#19191b", "#ededed"],
    light: ["#f2f2f4", "#ffffff", "#171717"],
  },
  {
    id: "warm",
    label: "Warm",
    descEn: "Warm stone and paper tone",
    descKo: "따뜻한 스톤 · 페이퍼 톤",
    dark: ["#12110f", "#1c1a18", "#efe9de"],
    light: ["#efe9df", "#fdfbf7", "#1f1b16"],
  },
  {
    id: "ink",
    label: "Ink",
    descEn: "Deep ink blue-black tone",
    descKo: "깊은 잉크 블루블랙 톤",
    dark: ["#07080d", "#11141c", "#eef0f5"],
    light: ["#eaedf3", "#ffffff", "#111827"],
  },
];

const ACCENT_OPTIONS: Array<{ id: ThemeAccent; label: string; color: string }> = [
  { id: "emerald", label: "Emerald", color: "#4cc38a" },
  { id: "cobalt", label: "Cobalt", color: "#5b9cf6" },
  { id: "amber", label: "Amber", color: "#d99b52" },
  { id: "mono", label: "Monochrome", color: "#a1a1a6" },
];

export function SettingsView({
  settings,
  dbPath,
  harnesses,
  onRefreshHarnesses,
  onUpdate,
  onReset,
  updateStatus,
  checkingUpdate,
  onCheckUpdate,
}: SettingsViewProps) {
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const { tr } = useI18n();

  const patch = async (next: Partial<AppSettings>) => {
    await onUpdate(next);
    const nextLang = next.language ?? settings.language;
    setSavedMsg(nextLang === "en" ? "Settings saved" : "설정이 저장되었습니다");
    window.setTimeout(() => setSavedMsg(null), 1800);
  };

  const handleReset = async () => {
    await onReset();
    setSavedMsg("Reset to defaults");
    window.setTimeout(() => setSavedMsg(null), 1800);
  };

  const handleCopyJson = () => {
    navigator.clipboard?.writeText(JSON.stringify(settings, null, 2));
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1500);
  };

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-ink">{tr("Settings", "설정")}</h1>
          <p className="mt-1 text-[13px] text-ink-2">
            {tr(
              "Configure language, theme, palette tone, typography, number formatting, and orchestration defaults.",
              "언어, 테마, 팔레트 톤, 글자 크기, 숫자 표기, 오케스트레이션 기본값을 조절합니다."
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {savedMsg && (
            <span className="rounded-lg border border-line bg-card px-3 py-1.5 text-[12px] text-accent">
              {savedMsg}
            </span>
          )}
          <button
            onClick={handleCopyJson}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-[12.5px]"
          >
            {copiedJson ? (
              <Check className="h-4 w-4 text-accent" strokeWidth={1.5} />
            ) : (
              <Copy className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
            )}
            {copiedJson ? tr("Copied", "복사됨") : tr("Copy JSON", "JSON 복사")}
          </button>
          <button
            onClick={() => void handleReset()}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-[12.5px]"
          >
            <RotateCcw className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
            {tr("Reset Defaults", "기본값 복원")}
          </button>
        </div>
      </div>

      {/* Section 0: Language (Default English) */}
      <section className="surface-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-ink-2" strokeWidth={1.5} />
              <h2 className="text-[14px] font-semibold text-ink">
                {tr("Language", "언어 설정 (Language)")}
              </h2>
            </div>
            <p className="mt-0.5 text-[12.5px] text-ink-3">
              {tr(
                "English is the default interface language. Changes apply immediately across all views and persist in SQLite.",
                "기본 인터페이스는 영어(English)입니다. 변경 즉시 전체 화면에 반영되며 SQLite에 영구 저장됩니다."
              )}
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
            {(
              [
                { id: "en", label: "English (Default)" },
                { id: "ko", label: "한국어 (Korean)" },
              ] as Array<{ id: AppLanguage; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => void patch({ language: opt.id })}
                className={`h-8.5 shrink-0 whitespace-nowrap rounded-md px-4 font-medium transition-colors duration-150 ${
                  settings.language === opt.id
                    ? "bg-raised text-ink"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Section 1: Purpose-Based Harness & Model Assignment */}
      <RoutingMatrixCard
        harnesses={harnesses}
        onRefreshHarnesses={onRefreshHarnesses}
        onNotice={(msg) => {
          setSavedMsg(msg);
          window.setTimeout(() => setSavedMsg(null), 2000);
        }}
      />

      {/* Section 2: Theme & Appearance */}
      <section className="surface-card p-5 space-y-5">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">
            {tr("Theme & Appearance", "테마 · 외관")}
          </h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">
            {tr(
              "Applied immediately across the entire interface and saved to both SQLite and browser storage.",
              "변경 즉시 전체 화면에 반영되며 SQLite와 브라우저에 함께 저장됩니다."
            )}
          </p>
        </div>

        {/* Light / Dark / System Mode */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-medium text-ink-2">
            {tr("Color Mode", "화면 모드")}
          </div>
          <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
            {(
              [
                { id: "dark", en: "Dark", ko: "다크" },
                { id: "light", en: "Light", ko: "라이트" },
                { id: "system", en: "System", ko: "시스템" },
              ] as Array<{ id: ThemeMode; en: string; ko: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                onClick={() => void patch({ themeMode: opt.id })}
                className={`h-8 rounded-md px-4 font-medium transition-colors duration-150 ${
                  settings.themeMode === opt.id
                    ? "bg-raised text-ink"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {tr(opt.en, opt.ko)}
              </button>
            ))}
          </div>
        </div>

        {/* Neutral Ramp Picker (Graphite / Warm / Ink) */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-medium text-ink-2">
            {tr("Neutral Surface Ramp", "팔레트 톤 (Neutral Ramp)")}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {RAMP_SWATCHES.map((ramp) => {
              const selected = settings.themeRamp === ramp.id;
              const palette = settings.themeMode === "light" ? ramp.light : ramp.dark;
              return (
                <button
                  key={ramp.id}
                  onClick={() => void patch({ themeRamp: ramp.id })}
                  className={`flex items-center justify-between rounded-xl border p-3.5 text-left transition-colors duration-150 ${
                    selected
                      ? "border-line-strong bg-raised"
                      : "border-line bg-canvas hover:border-line-strong"
                  }`}
                >
                  <div>
                    <div className="text-[13.5px] font-medium text-ink">{ramp.label}</div>
                    <div className="mt-0.5 text-[12px] text-ink-3">
                      {tr(ramp.descEn, ramp.descKo)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {palette.map((hex) => (
                      <span
                        key={hex}
                        className="h-5 w-5 rounded-md border border-line"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Accent Color */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-medium text-ink-2">
            {tr("Accent Color (Savings & Active Indicators)", "강조 색 (절감액 · 활성 지표)")}
          </div>
          <div className="flex flex-wrap gap-2">
            {ACCENT_OPTIONS.map((acc) => {
              const selected = settings.themeAccent === acc.id;
              return (
                <button
                  key={acc.id}
                  onClick={() => void patch({ themeAccent: acc.id })}
                  className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-[12.5px] transition-colors duration-150 ${
                    selected
                      ? "border-line-strong bg-raised text-ink"
                      : "border-line bg-canvas text-ink-2 hover:text-ink"
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: acc.color }}
                  />
                  {acc.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Density & Font Scale */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-ink-2">
              {tr("Interface Density", "인터페이스 밀도")}
            </div>
            <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
              {(
                [
                  { id: "compact", en: "Compact", ko: "컴팩트" },
                  { id: "default", en: "Default", ko: "보통" },
                  { id: "comfortable", en: "Comfortable", ko: "여유롭게" },
                ] as Array<{ id: UiDensity; en: string; ko: string }>
              ).map((d) => (
                <button
                  key={d.id}
                  onClick={() => void patch({ density: d.id })}
                  className={`h-8 rounded-md px-3.5 font-medium transition-colors duration-150 ${
                    settings.density === d.id ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"
                  }`}
                >
                  {tr(d.en, d.ko)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-ink-2">
              {tr("Font Size", "글자 크기")}
            </div>
            <div className="inline-flex rounded-lg border border-line bg-deep p-0.5 text-[12.5px]">
              {(
                [
                  { id: "sm", en: "Small", ko: "작게" },
                  { id: "md", en: "Medium", ko: "보통" },
                  { id: "lg", en: "Large", ko: "크게" },
                ] as Array<{ id: FontScale; en: string; ko: string }>
              ).map((fs) => (
                <button
                  key={fs.id}
                  onClick={() => void patch({ fontScale: fs.id })}
                  className={`h-8 rounded-md px-3.5 font-medium transition-colors duration-150 ${
                    settings.fontScale === fs.id
                      ? "bg-raised text-ink"
                      : "text-ink-3 hover:text-ink"
                  }`}
                >
                  {tr(fs.en, fs.ko)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Number Formatting */}
      <section className="surface-card p-5 space-y-4">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">
            {tr("Number & Token Formatting", "숫자 · 토큰 표기")}
          </h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">
            {tr("Live preview: ", "현재 미리보기: ")}
            <span className="font-mono text-ink tabular-nums">
              {formatTokens(5_586_990_000)} tok · {formatUsdFixed(11_478.19)}
            </span>
          </p>
        </div>

        <div className="space-y-2.5 text-[13px] text-ink-2">
          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-canvas px-4 py-3">
            <div>
              <div className="font-medium text-ink">
                {tr("Use 3-digit comma separators (,)", "세 자리마다 천 단위 콤마(,) 표시")}
              </div>
              <div className="text-[12px] text-ink-3">
                {tr("e.g. 1,234 / 5,586.99M / $11,478.19", "예: 1,234 / 5,586.99M / $11,478.19")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.useCommas}
              onChange={(e) => void patch({ useCommas: e.target.checked })}
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-canvas px-4 py-3">
            <div>
              <div className="font-medium text-ink">
                {tr("Compact large token counts (k / M)", "대용량 토큰 축약 표기 (k / M)")}
              </div>
              <div className="text-[12px] text-ink-3">
                {tr(
                  "Disable to display exact full digits (e.g. 5,586,990,000)",
                  "끄면 전체 자릿수 그대로 표시합니다 (예: 5,586,990,000)"
                )}
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.compactTokens}
              onChange={(e) => void patch({ compactTokens: e.target.checked })}
            />
          </label>
        </div>
      </section>

      {/* Section 3: Orchestration & Renewal Defaults */}
      <section className="surface-card p-5 space-y-4">
        <h2 className="text-[14px] font-semibold text-ink">
          {tr("Orchestration & Renewal Defaults", "오케스트레이션 · 예약 기본값")}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default Harness", "기본 실행 하네스")}
            </label>
            <select
              aria-label={tr("Default Harness", "기본 실행 하네스")}
              value={settings.defaultHarness}
              onChange={(e) => void patch({ defaultHarness: e.target.value as HarnessId | "auto" })}
              className="surface-input h-9 w-full px-3"
            >
              <option value="auto">{tr("Auto (Purpose Routing)", "자동 (목적별 라우팅)")}</option>
              {ALL_HARNESSES.map((h) => (
                <option key={h} value={h}>
                  {HARNESS_META[h].label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default Permission Mode", "기본 권한 모드")}
            </label>
            <select
              aria-label={tr("Default Permission Mode", "기본 권한 모드")}
              value={settings.defaultPermissionMode}
              onChange={(e) =>
                void patch({ defaultPermissionMode: e.target.value as PermissionMode })
              }
              className="surface-input h-9 w-full px-3"
            >
              <option value="acceptEdits">Accept Edits</option>
              <option value="plan">{tr("Plan (Read-only)", "Plan (읽기 전용)")}</option>
              <option value="auto">Auto</option>
              <option value="bypass">Bypass</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default Effort Level", "기본 추론 강도 (Effort)")}
            </label>
            <select
              aria-label={tr("Default Effort Level", "기본 추론 강도 (Effort)")}
              value={settings.defaultEffort}
              onChange={(e) => void patch({ defaultEffort: e.target.value as EffortLevel })}
              className="surface-input h-9 w-full px-3"
            >
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="xhigh">xhigh</option>
              <option value="max">max</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default 5h Renewal Interval (min)", "기본 5시간 리뉴얼 주기 (분)")}
            </label>
            <input
              aria-label={tr("Default 5h Renewal Interval (min)", "기본 5시간 리뉴얼 주기 (분)")}
              type="number"
              min={15}
              max={1440}
              value={settings.defaultRenewalMinutes}
              onChange={(e) => void patch({ defaultRenewalMinutes: Number(e.target.value) })}
              className="surface-input h-9 w-full px-3 font-mono"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default Active Start Time", "기본 활동 시작 시각")}
            </label>
            <input
              aria-label={tr("Default Active Start Time", "기본 활동 시작 시각")}
              type="time"
              value={settings.defaultActiveStart}
              onChange={(e) => void patch({ defaultActiveStart: e.target.value })}
              className="surface-input h-9 w-full px-3 font-mono"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] text-ink-2">
              {tr("Default Active End Time", "기본 활동 종료 시각")}
            </label>
            <input
              aria-label={tr("Default Active End Time", "기본 활동 종료 시각")}
              type="time"
              value={settings.defaultActiveEnd}
              onChange={(e) => void patch({ defaultActiveEnd: e.target.value })}
              className="surface-input h-9 w-full px-3 font-mono"
            />
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-canvas px-4 py-3 text-[13px]">
          <div>
            <div className="font-medium text-ink">
              {tr(
                "Prefer Hermes local model ($0) for handoff compression",
                "핸드오프 시 Hermes 로컬 모델($0) 우선 압축"
              )}
            </div>
            <div className="text-[12px] text-ink-3">
              {tr(
                "Summarize long conversations with a free local model to cut paid input tokens",
                "대화가 길어지면 무료 로컬 모델로 요약해 유료 입력 토큰을 절감합니다"
              )}
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.autoCompressHandoffWithHermes}
            onChange={(e) => void patch({ autoCompressHandoffWithHermes: e.target.checked })}
          />
        </label>
      </section>

      {/* Updates */}
      <section className="surface-card p-5 space-y-3 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">{tr("Updates", "업데이트")}</h2>
            <p className="mt-0.5 font-mono text-[12px] text-ink-3">
              {tr("Current version", "현재 버전")} {updateStatus?.currentVersion ?? "—"}
              {updateStatus?.latestVersion
                ? ` · ${tr("latest", "최신")} ${updateStatus.latestVersion}`
                : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onCheckUpdate()}
            disabled={checkingUpdate}
            className="btn-secondary h-8 px-3 text-[12px] disabled:opacity-60"
          >
            {checkingUpdate ? tr("Checking…", "확인 중…") : tr("Check now", "지금 확인")}
          </button>
        </div>

        {updateStatus && !updateStatus.disabled && updateStatus.checkedAt && (
          <div className="rounded-lg border border-line bg-canvas px-3.5 py-2.5">
            {updateStatus.error ? (
              <span className="text-ink-3">
                {tr("Couldn't check: ", "확인하지 못했습니다: ")}
                {updateStatus.error}
              </span>
            ) : updateStatus.updateAvailable ? (
              <span className="text-ink">
                {tr(
                  `Braid ${updateStatus.latestVersion} is available.`,
                  `Braid ${updateStatus.latestVersion} 버전을 받을 수 있습니다.`
                )}{" "}
                {updateStatus.releaseUrl && (
                  <a
                    href={updateStatus.releaseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent underline underline-offset-2"
                  >
                    {tr("Open release page", "릴리스 페이지 열기")}
                  </a>
                )}
              </span>
            ) : (
              <span className="text-ink-2">{tr("You're on the latest version.", "최신 버전을 사용 중입니다.")}</span>
            )}
          </div>
        )}

        <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-canvas px-4 py-3 text-[13px]">
          <div>
            <div className="font-medium text-ink">
              {tr("Check for updates automatically", "업데이트 자동 확인")}
            </div>
            <div className="text-[12px] text-ink-3">
              {tr(
                "Asks GitHub for the latest Braid release on launch and every 6 hours. Nothing about you or your projects is sent.",
                "실행할 때와 6시간마다 GitHub에서 최신 Braid 릴리스를 확인합니다. 사용자나 프로젝트 정보는 보내지 않습니다."
              )}
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.checkForUpdates}
            onChange={(e) => void patch({ checkForUpdates: e.target.checked })}
          />
        </label>
      </section>

      {/* Section 4: Local Storage Info */}
      <section className="surface-card p-5 space-y-2 text-[12.5px]">
        <h2 className="text-[14px] font-semibold text-ink">
          {tr("Local Storage", "로컬 저장소")}
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3.5 py-2.5 font-mono text-[12px]">
          <span className="text-ink-3">SQLite DB</span>
          <span className="text-ink break-all">{dbPath || ".data/braid.db"}</span>
        </div>
      </section>
    </div>
  );
}
