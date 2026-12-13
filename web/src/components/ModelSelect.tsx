import { useEffect, useMemo, useState } from "react";
import { List } from "lucide-react";
import type { HarnessId, HarnessModelOption, HarnessStatus } from "../types";
import { useI18n } from "../lib/i18n";

const CUSTOM_SENTINEL = "__braid_custom_model__";

const HARNESS_FALLBACK_MODEL: Record<HarnessId, string> = {
  hermes: "qwen4-35b",
  agy: "pro",
  claude: "sonnet",
  codex: "gpt-5-codex",
};

export function getHarnessModelOptions(
  harness: HarnessId,
  harnesses: HarnessStatus[]
): HarnessModelOption[] {
  const status = harnesses.find((h) => h.id === harness);
  if (!status) {
    const fb = HARNESS_FALLBACK_MODEL[harness];
    return [{ id: fb, label: fb }];
  }
  if (status.modelOptions && status.modelOptions.length > 0) {
    return status.modelOptions;
  }
  return status.models.map((id) => ({ id, label: id }));
}

export function pickDefaultModelForHarness(
  harness: HarnessId,
  harnesses: HarnessStatus[],
  currentModel?: string
): string {
  const options = getHarnessModelOptions(harness, harnesses);
  if (currentModel && options.some((o) => o.id === currentModel)) {
    return currentModel;
  }
  const status = harnesses.find((h) => h.id === harness);
  return status?.activeModel || options[0]?.id || HARNESS_FALLBACK_MODEL[harness];
}

interface ModelSelectProps {
  harness: HarnessId;
  harnesses: HarnessStatus[];
  value: string;
  onChange: (modelId: string) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
  placeholder?: string;
  /** Accessible name for the control; defaults to "Model". */
  "aria-label"?: string;
}

const MODEL_GROUP_EN: Record<string, string> = {
  "로컬 · 커스텀 서버": "Local & Custom Server",
  "최근 사용": "Recently Used",
  "Hermes 카탈로그": "Hermes Catalog",
  "Claude CLI 별칭": "Claude CLI Aliases",
  "로컬 설정 · 최근 사용": "Local Config & Recent",
  "Claude 모델 ID": "Claude Model IDs",
  "Codex 설정": "Codex Config",
  "OpenAI Codex 모델": "OpenAI Codex Models",
  "AGY 단축 별칭": "AGY Shorthand Aliases",
  "AGY 기본 목록": "AGY Default Catalog",
};

const MODEL_LABEL_EN_REPLACEMENTS: Array<[string, string]> = [
  ["활성 기본", "Active Default"],
  ["Claude 기본", "Claude Default"],
  ["최신 Sonnet 별칭", "Latest Sonnet Alias"],
  ["최신 Opus 별칭", "Latest Opus Alias"],
  ["초저토큰 · 5h 리뉴얼", "Ultra-Low Token · 5h Renewal"],
  ["config.toml 기본", "config.toml Default"],
  ["표준 코딩", "Standard Coding"],
  ["고성능 코딩", "High-Performance Coding"],
  ["범용 추론", "General Reasoning"],
  ["경량 · 5h 리뉴얼", "Lightweight · 5h Renewal"],
  ["빠른 추론", "Fast Reasoning"],
  ["심층 추론", "Deep Reasoning"],
  ["AGY Pro 별칭", "AGY Pro Alias"],
  ["AGY 경량 별칭", "AGY Lightweight Alias"],
];

function localizeModelGroup(group: string, isEn: boolean): string {
  if (!isEn) return group;
  if (MODEL_GROUP_EN[group]) return MODEL_GROUP_EN[group];
  if (group.startsWith("AGY 실시간 · ")) {
    return group.replace("AGY 실시간 · ", "AGY Live · ");
  }
  return group;
}

function localizeModelLabel(label: string, isEn: boolean): string {
  if (!isEn) return label;
  let out = label;
  for (const [ko, en] of MODEL_LABEL_EN_REPLACEMENTS) {
    if (out.includes(ko)) out = out.replace(ko, en);
  }
  return out;
}

export function ModelSelect({
  harness,
  harnesses,
  value,
  onChange,
  allowEmpty = false,
  emptyLabel,
  className = "h-8 w-44",
  placeholder,
  "aria-label": ariaLabel,
}: ModelSelectProps) {
  const { tr, isEn } = useI18n();
  const [customMode, setCustomMode] = useState(false);
  const resolvedEmptyLabel = emptyLabel ?? tr("Default Model", "기본 모델");
  const resolvedPlaceholder = placeholder ?? tr("Enter model ID", "모델 ID 입력");
  const resolvedAriaLabel = ariaLabel ?? tr("Model", "모델");

  // Exit custom text mode whenever the user switches harness
  useEffect(() => {
    setCustomMode(false);
  }, [harness]);

  const options = useMemo(
    () => getHarnessModelOptions(harness, harnesses),
    [harness, harnesses]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, HarnessModelOption[]>();
    for (const opt of options) {
      const g = opt.group
        ? localizeModelGroup(opt.group, isEn)
        : tr("Available Models", "사용 가능한 모델");
      const arr = map.get(g) ?? [];
      arr.push(opt);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [options, isEn, tr]);

  const isKnown = !value || options.some((o) => o.id === value);

  if (customMode) {
    return (
      <div className={`inline-flex items-center gap-1 ${className}`}>
        <input
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={resolvedPlaceholder}
          aria-label={resolvedAriaLabel}
          className="surface-input h-full min-w-0 flex-1 px-2 font-mono text-[12px]"
        />
        <button
          type="button"
          onClick={() => setCustomMode(false)}
          className="btn-secondary flex h-full w-7 shrink-0 items-center justify-center"
          title={tr("Back to model list", "모델 목록으로 돌아가기")}
          aria-label={tr("Back to model list", "모델 목록으로 돌아가기")}
        >
          <List className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.5} />
        </button>
      </div>
    );
  }

  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === CUSTOM_SENTINEL) {
          setCustomMode(true);
          return;
        }
        onChange(e.target.value);
      }}
      title={value || resolvedEmptyLabel}
      aria-label={resolvedAriaLabel}
      className={`surface-input truncate px-2 font-mono text-[12px] ${className}`}
    >
      {allowEmpty && <option value="">{resolvedEmptyLabel}</option>}

      {!isKnown && value && (
        <optgroup label={tr("Current Value", "현재 설정 값")}>
          <option value={value}>{value}</option>
        </optgroup>
      )}

      {grouped.map(([groupName, items]) => (
        <optgroup key={groupName} label={groupName}>
          {items.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {localizeModelLabel(opt.label, isEn)}
            </option>
          ))}
        </optgroup>
      ))}

      <optgroup label={tr("Custom", "사용자 지정")}>
        <option value={CUSTOM_SENTINEL}>{tr("Custom input…", "직접 입력…")}</option>
      </optgroup>
    </select>
  );
}
