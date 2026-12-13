import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OrchestratorDB } from "../db.js";
import type { GraphifyService } from "./graphify.js";
import type {
  HarnessId,
  LocalDiscoveredSkill,
  Project,
  SharedSkill,
  SkillCategory,
} from "../types.js";

interface BuiltInSkillDef {
  slug: string;
  name: string;
  slashCommand: string;
  category: SkillCategory;
  description: string;
  inspiration: string;
  sourceUrl: string;
  modes: string[];
  activeMode: string;
  enabledGlobal: boolean;
  instructions: string;
}

export const BUILT_IN_SKILLS: BuiltInSkillDef[] = [
  {
    slug: "graphify",
    name: "Graphify (코드베이스 지식 그래프)",
    slashCommand: "/graphify",
    category: "knowledge-graph",
    description:
      "프로젝트의 파일·심볼·의존성 관계를 로컬 지식 그래프(.braid/graphify/GRAPH_REPORT.md)로 구조화해 4개 하네스가 공유하고, 반복적인 전체 탐색 토큰을 대폭 절감합니다.",
    inspiration: "Graphify-Labs/graphify",
    sourceUrl: "https://github.com/Graphify-Labs/graphify",
    modes: ["auto-inject", "report-only"],
    activeMode: "auto-inject",
    enabledGlobal: true,
    instructions: [
      "## Graphify Structural Memory Protocol",
      "- Before running broad directory scans or recursive greps, consult the project's pre-built knowledge graph (`.braid/graphify/GRAPH_REPORT.md` or the injected Graphify summary).",
      "- Identify the exact hub modules, clusters, and import edges relevant to the task, then open ONLY the minimal set of files needed.",
      "- When adding or moving modules, reason about downstream dependents (`inDegree` hubs) before editing.",
    ].join("\n"),
  },
  {
    slug: "ponytail",
    name: "Ponytail (YAGNI · 과잉 설계 방지)",
    slashCommand: "/ponytail",
    category: "code-quality",
    description:
      "시니어 개발자 관점의 의사결정 사다리(표준 라이브러리 → 플랫폼 기본 기능 → 기존 코드 재사용 → 최소 신규 코드)를 적용해 불필요한 추상화·보일러플레이트·패키지 추가를 차단합니다.",
    inspiration: "DietrichGebert/ponytail",
    sourceUrl: "https://github.com/DietrichGebert/ponytail",
    modes: ["lite", "full", "ultra"],
    activeMode: "full",
    enabledGlobal: true,
    instructions: [
      "## Ponytail — Lean Senior Engineering Discipline (YAGNI)",
      "- Walk the Decision Ladder BEFORE writing new code: (1) language/runtime built-in -> (2) platform/framework native -> (3) existing project helper -> (4) smallest possible new code.",
      "- Reject speculative abstractions, unused config knobs, premature wrapper layers, and unnecessary third-party dependencies.",
      "- Mode guidance:",
      "  - `lite`: keep diffs tight and avoid unnecessary files/dependencies.",
      "  - `full`: actively simplify bloated patterns, prefer direct code over indirection, and question over-engineered designs.",
      "  - `ultra`: challenge ambiguous scope upfront and propose the leanest working cut before coding.",
      "- HARD SAFETY BOUNDARIES (never skip): input validation at boundaries, authentication/authorization checks, error/data-loss handling, and accessibility.",
    ].join("\n"),
  },
  {
    slug: "caveman",
    name: "Caveman (초압축 출력 토큰 절약)",
    slashCommand: "/caveman",
    category: "token-saving",
    description:
      "인사말·장황한 서술·중간 중계 문구를 제거하고 핵심 사실과 코드만 간결히 출력해 출력 토큰 소비를 40~70% 줄입니다. 코드·경로·에러·숫자는 원문 그대로 유지합니다.",
    inspiration: "JuliusBrussee/caveman",
    sourceUrl: "https://github.com/JuliusBrussee/caveman",
    modes: ["standard", "ultra"],
    activeMode: "standard",
    enabledGlobal: false,
    instructions: [
      "## Caveman — High-Density Terse Output Protocol",
      "- Strip conversational filler, greetings, play-by-play narration ('Let me check...', 'Sure, I can help!'), and redundant wrap-up summaries.",
      "- Lead directly with the answer, root cause, or diff summary using short bullets and causal arrows (`A -> B`).",
      "- Mode guidance:",
      "  - `standard`: concise technical prose, zero fluff, clear bullet points.",
      "  - `ultra`: telegram-style fragments (`file:line -> fix`), minimum prose tokens.",
      "- NEVER abbreviate, alter, or omit code blocks, file paths, CLI commands, error strings, or numeric measurements.",
    ].join("\n"),
  },
  {
    slug: "superpowers",
    name: "Superpowers (스펙 → TDD → 검증)",
    slashCommand: "/superpowers",
    category: "workflow",
    description:
      "바로 코드를 덮어쓰기 전에 범위 확인 → 최소 설계 → 실패 테스트 작성(Red) → 최소 구현(Green) → 전체 검증 순서를 강제해 회귀 버그와 재작업 토큰 낭비를 줄입니다.",
    inspiration: "obra/superpowers",
    sourceUrl: "https://github.com/obra/superpowers",
    modes: ["standard", "strict-tdd"],
    activeMode: "standard",
    enabledGlobal: false,
    instructions: [
      "## Superpowers — Structured Spec, TDD & Verification Workflow",
      "1. Clarify scope and list exact files/interfaces to change before editing.",
      "2. For non-trivial logic or bug fixes, write or update a targeted test first (or define concrete verification criteria).",
      "3. Implement the smallest clean change that satisfies the spec.",
      "4. Run build, typecheck, and test suite — never claim completion without verified green output.",
      "5. In `strict-tdd` mode, explicitly verify the failing test before writing the production fix.",
    ].join("\n"),
  },
  {
    slug: "planning-with-files",
    name: "Planning with Files (마크다운 영구 계획)",
    slashCommand: "/plan-files",
    category: "workflow",
    description:
      "긴 작업이나 하네스 전환(/handoff, /clear)에서도 목표와 진행률이 유실되지 않도록 프로젝트 내 마크다운 계획·발견·체크리스트 파일로 상태를 외부화합니다.",
    inspiration: "OthmanAdi/planning-with-files",
    sourceUrl: "https://github.com/OthmanAdi/planning-with-files",
    modes: ["braid-dir", "root-md"],
    activeMode: "braid-dir",
    enabledGlobal: false,
    instructions: [
      "## Planning with Files — Persistent Markdown Working Memory",
      "- For multi-step tasks (3+ steps or cross-harness relays), maintain durable Markdown state on disk instead of relying only on chat history:",
      "  - `task_plan.md` (goals, ordered steps, acceptance criteria)",
      "  - `findings.md` (key architecture facts, file paths, decisions)",
      "  - `progress.md` (completed items, test results, remaining blockers)",
      "- In `braid-dir` mode place files under `.braid/plans/`; in `root-md` mode place them in project root when requested.",
      "- Update progress immediately after each milestone so any harness (Claude, Hermes, AGY, Codex) can resume with minimal context tokens.",
    ].join("\n"),
  },
  {
    slug: "unslop",
    name: "Unslop (안티 AI 슬롭 UI 크래프트)",
    slashCommand: "/unslop",
    category: "design",
    description:
      "보라색 그라디언트·과도한 글로우·장식 이모지·느낌표 남발 등 AI 슬롭 패턴을 차단하고 중립 램프, 절제된 단일 강조색, tabular-nums 숫자 정렬, CJK 가독성을 유지합니다.",
    inspiration: "heydamir/unslop (CC BY 4.0)",
    sourceUrl: "https://github.com/heydamir/unslop",
    modes: ["strict", "balanced"],
    activeMode: "strict",
    enabledGlobal: false,
    instructions: [
      "## Unslop — Calm, Restraint-First UI/UX Craft",
      "- Use neutral surface ramps (Graphite / Warm / Ink) with a single restrained semantic accent; zero decorative hue gradients, neon glows, or emoji icons in UI chrome.",
      "- Use consistent 16px stroke icons (`strokeWidth={1.5}`), crisp hairline borders, `tabular-nums`, and 3-digit comma separators on numbers.",
      "- For Korean/CJK interfaces, apply `word-break: keep-all`, generous line-height (~1.55), and calm factual copy without hype or exclamation marks.",
    ].join("\n"),
  },
  {
    slug: "security-review",
    name: "Security Review (보안 · 경계값 감사)",
    slashCommand: "/security-review",
    category: "security",
    description:
      "변경된 Diff에서 명령어 인젝션, 경로 순회, 인증 우회, 비밀 키 노출, 경합 조건, 누락된 경계 테스트를 체계적으로 점검합니다.",
    inspiration: "anthropics/skills & awesome-claude-skills",
    sourceUrl: "https://github.com/anthropics/skills",
    modes: ["diff", "full-audit"],
    activeMode: "diff",
    enabledGlobal: false,
    instructions: [
      "## Security & Reliability Diff Audit",
      "- Inspect every boundary where untrusted input enters shell commands, SQL queries, filesystem paths, URLs, or HTML rendering.",
      "- Verify zero secrets/tokens are logged, committed, or exposed to clients.",
      "- Flag race conditions, unhandled rejections, resource leaks, and missing authorization checks with exact `file:line` references and concrete minimal fixes.",
    ].join("\n"),
  },
  {
    slug: "knowledge-journal",
    name: "Knowledge Journal (4단계 자동 지식 축적)",
    slashCommand: "/knowledge",
    category: "knowledge-graph",
    description:
      "매 실행 결과마다 (1) 무엇을 시도했는지, (2) 무엇이 문제였는지, (3) 어떻게 해결했는지, (4) 왜 작동했고 다른 경우에는 어떻게 될지를 에이전트·모델·시점 메타데이터와 함께 프로젝트 지식 베이스(.braid/KNOWLEDGE_BASE.md)에 자동 축적·공유합니다.",
    inspiration: "Braid Compounding Engineering",
    sourceUrl: "https://github.com/braid/knowledge-journal",
    modes: ["auto-capture", "strict-4step"],
    activeMode: "auto-capture",
    enabledGlobal: true,
    instructions: [
      "## Compounding Knowledge Journal Protocol (All 4 Harnesses)",
      "- Before re-investigating a recurring bug or design area, consult `.braid/KNOWLEDGE_BASE.md` or `braid_search_knowledge` MCP tool.",
      "- Whenever finishing any non-trivial task, experiment, or bugfix, record all 4 questions concisely so peer agents (Claude, AGY, Hermes, Codex) inherit verified insight:",
      "  1. What was attempted (`attempted`)",
      "  2. What the problem/root cause was (`problem`)",
      "  3. How it was resolved (`resolution`)",
      "  4. Why the fix worked and how it behaves / what caveats apply in other cases (`why_and_transfer`)",
    ].join("\n"),
  },
];

function formatSkillMarkdown(skill: SharedSkill): string {
  const modeNote =
    skill.modes.length > 1
      ? `\n\nActive mode: \`${skill.activeMode}\` (available: ${skill.modes.join(", ")})`
      : "";
  return [
    "---",
    `name: ${skill.slug}`,
    `description: ${skill.description.replace(/\n/g, " ")}`,
    `source: braid-shared-skill`,
    skill.inspiration ? `inspiration: ${skill.inspiration}` : null,
    "---",
    "",
    `# ${skill.name}`,
    "",
    skill.description + modeNote,
    "",
    skill.instructions.trim(),
    "",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!m) return { body: raw.trim() };
  const fm = m[1];
  const body = m[2].trim();
  const name = fm.match(/^name:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim();
  const description = fm.match(/^description:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim();
  return { name, description, body };
}

export class SkillHubService {
  constructor(
    private readonly db: OrchestratorDB,
    private readonly graphify: GraphifyService
  ) {
    this.seedBuiltInSkills();
  }

  seedBuiltInSkills(): void {
    for (const def of BUILT_IN_SKILLS) {
      const existing = this.db.getSharedSkill(def.slug);
      if (!existing) {
        this.db.upsertSharedSkill({
          id: `skill_${def.slug}`,
          slug: def.slug,
          name: def.name,
          slashCommand: def.slashCommand,
          category: def.category,
          description: def.description,
          inspiration: def.inspiration,
          sourceUrl: def.sourceUrl,
          modes: def.modes,
          activeMode: def.activeMode,
          instructions: def.instructions,
          enabledGlobal: def.enabledGlobal,
          builtIn: true,
          harnesses: ["claude", "hermes", "agy", "codex"],
        });
      }
    }
  }

  listSkills(projectId?: string): SharedSkill[] {
    return this.db.listSharedSkills(projectId);
  }

  /**
   * Build the compact runtime system prompt block for all active shared skills
   * on the given project + harness (injected into Claude, Hermes, AGY, and Codex!).
   */
  buildActiveSkillsPrompt(
    projectId: string,
    projectPath: string,
    harness: HarnessId
  ): { prompt: string | null; activeSlugs: string[] } {
    const skills = this.db.listSharedSkills(projectId);
    const active = skills.filter(
      (s) => Boolean(s.enabledForProject) && s.harnesses.includes(harness)
    );
    if (active.length === 0) return { prompt: null, activeSlugs: [] };

    const chunks: string[] = [
      `[Braid Shared Skills Active: ${active.map((s) => `${s.slug}(${s.projectMode || s.activeMode})`).join(", ")}]`,
    ];

    for (const s of active) {
      const mode = s.projectMode || s.activeMode;
      chunks.push(`### Skill: ${s.name} [mode=${mode}]\n${s.instructions.trim()}`);
      if (s.slug === "graphify" && mode === "auto-inject") {
        const report = this.graphify.readCompactReport(projectPath, 2600);
        if (report) {
          chunks.push(`### Graphify Cached Project Map\n${report}`);
        }
      }
    }

    return {
      prompt: chunks.join("\n\n"),
      activeSlugs: active.map((s) => s.slug),
    };
  }

  /**
   * Sync one or all enabled skills as standard SKILL.md files across:
   * - Project shared directories: `<project>/.claude/skills/<slug>/SKILL.md` & `<project>/.agents/skills/<slug>/SKILL.md`
   * - User global 4-harness directories (namespaced under `braid` so existing user skills are never overwritten):
   *   `~/.claude/skills/braid-<slug>/SKILL.md`, `~/.hermes/skills/braid/<slug>/SKILL.md`,
   *   `~/.gemini/antigravity/skills/braid-<slug>/SKILL.md`, `~/.codex/skills/braid-<slug>/SKILL.md`
   */
  syncSkillsToHarnesses(opts: {
    project?: Project | null;
    skillIds?: string[];
    scope: "project" | "global" | "both";
    harnesses?: HarnessId[];
  }): {
    syncedCount: number;
    writtenFiles: string[];
    errors: string[];
  } {
    const all = this.db.listSharedSkills(opts.project?.id);
    const targetSkills =
      opts.skillIds && opts.skillIds.length > 0
        ? all.filter((s) => opts.skillIds!.includes(s.id) || opts.skillIds!.includes(s.slug))
        : all.filter((s) =>
            opts.project ? Boolean(s.enabledForProject) : s.enabledGlobal
          );

    const allowedHarnesses = new Set<HarnessId>(
      opts.harnesses && opts.harnesses.length > 0
        ? opts.harnesses
        : ["claude", "hermes", "agy", "codex"]
    );

    const home = os.homedir();
    const writtenFiles: string[] = [];
    const errors: string[] = [];
    const now = Date.now();

    for (const skill of targetSkills) {
      const safeSlug = skill.slug
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/-{2,}/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 64);
      if (!safeSlug) {
        errors.push(`invalid skill slug (${skill.slug})`);
        continue;
      }
      const md = formatSkillMarkdown(skill);
      const targetsWritten: string[] = [];

      const writeOne = (baseDir: string, filePath: string, label: string) => {
        try {
          const resolvedBase = path.resolve(baseDir);
          const resolvedFile = path.resolve(filePath);
          if (!resolvedFile.startsWith(resolvedBase + path.sep)) {
            errors.push(`${label} (${safeSlug}): path escape blocked`);
            return;
          }
          fs.mkdirSync(path.dirname(resolvedFile), { recursive: true });
          fs.writeFileSync(resolvedFile, md, "utf8");
          writtenFiles.push(resolvedFile);
          targetsWritten.push(label);
        } catch (err) {
          errors.push(`${label} (${safeSlug}): ${err instanceof Error ? err.message : String(err)}`);
        }
      };

      if ((opts.scope === "project" || opts.scope === "both") && opts.project) {
        if (allowedHarnesses.has("claude") && skill.harnesses.includes("claude")) {
          const base = path.join(opts.project.path, ".claude", "skills");
          writeOne(base, path.join(base, safeSlug, "SKILL.md"), "project:claude");
        }
        if (
          (allowedHarnesses.has("agy") || allowedHarnesses.has("codex") || allowedHarnesses.has("hermes")) &&
          skill.harnesses.some((h) => h === "agy" || h === "codex" || h === "hermes")
        ) {
          const base = path.join(opts.project.path, ".agents", "skills");
          writeOne(base, path.join(base, safeSlug, "SKILL.md"), "project:agents");
        }
      }

      if (opts.scope === "global" || opts.scope === "both") {
        if (allowedHarnesses.has("claude") && skill.harnesses.includes("claude")) {
          const base = path.join(home, ".claude", "skills");
          writeOne(base, path.join(base, `braid-${safeSlug}`, "SKILL.md"), "global:claude");
        }
        if (allowedHarnesses.has("hermes") && skill.harnesses.includes("hermes")) {
          const base = path.join(home, ".hermes", "skills", "braid");
          writeOne(base, path.join(base, safeSlug, "SKILL.md"), "global:hermes");
        }
        if (allowedHarnesses.has("agy") && skill.harnesses.includes("agy")) {
          const base = path.join(home, ".gemini", "antigravity", "skills");
          writeOne(base, path.join(base, `braid-${safeSlug}`, "SKILL.md"), "global:agy");
        }
        if (allowedHarnesses.has("codex") && skill.harnesses.includes("codex")) {
          const base = path.join(home, ".codex", "skills");
          writeOne(base, path.join(base, `braid-${safeSlug}`, "SKILL.md"), "global:codex");
        }
      }

      if (targetsWritten.length > 0) {
        const mergedTargets = Array.from(new Set([...skill.syncedTargets, ...targetsWritten]));
        this.db.updateSharedSkill(skill.id, {
          syncedTargets: mergedTargets,
          lastSyncedAt: now,
        });
      }
    }

    return {
      syncedCount: targetSkills.length,
      writtenFiles,
      errors,
    };
  }

  /**
   * Scan locally installed SKILL.md files across Claude, Hermes, AGY, and Codex
   * so the user can import existing personal skills into Braid's shared pool.
   */
  discoverLocalSkills(): LocalDiscoveredSkill[] {
    const home = os.homedir();
    const existingSlugs = new Set(this.db.listSharedSkills().map((s) => s.slug));
    const discovered: LocalDiscoveredSkill[] = [];
    const seenPaths = new Set<string>();

    const roots: Array<{ dir: string; harness: HarnessId; maxDepth: number }> = [
      { dir: path.join(home, ".claude", "skills"), harness: "claude", maxDepth: 2 },
      { dir: path.join(home, ".hermes", "skills"), harness: "hermes", maxDepth: 3 },
      { dir: path.join(home, ".gemini", "antigravity", "skills"), harness: "agy", maxDepth: 2 },
      { dir: path.join(home, ".codex", "skills"), harness: "codex", maxDepth: 2 },
    ];

    const scan = (dir: string, harness: HarnessId, depth: number, maxDepth: number) => {
      if (depth > maxDepth || !fs.existsSync(dir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.name.startsWith(".") || ent.name.startsWith("braid")) continue;
        const full = path.join(dir, ent.name);
        if (ent.isFile() && ent.name === "SKILL.md" && !seenPaths.has(full)) {
          seenPaths.add(full);
          try {
            const raw = fs.readFileSync(full, "utf8").slice(0, 24_000);
            const parsed = parseFrontmatter(raw);
            const folderName = path.basename(path.dirname(full));
            const slug = (parsed.name || folderName)
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-")
              .replace(/^-|-$/g, "");
            if (!slug) continue;
            discovered.push({
              slug,
              name: parsed.name || folderName,
              description: parsed.description || parsed.body.split("\n")[0]?.slice(0, 140) || "",
              harness,
              filePath: full,
              alreadyImported: existingSlugs.has(slug),
            });
          } catch {
            // ignore
          }
        } else if (ent.isDirectory() && depth < maxDepth) {
          scan(full, harness, depth + 1, maxDepth);
        }
      }
    };

    for (const r of roots) {
      scan(r.dir, r.harness, 0, r.maxDepth);
    }

    return discovered.slice(0, 80);
  }

  importLocalSkillFile(filePath: string): SharedSkill {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error("스킬 파일이 존재하지 않습니다.");
    }
    const realTarget = fs.realpathSync(resolved);
    const home = os.homedir();
    const rawRoots = [
      path.join(home, ".claude", "skills"),
      path.join(home, ".hermes", "skills"),
      path.join(home, ".gemini", "antigravity", "skills"),
      path.join(home, ".codex", "skills"),
    ];
    const allowedRealRoots = rawRoots
      .filter((r) => fs.existsSync(r))
      .map((r) => fs.realpathSync(r));
    if (
      !allowedRealRoots.some((r) => realTarget.startsWith(r + path.sep)) ||
      path.basename(realTarget) !== "SKILL.md"
    ) {
      throw new Error("허용된 로컬 스킬 디렉터리의 SKILL.md 파일만 가져올 수 있습니다.");
    }
    const raw = fs.readFileSync(realTarget, "utf8");
    const parsed = parseFrontmatter(raw);
    const folder = path.basename(path.dirname(realTarget));
    const slug = (parsed.name || folder)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^-|-$/g, "");
    if (!slug) {
      throw new Error("유효한 스킬 slug를 추출할 수 없습니다.");
    }

    return this.db.upsertSharedSkill({
      slug,
      name: parsed.name || folder,
      slashCommand: `/${slug}`,
      category: "custom",
      description: parsed.description || `로컬에서 가져온 스킬 (${folder})`,
      inspiration: `Imported from ${path.relative(home, realTarget)}`,
      modes: ["default"],
      activeMode: "default",
      instructions: parsed.body.slice(0, 16_000),
      enabledGlobal: false,
      builtIn: false,
      harnesses: ["claude", "hermes", "agy", "codex"],
    });
  }
}
