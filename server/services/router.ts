import type { OrchestratorDB } from "../db.js";
import type { AdapterRegistry } from "../adapters/index.js";
import type {
  EffortLevel,
  HarnessId,
  ProjectRole,
  RoutingRule,
  TaskPurpose,
} from "../types.js";

export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  isLocalFree?: boolean;
}

const PRICING_TABLE: Array<{ match: RegExp; pricing: ModelPricing }> = [
  // Local / zero-cost models on Hermes (LM Studio / Ollama / local server)
  {
    match: /(qwen|llama|mistral|gemma|deepseek-r1-distill|phi-|local|ollama)/i,
    pricing: { inputPer1M: 0, outputPer1M: 0, cacheReadPer1M: 0, isLocalFree: true },
  },
  // Claude models
  {
    match: /opus/i,
    pricing: { inputPer1M: 15.0, outputPer1M: 75.0, cacheReadPer1M: 1.5 },
  },
  {
    match: /sonnet/i,
    pricing: { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.3 },
  },
  {
    match: /haiku/i,
    pricing: { inputPer1M: 0.8, outputPer1M: 4.0, cacheReadPer1M: 0.08 },
  },
  // Gemini / AGY models
  {
    match: /(flash-lite|flash_lite)/i,
    pricing: { inputPer1M: 0.075, outputPer1M: 0.3, cacheReadPer1M: 0.01 },
  },
  {
    match: /flash/i,
    pricing: { inputPer1M: 0.15, outputPer1M: 0.6, cacheReadPer1M: 0.02 },
  },
  {
    match: /(gemini|pro|neon)/i,
    pricing: { inputPer1M: 1.25, outputPer1M: 10.0, cacheReadPer1M: 0.125 },
  },
  // OpenAI / Codex models
  {
    match: /(codex-mini|gpt-4o-mini|o4-mini|gpt-5-mini)/i,
    pricing: { inputPer1M: 0.25, outputPer1M: 1.0, cacheReadPer1M: 0.05 },
  },
  {
    match: /(gpt-5|gpt-4|codex)/i,
    pricing: { inputPer1M: 2.0, outputPer1M: 8.0, cacheReadPer1M: 0.2 },
  },
];

export const CLAUDE_SONNET_BASELINE: ModelPricing = {
  inputPer1M: 3.0,
  outputPer1M: 15.0,
  cacheReadPer1M: 0.3,
};

export function getModelPricing(harness: HarnessId, model: string): ModelPricing {
  const m = (model || "").toLowerCase();
  for (const row of PRICING_TABLE) {
    if (row.match.test(m)) return row.pricing;
  }
  if (harness === "hermes") {
    return { inputPer1M: 0, outputPer1M: 0, cacheReadPer1M: 0, isLocalFree: true };
  }
  if (harness === "agy") {
    return { inputPer1M: 0.5, outputPer1M: 3.0, cacheReadPer1M: 0.05 };
  }
  if (harness === "codex") {
    return { inputPer1M: 2.0, outputPer1M: 8.0, cacheReadPer1M: 0.2 };
  }
  return CLAUDE_SONNET_BASELINE;
}

export function estimateCostUsd(
  harness: HarnessId,
  model: string,
  tokens: { inputTokens: number; outputTokens: number; cacheReadTokens?: number }
): { actualUsd: number; baselineUsd: number; savedUsd: number } {
  const pricing = getModelPricing(harness, model);
  const safeTok = (v: number | undefined): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

  const safeInput = safeTok(tokens.inputTokens);
  const safeOutput = safeTok(tokens.outputTokens);
  const cacheRead = Math.min(safeInput, safeTok(tokens.cacheReadTokens));
  const nonCachedInput = Math.max(0, safeInput - cacheRead);

  const actualUsd =
    (nonCachedInput / 1_000_000) * pricing.inputPer1M +
    (cacheRead / 1_000_000) * pricing.cacheReadPer1M +
    (safeOutput / 1_000_000) * pricing.outputPer1M;

  // Baseline = what the same token volume would cost on Claude Sonnet
  const baselineUsd =
    (nonCachedInput / 1_000_000) * CLAUDE_SONNET_BASELINE.inputPer1M +
    (cacheRead / 1_000_000) * CLAUDE_SONNET_BASELINE.cacheReadPer1M +
    (safeOutput / 1_000_000) * CLAUDE_SONNET_BASELINE.outputPer1M;

  const savedUsd = Math.max(0, baselineUsd - actualUsd);
  return {
    actualUsd: Number(actualUsd.toFixed(6)),
    baselineUsd: Number(baselineUsd.toFixed(6)),
    savedUsd: Number(savedUsd.toFixed(6)),
  };
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  // Works reasonably for mixed Korean + English + code (~3.2 chars/token average)
  return Math.max(1, Math.ceil(text.length / 3.2));
}

export function classifyPromptPurpose(prompt: string): {
  purpose: TaskPurpose;
  confidence: number;
  reason: string;
} {
  // Quoted text (commit titles, code, file contents) and negated instructions
  // ("do not edit", "수정하지 마") say nothing about what the user wants done.
  const p = prompt
    .toLowerCase()
    .replace(/`[^`]*`|"[^"\n]*"|“[^”\n]*”/g, " ")
    .replace(/\b(?:do not|don't|dont|never|without)\s+(?:\w+\s+){0,2}?(?:edit|modify|change|touch|write|fix|implement)\w*/g, " ")
    .replace(/(?:수정|변경|편집|작성)(?:하지|은 하지|는 하지)\s*(?:마|말)\S*|수정 금지|건드리지\s*마\S*/g, " ");

  const hardDebug =
    /\b(?:race condition|deadlock|memory leak|root cause|deep debug|heisenbug)\b|메모리 누수|원인 분석|크래시|교착|아키텍처 개편|대규모 리팩터링/;
  const change =
    /\b(?:fix|implement|add|edit|modify|refactor|build|create|rename|remove|delete|migrate)\b|고쳐|수정해|구현해|추가해|만들어|작성해|바꿔|변경해|리팩터링해|삭제해|지원하도록/;
  // A bug report asks for a code change even without a verb like "fix":
  // "the nightly cron job never fires on Mondays" is about code, not a monitoring job.
  // A failure inside a condition ("alert me if the backup doesn't run") is still monitoring.
  const bugReport =
    /\b(?:bugs?|buggy|broken|regression)\b|버그|오작동|(?<!\b(?:if|when|whether|unless)\s+(?:[\w-]+\s+){0,4})\b(?:doesn't|does not|didn't|did not|isn't|is not|won't|will not|never|only|fails? to|stopped)\s+(?:\w+\s+)?(?:work|fire|run|trigger|start|match|execute)\w*\b|(?:작동|동작|실행)(?:하지|되지) 않/;
  const review = /\b(?:review|audit|code review|check (?:the )?diff)\b|리뷰|검토|코드 점검|pr 확인/;
  const periodic =
    /\b(?:monitor(?:ing)?|health ?check|status check|every (?:hour|day|morning|night|week)|daily|hourly|nightly|periodic(?:ally)?)\b|모니터링|정기|주기적|헬스체크|매일|매시간|매주/;
  const summarize = /\b(?:summari[sz]e|summary|translate|changelog|explain)\b|요약|번역|문서화|설명해|주석/;
  const plan = /\b(?:plan|design|architecture|compare|research|strategy|roadmap)\b|설계|계획|아키텍처|비교|리서치|조사|로드맵/;
  const explore =
    /\b(?:find|search|where|list|inspect|scan|grep|look (?:at|into)|read)\b|찾아|검색|탐색|어디에|구조 파악|파일 구조|파일 목록|로그 분석|읽어/;

  if (hardDebug.test(p)) {
    return { purpose: "deep-debug", confidence: 0.84, reason: "고난도 디버깅/대규모 리팩터링 → Claude 고정밀 추론 슬롯 배정" };
  }
  if (change.test(p)) {
    return { purpose: "code", confidence: 0.82, reason: "코드 변경 요청(수정·구현·추가) → 표준 구현 슬롯 배정" };
  }
  if (review.test(p)) {
    return { purpose: "review", confidence: 0.82, reason: "리뷰/검증 요청 → 저비용 검증 슬롯 적합" };
  }
  if (bugReport.test(p)) {
    return { purpose: "code", confidence: 0.8, reason: "버그 보고(오작동 설명) → 표준 구현 슬롯 배정" };
  }
  if (periodic.test(p)) {
    return { purpose: "monitor", confidence: 0.85, reason: "주기적 점검 요청 → 고정비 $0 Hermes 모니터링 슬롯 배정" };
  }
  if (summarize.test(p)) {
    return { purpose: "summarize", confidence: 0.88, reason: "요약/문서화 요청 → 로컬 무료 모델(Hermes)로 처리" };
  }
  if (plan.test(p)) {
    return { purpose: "plan", confidence: 0.83, reason: "설계/계획 요청 → Google Antigravity 독립 쿼터 풀(AGY Pro) 활용" };
  }
  if (explore.test(p)) {
    return { purpose: "explore", confidence: 0.86, reason: "읽기 전용 탐색/분석 요청 → 로컬 모델(Hermes) 오프로딩 적합" };
  }
  return { purpose: "code", confidence: 0.75, reason: "일반 코드 구현 요청 → 표준 구현 슬롯 배정" };
}

/**
 * Per-run cost cap (`--max-budget-usd` for Claude) for a route.
 *
 * A cap belongs to the role or routing rule that sets it, and it is sized for that
 * role's or rule's own engine: the default "monitor" rule, for example, sends work to
 * free local Hermes, so a $0.10 cap there costs nothing to keep. When the user picks
 * an engine explicitly (not "auto") and it is not the engine the role or rule was
 * written for, that cap does not carry over to the chosen engine: a normal coding
 * turn on Claude would otherwise be killed within seconds by a cap meant for Hermes.
 * The cap still applies when
 *  - the user picked the role itself (roleId), since they chose its settings, or
 *  - the explicit engine is the role's/rule's own engine, since the cap was set for it.
 * A cap of 0 means "no cap" everywhere.
 */
export function pickBudgetCap(input: {
  harness: HarnessId;
  hasExplicitHarness: boolean;
  roleChosenByUser: boolean;
  projectRole?: ProjectRole;
  rule?: RoutingRule;
}): { maxBudgetUsd: number; budgetSource?: string } {
  const { harness, hasExplicitHarness, roleChosenByUser, projectRole, rule } = input;
  const candidates: Array<{ cap: number; engine: HarnessId; source: string; pinned: boolean }> = [];
  if (projectRole) {
    candidates.push({
      cap: projectRole.maxBudgetUsd,
      engine: projectRole.harness,
      source: `프로젝트 역할 "${projectRole.name}"`,
      pinned: roleChosenByUser,
    });
  }
  if (rule) {
    candidates.push({
      cap: rule.maxBudgetUsd,
      engine: rule.primaryHarness,
      source: `라우팅 규칙 "${rule.purpose}"`,
      pinned: false,
    });
  }
  // The first source that exists decides, as before: a role's 0 still means "no cap".
  const first = candidates[0];
  if (!first || !(first.cap > 0)) return { maxBudgetUsd: 0 };
  if (hasExplicitHarness && !first.pinned && first.engine !== harness) return { maxBudgetUsd: 0 };
  return { maxBudgetUsd: first.cap, budgetSource: first.source };
}

export interface RouteDecision {
  purpose: TaskPurpose;
  harness: HarnessId;
  model: string;
  effort: EffortLevel;
  /** Per-run cost cap in USD; 0 = no cap. */
  maxBudgetUsd: number;
  /** Where maxBudgetUsd came from, e.g. `routing rule "monitor"`; undefined when there is no cap. */
  budgetSource?: string;
  reason: string;
  roleId?: string;
  roleName?: string;
  roleSystemPrompt?: string;
  wasDowngraded: boolean;
  wasFallback: boolean;
  estimatedSavingsPct: number;
}

export class SmartRouter {
  constructor(
    private readonly db: OrchestratorDB,
    private readonly adapters: AdapterRegistry
  ) {}

  async resolveRoute(input: {
    prompt: string;
    projectId?: string;
    roleId?: string;
    explicitPurpose?: TaskPurpose;
    explicitHarness?: HarnessId | "auto";
    explicitModel?: string;
    explicitEffort?: EffortLevel;
  }): Promise<RouteDecision> {
    // 0. Check explicit ProjectRole or project-level role matching the classified purpose
    let projectRole: ProjectRole | undefined;
    if (input.roleId) {
      projectRole = this.db.getProjectRole(input.roleId) ?? undefined;
    }

    const classified = input.explicitPurpose
      ? { purpose: input.explicitPurpose, confidence: 1, reason: `사용자 지정 목적(${input.explicitPurpose})` }
      : projectRole
        ? { purpose: projectRole.purpose, confidence: 1, reason: `프로젝트 역할(${projectRole.name})` }
        : classifyPromptPurpose(input.prompt);

    if (!projectRole && input.projectId) {
      const roles = this.db.listProjectRoles(input.projectId);
      projectRole = roles.find((r) => r.purpose === classified.purpose);
    }

    const rules = this.db.listRoutingRules();
    const rule: RoutingRule | undefined = rules.find((r) => r.purpose === classified.purpose);

    const hasExplicitHarness = Boolean(input.explicitHarness && input.explicitHarness !== "auto");

    let harness: HarnessId = hasExplicitHarness
      ? (input.explicitHarness as HarnessId)
      : projectRole?.harness ?? rule?.primaryHarness ?? "hermes";
    let model =
      input.explicitModel?.trim() ||
      (hasExplicitHarness
        ? projectRole && projectRole.harness === harness && projectRole.model
          ? projectRole.model
          : this.defaultModelForHarness(harness)
        : projectRole?.model || rule?.primaryModel || this.defaultModelForHarness(harness));
    let effort: EffortLevel =
      input.explicitEffort ?? projectRole?.effort ?? rule?.effort ?? "medium";
    const { maxBudgetUsd, budgetSource } = pickBudgetCap({
      harness,
      hasExplicitHarness,
      roleChosenByUser: Boolean(input.roleId),
      projectRole,
      rule,
    });
    let reason = projectRole
      ? `[프로젝트 역할: ${projectRole.name}] ${projectRole.description || `${harness}/${model} 배정`}`
      : classified.reason;
    let wasDowngraded = false;
    let wasFallback = false;

    // 1. Check daily budget guard (only when in auto mode or primary harness exceeds cap)
    const todaySpend = this.getTodaySpendByHarness();
    const policies = this.db.listBudgetPolicies();
    const scopePolicy = policies.find((p) => p.scope === harness);
    const globalPolicy = policies.find((p) => p.scope === "global");

    if (
      (!input.explicitHarness || input.explicitHarness === "auto") &&
      scopePolicy?.autoDowngrade
    ) {
      const spent = todaySpend[harness] ?? { tokens: 0, usd: 0 };
      const usdRatio = scopePolicy.dailyUsdLimit > 0 ? spent.usd / scopePolicy.dailyUsdLimit : 0;
      const tokRatio = scopePolicy.dailyTokenLimit > 0 ? spent.tokens / scopePolicy.dailyTokenLimit : 0;
      if (usdRatio >= 1 || tokRatio >= 1) {
        harness = scopePolicy.downgradeToHarness;
        model = scopePolicy.downgradeToModel;
        wasDowngraded = true;
        reason = `${scopePolicy.scope.toUpperCase()} 일일 예산 한도 도달 → 자동 다운그레이드(${harness}/${model})`;
      }
    }

    if (
      (!input.explicitHarness || input.explicitHarness === "auto") &&
      globalPolicy?.autoDowngrade &&
      !wasDowngraded
    ) {
      const totalUsd = Object.values(todaySpend).reduce((s, v) => s + v.usd, 0);
      if (globalPolicy.dailyUsdLimit > 0 && totalUsd >= globalPolicy.dailyUsdLimit) {
        harness = globalPolicy.downgradeToHarness;
        model = globalPolicy.downgradeToModel;
        wasDowngraded = true;
        reason = `전체 일일 예산 한도($${globalPolicy.dailyUsdLimit}) 도달 → 로컬/저비용 모델(${harness}/${model})로 자동 전환`;
      }
    }

    // 2. Check binary availability -> automatic fallback if uninstalled (e.g. agy CLI not installed yet)
    const installed = await this.adapters.isInstalled(harness);
    if (!installed) {
      const candidates: Array<{ h: HarnessId; m: string }> = [];
      if (projectRole && projectRole.fallbackHarness !== harness && projectRole.fallbackModel) {
        candidates.push({ h: projectRole.fallbackHarness, m: projectRole.fallbackModel });
      }
      if (rule && rule.fallbackHarness !== harness) {
        candidates.push({ h: rule.fallbackHarness, m: rule.fallbackModel });
      }
      candidates.push(
        { h: "hermes", m: "qwen4-35b" },
        { h: "claude", m: "sonnet" },
        { h: "codex", m: "gpt-5-codex" },
        { h: "agy", m: "pro" }
      );
      for (const c of candidates) {
        if (await this.adapters.isInstalled(c.h)) {
          const orig = harness;
          harness = c.h;
          model = c.m;
          wasFallback = true;
          reason = `${orig} CLI 미설치 → 사용 가능한 ${c.h}(${c.m})로 자동 우회 (원래 의도: ${classified.reason})`;
          break;
        }
      }
    }

    const pricing = getModelPricing(harness, model);
    const estimatedSavingsPct = pricing.isLocalFree
      ? 100
      : Math.max(
          0,
          Math.round(
            (1 -
              (pricing.inputPer1M + pricing.outputPer1M) /
                (CLAUDE_SONNET_BASELINE.inputPer1M + CLAUDE_SONNET_BASELINE.outputPer1M)) *
              100
          )
        );

    return {
      purpose: classified.purpose,
      harness,
      model,
      effort,
      maxBudgetUsd,
      budgetSource,
      reason,
      roleId: projectRole?.id,
      roleName: projectRole?.name,
      roleSystemPrompt: projectRole?.systemPrompt || undefined,
      wasDowngraded,
      wasFallback,
      estimatedSavingsPct,
    };
  }

  defaultModelForHarness(harness: HarnessId): string {
    switch (harness) {
      case "hermes":
        return "qwen4-35b";
      case "agy":
        return "pro";
      case "claude":
        return "sonnet";
      case "codex":
        return "gpt-5-codex";
    }
  }

  getTodaySpendByHarness(): Record<HarnessId, { tokens: number; usd: number }> {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const runs = this.db.listRuns(1000, startOfDay.getTime());
    const acc: Record<HarnessId, { tokens: number; usd: number }> = {
      hermes: { tokens: 0, usd: 0 },
      agy: { tokens: 0, usd: 0 },
      claude: { tokens: 0, usd: 0 },
      codex: { tokens: 0, usd: 0 },
    };
    for (const r of runs) {
      acc[r.harness].tokens += r.inputTokens + r.outputTokens;
      acc[r.harness].usd += r.costUsd;
    }
    return acc;
  }
}
