import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  AppSettings,
  BudgetPolicy,
  EffortLevel,
  HarnessId,
  KnowledgeEntry,
  KnowledgeExtractionMode,
  KnowledgeOutcome,
  KnowledgeStats,
  McpServerEntry,
  PermissionMode,
  PipelinePreset,
  PipelineStage,
  Project,
  ProjectRole,
  QuotaLimitsConfig,
  RoutingRule,
  RunRecord,
  ScheduleItem,
  ScheduleRunLog,
  ScheduleTargetType,
  SharedContextData,
  SharedMemoryEntry,
  SharedSkill,
  SkillCategory,
  TaskItem,
  TaskPurpose,
  TaskStatus,
  ThreadMessage,
  TodoItem,
  TodoPriority,
  UnifiedThread,
} from "./types.js";
import { getBridgeLaunch, getDataDir } from "./runtime.js";


export function newId(prefix = ""): string {
  const raw = crypto.randomBytes(8).toString("hex");
  return prefix ? `${prefix}_${raw}` : raw;
}

export function emptySharedContext(): SharedContextData {
  return {
    goal: "",
    decisions: [],
    touchedFiles: [],
    openQuestions: [],
    compressedSummary: "",
  };
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class OrchestratorDB {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dataDir = getDataDir()) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, "braid.db");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
    this.seedDefaults();
    this.clearOldDefaultCaps();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        default_harness TEXT NOT NULL DEFAULT 'hermes',
        daily_budget_usd REAL NOT NULL DEFAULT 10.0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
        subagent_role TEXT,
        merged_into_parent_at INTEGER,
        title TEXT NOT NULL,
        active_harness TEXT NOT NULL DEFAULT 'hermes',
        active_model TEXT NOT NULL DEFAULT '',
        effort TEXT NOT NULL DEFAULT 'medium',
        permission_mode TEXT NOT NULL DEFAULT 'acceptEdits',
        use_worktree INTEGER NOT NULL DEFAULT 0,
        worktree_path TEXT,
        claude_session_id TEXT,
        hermes_session_id TEXT,
        agy_conversation_id TEXT,
        codex_thread_id TEXT,
        shared_context_json TEXT NOT NULL DEFAULT '{}',
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        estimated_savings_usd REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        harness TEXT,
        model TEXT,
        content TEXT NOT NULL DEFAULT '',
        thinking TEXT,
        tool_calls_json TEXT NOT NULL DEFAULT '[]',
        handoff_meta_json TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'done',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at);

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT,
        task_id TEXT,
        schedule_id TEXT,
        project_id TEXT,
        harness TEXT NOT NULL,
        model TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'code',
        effort TEXT NOT NULL DEFAULT 'medium',
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        thinking_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        baseline_cost_usd REAL NOT NULL DEFAULT 0,
        saved_usd REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        native_session_id TEXT,
        error TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);

      CREATE TABLE IF NOT EXISTS pipelines (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        stages_json TEXT NOT NULL,
        built_in INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS project_roles (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        slug TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'code',
        harness TEXT NOT NULL DEFAULT 'hermes',
        model TEXT NOT NULL DEFAULT '',
        effort TEXT NOT NULL DEFAULT 'medium',
        fallback_harness TEXT NOT NULL DEFAULT 'agy',
        fallback_model TEXT NOT NULL DEFAULT 'pro',
        max_budget_usd REAL NOT NULL DEFAULT 2.0,
        system_prompt TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_roles_proj ON project_roles(project_id, sort_order ASC);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        thread_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'backlog',
        priority TEXT NOT NULL DEFAULT 'medium',
        mode TEXT NOT NULL DEFAULT 'single',
        harness TEXT NOT NULL DEFAULT 'hermes',
        model TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'code',
        pipeline_id TEXT,
        use_worktree INTEGER NOT NULL DEFAULT 0,
        worktree_branch TEXT,
        last_run_id TEXT,
        last_output TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        schedule_type TEXT NOT NULL DEFAULT 'cron',
        cron_expr TEXT,
        interval_minutes INTEGER,
        active_window_start TEXT,
        active_window_end TEXT,
        run_at INTEGER,
        target_type TEXT NOT NULL DEFAULT 'harness',
        target_id TEXT,
        mode TEXT NOT NULL DEFAULT 'single',
        harness TEXT NOT NULL DEFAULT 'hermes',
        model TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'monitor',
        pipeline_id TEXT,
        prompt TEXT NOT NULL,
        minimal_token_mode INTEGER NOT NULL DEFAULT 0,
        is_window_renewal INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at INTEGER,
        next_run_at INTEGER,
        last_status TEXT,
        last_run_id TEXT,
        last_response TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedule_logs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
        schedule_name TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_summary TEXT NOT NULL,
        harness TEXT,
        model TEXT,
        status TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        response_preview TEXT NOT NULL DEFAULT '',
        error TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        executed_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_logs_time ON schedule_logs(executed_at DESC);

      CREATE TABLE IF NOT EXISTS routing_rules (
        purpose TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        description TEXT NOT NULL,
        primary_harness TEXT NOT NULL,
        primary_model TEXT NOT NULL,
        effort TEXT NOT NULL DEFAULT 'medium',
        fallback_harness TEXT NOT NULL,
        fallback_model TEXT NOT NULL,
        max_budget_usd REAL NOT NULL DEFAULT 2.0,
        auto_compress_handoff INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS budget_policies (
        scope TEXT PRIMARY KEY,
        daily_token_limit INTEGER NOT NULL,
        daily_usd_limit REAL NOT NULL,
        warn_threshold_pct INTEGER NOT NULL DEFAULT 80,
        auto_downgrade INTEGER NOT NULL DEFAULT 1,
        downgrade_to_harness TEXT NOT NULL DEFAULT 'hermes',
        downgrade_to_model TEXT NOT NULL DEFAULT 'qwen4-35b',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        transport TEXT NOT NULL DEFAULT 'stdio',
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        env_keys_json TEXT NOT NULL DEFAULT '[]',
        enabled_claude INTEGER NOT NULL DEFAULT 1,
        enabled_hermes INTEGER NOT NULL DEFAULT 1,
        enabled_agy INTEGER NOT NULL DEFAULT 1,
        enabled_codex INTEGER NOT NULL DEFAULT 1,
        description TEXT NOT NULL DEFAULT '',
        synced_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shared_memory (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        thread_id TEXT,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        source_harness TEXT NOT NULL DEFAULT 'user',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shared_memory_key ON shared_memory(project_id, key);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shared_skills (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        slash_command TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'custom',
        description TEXT NOT NULL DEFAULT '',
        inspiration TEXT,
        source_url TEXT,
        modes_json TEXT NOT NULL DEFAULT '[]',
        active_mode TEXT NOT NULL DEFAULT 'default',
        instructions TEXT NOT NULL DEFAULT '',
        enabled_global INTEGER NOT NULL DEFAULT 0,
        built_in INTEGER NOT NULL DEFAULT 0,
        harnesses_json TEXT NOT NULL DEFAULT '["claude","hermes","agy","codex"]',
        synced_targets_json TEXT NOT NULL DEFAULT '[]',
        last_synced_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_skill_states (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        skill_id TEXT NOT NULL REFERENCES shared_skills(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 1,
        mode TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, skill_id)
      );

      CREATE TABLE IF NOT EXISTS knowledge_entries (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        project_name TEXT NOT NULL DEFAULT '',
        thread_id TEXT,
        thread_title TEXT,
        run_id TEXT,
        task_id TEXT,
        message_id TEXT,
        harness TEXT NOT NULL,
        agent_role TEXT NOT NULL DEFAULT '메인 스레드',
        model TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'code',
        outcome TEXT NOT NULL DEFAULT 'resolved',
        title TEXT NOT NULL,
        attempted TEXT NOT NULL DEFAULT '',
        problem TEXT NOT NULL DEFAULT '',
        resolution TEXT NOT NULL DEFAULT '',
        why_and_transfer TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        files_touched_json TEXT NOT NULL DEFAULT '[]',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        shared_global INTEGER NOT NULL DEFAULT 0,
        auto_captured INTEGER NOT NULL DEFAULT 1,
        extraction_mode TEXT NOT NULL DEFAULT 'deterministic',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_project_time ON knowledge_entries(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_knowledge_harness_model ON knowledge_entries(harness, model, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_knowledge_run ON knowledge_entries(run_id);

      CREATE TABLE IF NOT EXISTS dismissed_sessions (
        source TEXT NOT NULL,
        session_id TEXT NOT NULL,
        dismissed_at INTEGER NOT NULL,
        PRIMARY KEY (source, session_id)
      );

      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        due_date TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        completed INTEGER NOT NULL DEFAULT 0,
        completed_at INTEGER,
        linked_task_id TEXT,
        linked_harness TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_todos_due ON todos(due_date, completed);
      CREATE INDEX IF NOT EXISTS idx_todos_project ON todos(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_todos_completed_at ON todos(completed_at DESC);
    `);

    // Backwards-compatible column migrations for existing DB files
    const existingCols = new Set(
      (this.db.prepare("PRAGMA table_info(schedules)").all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    const additions: Array<[string, string]> = [
      ["interval_minutes", "INTEGER"],
      ["active_window_start", "TEXT"],
      ["active_window_end", "TEXT"],
      ["target_type", "TEXT NOT NULL DEFAULT 'harness'"],
      ["target_id", "TEXT"],
      ["minimal_token_mode", "INTEGER NOT NULL DEFAULT 0"],
      ["is_window_renewal", "INTEGER NOT NULL DEFAULT 0"],
      ["last_response", "TEXT"],
    ];
    for (const [col, def] of additions) {
      if (!existingCols.has(col)) {
        this.db.exec(`ALTER TABLE schedules ADD COLUMN ${col} ${def};`);
      }
    }

    const threadCols = new Set(
      (this.db.prepare("PRAGMA table_info(threads)").all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    const messageCols = new Set(
      (this.db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    if (!messageCols.has("notice_json")) {
      this.db.exec("ALTER TABLE messages ADD COLUMN notice_json TEXT;");
    }

    if (!threadCols.has("codex_thread_id")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN codex_thread_id TEXT;");
    }
    if (!threadCols.has("parent_thread_id")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN parent_thread_id TEXT;");
    }
    if (!threadCols.has("subagent_role")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN subagent_role TEXT;");
    }
    if (!threadCols.has("merged_into_parent_at")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN merged_into_parent_at INTEGER;");
    }

    const mcpCols = new Set(
      (this.db.prepare("PRAGMA table_info(mcp_servers)").all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    if (!mcpCols.has("enabled_codex")) {
      this.db.exec("ALTER TABLE mcp_servers ADD COLUMN enabled_codex INTEGER NOT NULL DEFAULT 1;");
    }

    const pipeCols = new Set(
      (this.db.prepare("PRAGMA table_info(pipelines)").all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    if (!pipeCols.has("project_id")) {
      this.db.exec("ALTER TABLE pipelines ADD COLUMN project_id TEXT;");
    }
    if (!pipeCols.has("updated_at")) {
      this.db.exec("ALTER TABLE pipelines ADD COLUMN updated_at INTEGER;");
    }
  }

  /**
   * Older versions seeded cost caps per purpose and role ($0.10-$5) and daily
   * spend limits with auto-downgrade. Caps are now opt-in: clear the values that
   * are still exactly the old defaults, and keep anything the user changed.
   * Runs once per database (PRAGMA user_version).
   */
  private clearOldDefaultCaps(): void {
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version
    );
    if (version >= 1) return;
    const ruleCaps: Array<[string, number]> = [
      ["explore", 0.25], ["summarize", 0.2], ["plan", 1.5], ["code", 2.5],
      ["deep-debug", 5.0], ["review", 0.5], ["monitor", 0.1],
    ];
    const clearRule = this.db.prepare(
      "UPDATE routing_rules SET max_budget_usd = 0 WHERE purpose = ? AND abs(max_budget_usd - ?) < 1e-9"
    );
    for (const [purpose, cap] of ruleCaps) clearRule.run(purpose, cap);
    const roleCaps: Array<[string, number]> = [
      ["scout", 0.25], ["architect", 1.5], ["engineer", 2.5], ["qa-reviewer", 0.8],
    ];
    const clearRole = this.db.prepare(
      "UPDATE project_roles SET max_budget_usd = 0 WHERE slug = ? AND abs(max_budget_usd - ?) < 1e-9"
    );
    for (const [slug, cap] of roleCaps) clearRole.run(slug, cap);
    const policies: Array<[string, number, number, number]> = [
      ["global", 2_000_000, 15, 1], ["claude", 500_000, 8, 1], ["agy", 1_000_000, 5, 1],
      ["hermes", 5_000_000, 2, 0], ["codex", 800_000, 8, 1],
    ];
    const clearPolicy = this.db.prepare(
      `UPDATE budget_policies SET daily_token_limit = 0, daily_usd_limit = 0, auto_downgrade = 0
       WHERE scope = ? AND daily_token_limit = ? AND abs(daily_usd_limit - ?) < 1e-9 AND auto_downgrade = ?`
    );
    for (const [scope, tok, usd, auto] of policies) clearPolicy.run(scope, tok, usd, auto);
    this.db.exec("PRAGMA user_version = 1");
  }

  private seedDefaults(): void {
    const now = Date.now();

    // 1. Seed current workspace project if none exist
    const projectCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM projects").get() as { c: number }
    ).c;
    // Skip the filesystem root and the home folder: the desktop app starts with
    // cwd "/" when opened from Finder, and agents must not run there by default.
    const cwd = process.cwd();
    const unsafeRoot = cwd === path.parse(cwd).root || cwd === os.homedir();
    if (projectCount === 0 && !unsafeRoot) {
      this.createProject({
        name: path.basename(cwd) || "default-workspace",
        path: cwd,
        description: "Primary local workspace managed by Braid",
        defaultHarness: "hermes",
        dailyBudgetUsd: 10,
      });
    }

    // Ensure every existing project has starter roles if none exist yet
    const existingProjects = this.db
      .prepare("SELECT id FROM projects")
      .all() as Array<{ id: string }>;
    for (const p of existingProjects) {
      const rc = (
        this.db
          .prepare("SELECT COUNT(*) as c FROM project_roles WHERE project_id = ?")
          .get(p.id) as { c: number }
      ).c;
      if (rc === 0) {
        this.seedDefaultProjectRoles(p.id, false);
      }
    }

    // 2. Seed Purpose -> Harness/Model routing rules (optimized for token saving!)
    const ruleCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM routing_rules").get() as { c: number }
    ).c;
    if (ruleCount === 0) {
      const defaults: Omit<RoutingRule, "updatedAt">[] = [
        {
          purpose: "explore",
          label: "코드 탐색 / 검색 / 로그 분석",
          description: "대용량 파일 탐색과 로그 스캔을 로컬 무료 모델(Hermes)로 오프로딩",
          primaryHarness: "hermes",
          primaryModel: "qwen4-35b",
          effort: "low",
          fallbackHarness: "agy",
          fallbackModel: "flash",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "summarize",
          label: "요약 / 문서화 / 핸드오프 압축",
          description: "긴 대화 기록·Diff·문서 요약을 $0 로컬 모델로 처리해 유료 컨텍스트 절감",
          primaryHarness: "hermes",
          primaryModel: "qwen4-35b",
          effort: "low",
          fallbackHarness: "agy",
          fallbackModel: "flash",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "plan",
          label: "아키텍처 설계 / 리서치 / 계획",
          description: "Google Antigravity 별도 쿼터 풀을 사용해 Claude 쿼터를 아끼며 설계",
          primaryHarness: "agy",
          primaryModel: "pro",
          effort: "high",
          fallbackHarness: "claude",
          fallbackModel: "sonnet",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "code",
          label: "핵심 구현 / 멀티파일 수정",
          description: "압축된 핸드오프 브리프를 받아 Claude Sonnet이 최소 토큰으로 정밀 구현",
          primaryHarness: "claude",
          primaryModel: "sonnet",
          effort: "medium",
          fallbackHarness: "agy",
          fallbackModel: "pro",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "deep-debug",
          label: "고난도 디버깅 / 리팩터링",
          description: "난이도 높은 버그·설계 문제에만 선택적으로 Opus/High Effort 투입",
          primaryHarness: "claude",
          primaryModel: "opus",
          effort: "high",
          fallbackHarness: "agy",
          fallbackModel: "pro",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "review",
          label: "코드 리뷰 / 테스트 검증",
          description: "AGY Flash 또는 Hermes로 1차 검증 후 이슈 시에만 Claude 에스컬레이션",
          primaryHarness: "agy",
          primaryModel: "flash",
          effort: "medium",
          fallbackHarness: "hermes",
          fallbackModel: "qwen4-35b",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
        {
          purpose: "monitor",
          label: "예약 모니터링 / 정기 점검",
          description: "주기적 Cron 점검은 100% Hermes 로컬 모델로 실행해 고정비 $0 유지",
          primaryHarness: "hermes",
          primaryModel: "qwen4-35b",
          effort: "low",
          fallbackHarness: "agy",
          fallbackModel: "flash",
          maxBudgetUsd: 0,
          autoCompressHandoff: true,
        },
      ];
      for (const r of defaults) {
        this.upsertRoutingRule({ ...r, updatedAt: now });
      }
    }

    // 3. Seed Budget Policies
    const budgetCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM budget_policies").get() as { c: number }
    ).c;
    if (budgetCount === 0) {
      const policies: BudgetPolicy[] = [
        {
          scope: "global",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 80,
          autoDowngrade: false,
          downgradeToHarness: "hermes",
          downgradeToModel: "qwen4-35b",
          updatedAt: now,
        },
        {
          scope: "claude",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 75,
          autoDowngrade: false,
          downgradeToHarness: "agy",
          downgradeToModel: "pro",
          updatedAt: now,
        },
        {
          scope: "agy",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 80,
          autoDowngrade: false,
          downgradeToHarness: "hermes",
          downgradeToModel: "qwen4-35b",
          updatedAt: now,
        },
        {
          scope: "hermes",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 90,
          autoDowngrade: false,
          downgradeToHarness: "hermes",
          downgradeToModel: "qwen4-35b",
          updatedAt: now,
        },
        {
          scope: "codex",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 80,
          autoDowngrade: false,
          downgradeToHarness: "hermes",
          downgradeToModel: "qwen4-35b",
          updatedAt: now,
        },
      ];
      for (const p of policies) {
        this.upsertBudgetPolicy(p);
      }
    } else {
      // Ensure codex budget policy exists on upgraded DBs
      const hasCodex = this.db
        .prepare("SELECT 1 FROM budget_policies WHERE scope = 'codex'")
        .get();
      if (!hasCodex) {
        this.upsertBudgetPolicy({
          scope: "codex",
          dailyTokenLimit: 0,
          dailyUsdLimit: 0,
          warnThresholdPct: 80,
          autoDowngrade: false,
          downgradeToHarness: "hermes",
          downgradeToModel: "qwen4-35b",
          updatedAt: now,
        });
      }
    }

    // 4. Seed Token-Saving Multi-Agent Relay Pipelines
    const pipelineCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM pipelines").get() as { c: number }
    ).c;
    if (pipelineCount === 0) {
      const presets: Array<{
        id: string;
        name: string;
        description: string;
        stages: PipelineStage[];
      }> = [
        {
          id: "pipe_token_saver_relay",
          name: "Scout → Plan → Code → Verify (최대 토큰 절약)",
          description:
            "Hermes(로컬 $0)가 코드를 탐색·압축하고, AGY가 설계한 뒤, Claude가 최소 컨텍스트로 정밀 구현하고, Hermes가 테스트 검증·요약합니다.",
          stages: [
            {
              id: "st_scout",
              name: "1. Hermes 로컬 코드 탐색 ($0)",
              purpose: "explore",
              harness: "hermes",
              model: "qwen4-35b",
              effort: "low",
              promptTemplate:
                "다음 목표를 위해 프로젝트에서 관련 파일, 핵심 심볼, 기존 패턴만 간결히 조사하고 핵심만 불릿으로 정리해줘 (코드 수정 금지):\n\n{{input}}",
              compressHandoff: true,
            },
            {
              id: "st_plan",
              name: "2. AGY 아키텍처 & 수정 계획",
              purpose: "plan",
              harness: "agy",
              model: "pro",
              effort: "medium",
              promptTemplate:
                "이전 탐색 브리프를 바탕으로 최소 변경 범위의 구현 계획(수정 파일, 인터페이스, 엣지케이스)을 수립해줘 (코드 수정 금지):\n\n목표: {{input}}",
              compressHandoff: true,
            },
            {
              id: "st_code",
              name: "3. Claude 정밀 구현 (최소 컨텍스트)",
              purpose: "code",
              harness: "claude",
              model: "sonnet",
              effort: "medium",
              promptTemplate:
                "압축된 탐색·계획 핸드오프를 바탕으로 필요한 파일만 정밀 수정하고 핵심 변경 사항을 보고해줘:\n\n목표: {{input}}",
              compressHandoff: true,
            },
            {
              id: "st_verify",
              name: "4. Hermes 로컬 테스트 & 최종 요약 ($0)",
              purpose: "review",
              harness: "hermes",
              model: "qwen4-35b",
              effort: "low",
              promptTemplate:
                "변경된 git diff를 확인하고 테스트/빌드 검증 후 최종 결과를 간결히 요약해줘:\n\n목표: {{input}}",
              compressHandoff: false,
            },
          ],
        },
        {
          id: "pipe_hermes_to_claude",
          name: "Hermes 조사 → Claude 구현 (2단계 고속 절약)",
          description:
            "AGY 미설치 환경에서도 바로 사용 가능! Hermes 로컬 모델이 대용량 탐색을 담당하고 Claude가 핵심 코드만 작성합니다.",
          stages: [
            {
              id: "st_h_explore",
              name: "1. Hermes 로컬 컨텍스트 수집 ($0)",
              purpose: "explore",
              harness: "hermes",
              model: "qwen4-35b",
              effort: "low",
              promptTemplate:
                "다음 작업에 필요한 파일 경로, 함수 시그니처, 의존성, 주의사항을 간결한 기술 브리프로 추출해줘:\n\n{{input}}",
              compressHandoff: true,
            },
            {
              id: "st_c_exec",
              name: "2. Claude 정밀 구현 & 검증",
              purpose: "code",
              harness: "claude",
              model: "sonnet",
              effort: "medium",
              promptTemplate:
                "핸드오프 브리프를 참고해 작업을 구현하고 검증해줘:\n\n{{input}}",
              compressHandoff: false,
            },
          ],
        },
        {
          id: "pipe_zero_cost_triage",
          name: "Hermes 정기 점검 → 이슈 시 Claude 에스컬레이션",
          description:
            "평소엔 $0 로컬 모델로만 점검하고, 오류/실패(FAIL/ERROR)가 발견된 경우에만 Claude를 호출합니다.",
          stages: [
            {
              id: "st_h_check",
              name: "1. Hermes 로컬 헬스체크 ($0)",
              purpose: "monitor",
              harness: "hermes",
              model: "qwen4-35b",
              effort: "low",
              promptTemplate:
                "프로젝트 상태(git status, 테스트, 린트, 로그)를 점검해줘. 문제가 있으면 반드시 응답 첫 줄에 [ESCALATE]를 포함하고 실패 원인을 요약해. 정상이면 [OK]로 시작해줘.\n\n세부 지시: {{input}}",
              compressHandoff: true,
            },
            {
              id: "st_c_fix",
              name: "2. Claude 조건부 장애 수정",
              purpose: "deep-debug",
              harness: "claude",
              model: "sonnet",
              effort: "high",
              promptTemplate:
                "Hermes 모니터링에서 발견된 장애를 분석하고 최소 범위 수정안을 작성해줘:\n\n{{input}}",
              compressHandoff: false,
              onlyIfPreviousMatches: "ESCALATE",
            },
          ],
        },
      ];

      for (const p of presets) {
        this.db
          .prepare(
            `INSERT INTO pipelines (id, name, description, stages_json, built_in, created_at)
             VALUES (?, ?, ?, ?, 1, ?)`
          )
          .run(p.id, p.name, p.description, JSON.stringify(p.stages), now);
      }
    }

    // 5. Seed Braid built-in MCP Bridge entry in registry
    const mcpCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM mcp_servers").get() as { c: number }
    ).c;
    if (mcpCount === 0) {
      const bridge = getBridgeLaunch();
      this.db
        .prepare(
          `INSERT INTO mcp_servers
           (id, name, transport, command, args_json, url, env_keys_json, enabled_claude, enabled_hermes, enabled_agy, enabled_codex, description, synced_at, created_at)
           VALUES (?, ?, 'stdio', ?, ?, NULL, '[]', 1, 1, 1, 1, ?, NULL, ?)`
        )
        .run(
          "mcp_braid_bridge",
          "braid-bridge",
          bridge.command,
          JSON.stringify(bridge.args),
          "에이전트 간 직접 위임, 공유 컨텍스트, 토큰 예산 조회를 제공하는 Braid 내장 MCP 브리지",
          now
        );
    }
  }

  // ---- Projects ----
  listProjects(): Project[] {
    const rows = this.db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM project_roles r WHERE r.project_id = p.id) AS role_count,
          (SELECT COUNT(*) FROM pipelines pl WHERE pl.project_id = p.id) AS pipeline_count
         FROM projects p
         ORDER BY p.updated_at DESC`
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapProject(r));
  }

  getProject(id: string): Project | null {
    const row = this.db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM project_roles r WHERE r.project_id = p.id) AS role_count,
          (SELECT COUNT(*) FROM pipelines pl WHERE pl.project_id = p.id) AS pipeline_count
         FROM projects p
         WHERE p.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  createProject(input: {
    name: string;
    path: string;
    description?: string;
    defaultHarness?: HarnessId;
    dailyBudgetUsd?: number;
  }): Project {
    const now = Date.now();
    const id = newId("proj");
    const resolved = path.resolve(input.path);
    this.db
      .prepare(
        `INSERT INTO projects (id, name, path, description, default_harness, daily_budget_usd, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        resolved,
        input.description ?? "",
        input.defaultHarness ?? "hermes",
        input.dailyBudgetUsd ?? 10.0,
        now,
        now
      );
    this.seedDefaultProjectRoles(id, false);
    return this.getProject(id)!;
  }

  updateProject(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      defaultHarness: HarnessId;
      dailyBudgetUsd: number;
    }>
  ): Project | null {
    const cur = this.getProject(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE projects
         SET name = ?, description = ?, default_harness = ?, daily_budget_usd = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? cur.name,
        patch.description ?? cur.description,
        patch.defaultHarness ?? cur.defaultHarness,
        patch.dailyBudgetUsd ?? cur.dailyBudgetUsd,
        Date.now(),
        id
      );
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    const res = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private mapProject(row: Record<string, unknown>): Project {
    return {
      id: String(row.id),
      name: String(row.name),
      path: String(row.path),
      description: String(row.description ?? ""),
      defaultHarness: row.default_harness as HarnessId,
      dailyBudgetUsd: Number(row.daily_budget_usd ?? 10),
      roleCount: row.role_count !== undefined ? Number(row.role_count) : undefined,
      pipelineCount: row.pipeline_count !== undefined ? Number(row.pipeline_count) : undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Project Roles (Per-Project Custom Role & Model Assignment) ----
  listProjectRoles(projectId: string): ProjectRole[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM project_roles WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC"
      )
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.mapProjectRole(r));
  }

  getProjectRole(id: string): ProjectRole | null {
    const row = this.db
      .prepare("SELECT * FROM project_roles WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProjectRole(row) : null;
  }

  createProjectRole(input: {
    projectId: string;
    name: string;
    slug?: string;
    description?: string;
    purpose?: TaskPurpose;
    harness?: HarnessId;
    model?: string;
    effort?: EffortLevel;
    fallbackHarness?: HarnessId;
    fallbackModel?: string;
    maxBudgetUsd?: number;
    systemPrompt?: string;
    sortOrder?: number;
  }): ProjectRole {
    const id = newId("role");
    const now = Date.now();
    const existing = this.listProjectRoles(input.projectId);
    const sortOrder = input.sortOrder ?? existing.length;
    const slug =
      (input.slug || "").trim() ||
      input.name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9가-힣]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) ||
      `role-${existing.length + 1}`;

    this.db
      .prepare(
        `INSERT INTO project_roles (
          id, project_id, name, slug, description, purpose, harness, model, effort,
          fallback_harness, fallback_model, max_budget_usd, system_prompt, sort_order,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.name.trim(),
        slug,
        input.description ?? "",
        input.purpose ?? "code",
        input.harness ?? "hermes",
        input.model ?? "qwen4-35b",
        input.effort ?? "medium",
        input.fallbackHarness ?? "agy",
        input.fallbackModel ?? "pro",
        input.maxBudgetUsd ?? 0,
        input.systemPrompt ?? "",
        sortOrder,
        now,
        now
      );
    return this.getProjectRole(id)!;
  }

  updateProjectRole(
    id: string,
    patch: Partial<{
      name: string;
      slug: string;
      description: string;
      purpose: TaskPurpose;
      harness: HarnessId;
      model: string;
      effort: EffortLevel;
      fallbackHarness: HarnessId;
      fallbackModel: string;
      maxBudgetUsd: number;
      systemPrompt: string;
      sortOrder: number;
    }>
  ): ProjectRole | null {
    const cur = this.getProjectRole(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE project_roles SET
          name = ?, slug = ?, description = ?, purpose = ?, harness = ?, model = ?,
          effort = ?, fallback_harness = ?, fallback_model = ?, max_budget_usd = ?,
          system_prompt = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : cur.name,
        patch.slug !== undefined ? patch.slug.trim() : cur.slug,
        patch.description !== undefined ? patch.description : cur.description,
        patch.purpose ?? cur.purpose,
        patch.harness ?? cur.harness,
        patch.model !== undefined ? patch.model : cur.model,
        patch.effort ?? cur.effort,
        patch.fallbackHarness ?? cur.fallbackHarness,
        patch.fallbackModel !== undefined ? patch.fallbackModel : cur.fallbackModel,
        patch.maxBudgetUsd !== undefined ? Number(patch.maxBudgetUsd) : cur.maxBudgetUsd,
        patch.systemPrompt !== undefined ? patch.systemPrompt : cur.systemPrompt,
        patch.sortOrder !== undefined ? patch.sortOrder : cur.sortOrder,
        Date.now(),
        id
      );
    return this.getProjectRole(id);
  }

  deleteProjectRole(id: string): boolean {
    const res = this.db.prepare("DELETE FROM project_roles WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  seedDefaultProjectRoles(projectId: string, replace = false): ProjectRole[] {
    if (replace) {
      this.db.prepare("DELETE FROM project_roles WHERE project_id = ?").run(projectId);
    }
    const templates: Array<{
      name: string;
      slug: string;
      description: string;
      purpose: TaskPurpose;
      harness: HarnessId;
      model: string;
      effort: EffortLevel;
      fallbackHarness: HarnessId;
      fallbackModel: string;
      maxBudgetUsd: number;
      systemPrompt: string;
    }> = [
      {
        name: "코드 탐색 · 컨텍스트 수집",
        slug: "scout",
        description: "관련 파일, 심볼, 의존성, 로그 패턴만 빠르게 수집하고 핵심을 압축합니다 (코드 수정 금지).",
        purpose: "explore",
        harness: "hermes",
        model: "qwen4-35b",
        effort: "low",
        fallbackHarness: "agy",
        fallbackModel: "flash",
        maxBudgetUsd: 0,
        systemPrompt:
          "역할: 코드 탐색가. 파일을 수정하지 말고 관련 경로, 함수 시그니처, 의존성, 핵심 제약사항만 간결한 불릿으로 정리하세요.",
      },
      {
        name: "아키텍처 설계 · 계획",
        slug: "architect",
        description: "최소 변경 범위의 인터페이스, 데이터 모델, 엣지케이스 및 단계별 구현 계획을 설계합니다.",
        purpose: "plan",
        harness: "agy",
        model: "pro",
        effort: "high",
        fallbackHarness: "claude",
        fallbackModel: "sonnet",
        maxBudgetUsd: 0,
        systemPrompt:
          "역할: 아키텍트. 과도한 추상화를 피하고 변경 파일 목록, 핵심 타입/API 계약, 검증 기준을 명확히 설계하세요.",
      },
      {
        name: "핵심 구현 · 리팩터링",
        slug: "engineer",
        description: "압축된 탐색·설계 브리프를 기반으로 최소 토큰으로 정확하게 코드를 구현하고 빌드합니다.",
        purpose: "code",
        harness: "claude",
        model: "sonnet",
        effort: "medium",
        fallbackHarness: "agy",
        fallbackModel: "pro",
        maxBudgetUsd: 0,
        systemPrompt:
          "역할: 시니어 구현 엔지니어. 확정된 설계 범위만 정밀하게 수정하고 불필요한 재탐색을 줄여 토큰을 절약하세요.",
      },
      {
        name: "리뷰 · 테스트 검증",
        slug: "qa-reviewer",
        description: "변경된 Diff와 테스트 실행 결과를 검토하고 회귀 위험이나 누락된 엣지케이스를 보고합니다.",
        purpose: "review",
        harness: "codex",
        model: "gpt-5-codex",
        effort: "medium",
        fallbackHarness: "hermes",
        fallbackModel: "qwen4-35b",
        maxBudgetUsd: 0,
        systemPrompt:
          "역할: QA/코드 리뷰어. git diff와 테스트 결과를 기반으로 결함, 타입 오류, 경계값 누락만 간결히 지적하세요.",
      },
    ];

    templates.forEach((t, idx) => {
      this.createProjectRole({ projectId, ...t, sortOrder: idx });
    });
    return this.listProjectRoles(projectId);
  }

  private mapProjectRole(row: Record<string, unknown>): ProjectRole {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      name: String(row.name),
      slug: String(row.slug ?? ""),
      description: String(row.description ?? ""),
      purpose: (row.purpose as TaskPurpose) ?? "code",
      harness: (row.harness as HarnessId) ?? "hermes",
      model: String(row.model ?? ""),
      effort: (row.effort as EffortLevel) ?? "medium",
      fallbackHarness: (row.fallback_harness as HarnessId) ?? "agy",
      fallbackModel: String(row.fallback_model ?? ""),
      maxBudgetUsd: Number(row.max_budget_usd ?? 0),
      systemPrompt: String(row.system_prompt ?? ""),
      sortOrder: Number(row.sort_order ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Threads ----
  listThreads(projectId?: string): UnifiedThread[] {
    const rows = projectId
      ? (this.db
          .prepare("SELECT * FROM threads WHERE project_id = ? ORDER BY updated_at DESC")
          .all(projectId) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM threads ORDER BY updated_at DESC")
          .all() as Record<string, unknown>[]);
    return rows.map(this.mapThread);
  }

  listSubSessions(parentThreadId: string): UnifiedThread[] {
    const rows = this.db
      .prepare("SELECT * FROM threads WHERE parent_thread_id = ? ORDER BY created_at DESC")
      .all(parentThreadId) as Record<string, unknown>[];
    return rows.map(this.mapThread);
  }

  getThread(id: string): UnifiedThread | null {
    const row = this.db
      .prepare("SELECT * FROM threads WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapThread(row) : null;
  }

  createThread(input: {
    projectId: string;
    parentThreadId?: string | null;
    subagentRole?: string | null;
    title?: string;
    activeHarness?: HarnessId;
    activeModel?: string;
    effort?: EffortLevel;
    permissionMode?: PermissionMode;
    useWorktree?: boolean;
    claudeSessionId?: string | null;
    hermesSessionId?: string | null;
    agyConversationId?: string | null;
    codexThreadId?: string | null;
    sharedContext?: Partial<SharedContextData>;
  }): UnifiedThread {
    const now = Date.now();
    const id = newId(input.parentThreadId ? "sub" : "thr");
    const ctx: SharedContextData = {
      ...emptySharedContext(),
      ...(input.sharedContext ?? {}),
    };
    this.db
      .prepare(
        `INSERT INTO threads (
          id, project_id, parent_thread_id, subagent_role, title, active_harness, active_model,
          effort, permission_mode, use_worktree, claude_session_id, hermes_session_id,
          agy_conversation_id, codex_thread_id, shared_context_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.parentThreadId ?? null,
        input.subagentRole ?? null,
        input.title?.trim() || (input.parentThreadId ? "서브 세션" : "새 통합 스레드"),
        input.activeHarness ?? "hermes",
        input.activeModel ?? "",
        input.effort ?? "medium",
        input.permissionMode ?? "acceptEdits",
        input.useWorktree ? 1 : 0,
        input.claudeSessionId ?? null,
        input.hermesSessionId ?? null,
        input.agyConversationId ?? null,
        input.codexThreadId ?? null,
        JSON.stringify(ctx),
        now,
        now
      );
    return this.getThread(id)!;
  }

  updateThread(
    id: string,
    patch: Partial<{
      title: string;
      parentThreadId: string | null;
      subagentRole: string | null;
      mergedIntoParentAt: number | null;
      activeHarness: HarnessId;
      activeModel: string;
      effort: EffortLevel;
      permissionMode: PermissionMode;
      useWorktree: boolean;
      worktreePath: string | null;
      claudeSessionId: string | null;
      hermesSessionId: string | null;
      agyConversationId: string | null;
      codexThreadId: string | null;
      sharedContext: SharedContextData;
      status: "idle" | "running" | "error";
    }>
  ): UnifiedThread | null {
    const cur = this.getThread(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE threads SET
          title = ?, parent_thread_id = ?, subagent_role = ?, merged_into_parent_at = ?,
          active_harness = ?, active_model = ?, effort = ?, permission_mode = ?,
          use_worktree = ?, worktree_path = ?,
          claude_session_id = ?, hermes_session_id = ?, agy_conversation_id = ?, codex_thread_id = ?,
          shared_context_json = ?, status = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.title ?? cur.title,
        patch.parentThreadId !== undefined ? patch.parentThreadId : cur.parentThreadId,
        patch.subagentRole !== undefined ? patch.subagentRole : cur.subagentRole,
        patch.mergedIntoParentAt !== undefined ? patch.mergedIntoParentAt : cur.mergedIntoParentAt,
        patch.activeHarness ?? cur.activeHarness,
        patch.activeModel !== undefined ? patch.activeModel : cur.activeModel,
        patch.effort ?? cur.effort,
        patch.permissionMode ?? cur.permissionMode,
        patch.useWorktree !== undefined ? (patch.useWorktree ? 1 : 0) : cur.useWorktree ? 1 : 0,
        patch.worktreePath !== undefined ? patch.worktreePath : cur.worktreePath,
        patch.claudeSessionId !== undefined ? patch.claudeSessionId : cur.claudeSessionId,
        patch.hermesSessionId !== undefined ? patch.hermesSessionId : cur.hermesSessionId,
        patch.agyConversationId !== undefined ? patch.agyConversationId : cur.agyConversationId,
        patch.codexThreadId !== undefined ? patch.codexThreadId : cur.codexThreadId,
        JSON.stringify(patch.sharedContext ?? cur.sharedContext),
        patch.status ?? cur.status,
        Date.now(),
        id
      );
    return this.getThread(id);
  }

  addThreadUsage(
    id: string,
    delta: {
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      costUsd: number;
      savedUsd: number;
    }
  ): void {
    this.db
      .prepare(
        `UPDATE threads SET
          total_input_tokens = total_input_tokens + ?,
          total_output_tokens = total_output_tokens + ?,
          total_cache_read_tokens = total_cache_read_tokens + ?,
          total_cost_usd = total_cost_usd + ?,
          estimated_savings_usd = estimated_savings_usd + ?,
          updated_at = ?
         WHERE id = ?`
      )
      .run(
        delta.inputTokens,
        delta.outputTokens,
        delta.cacheReadTokens,
        delta.costUsd,
        delta.savedUsd,
        Date.now(),
        id
      );
  }

  listDescendantThreads(rootId: string): UnifiedThread[] {
    const out: UnifiedThread[] = [];
    const visited = new Set<string>([rootId]);
    const queue = [rootId];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      for (const child of this.listSubSessions(curId)) {
        if (!visited.has(child.id)) {
          visited.add(child.id);
          out.push(child);
          queue.push(child.id);
        }
      }
    }
    return out;
  }

  deleteThread(id: string): boolean {
    // Delete all nested descendant sub-sessions bottom-up so zero orphans remain
    const descendants = this.listDescendantThreads(id).reverse();
    for (const child of descendants) {
      this.db.prepare("DELETE FROM threads WHERE id = ?").run(child.id);
    }
    const res = this.db.prepare("DELETE FROM threads WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ---- Dismissed / Hidden Native Sessions ----
  dismissSession(source: string, sessionId: string): void {
    this.db
      .prepare(
        `INSERT INTO dismissed_sessions (source, session_id, dismissed_at)
         VALUES (?, ?, ?)
         ON CONFLICT(source, session_id) DO UPDATE SET dismissed_at = excluded.dismissed_at`
      )
      .run(source, sessionId, Date.now());
  }

  getDismissedSessionKeys(): Set<string> {
    const rows = this.db
      .prepare("SELECT source, session_id FROM dismissed_sessions")
      .all() as Array<{ source: string; session_id: string }>;
    return new Set(rows.map((r) => `${r.source}:${r.session_id}`));
  }

  getDismissedSessionCount(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as c FROM dismissed_sessions")
      .get() as { c: number } | undefined;
    return Number(row?.c ?? 0);
  }

  restoreDismissedSessions(): number {
    const res = this.db.prepare("DELETE FROM dismissed_sessions").run();
    return Number(res.changes);
  }

  private mapThread(row: Record<string, unknown>): UnifiedThread {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      parentThreadId: row.parent_thread_id ? String(row.parent_thread_id) : null,
      subagentRole: row.subagent_role ? String(row.subagent_role) : null,
      mergedIntoParentAt: row.merged_into_parent_at ? Number(row.merged_into_parent_at) : null,
      title: String(row.title),
      activeHarness: row.active_harness as HarnessId,
      activeModel: String(row.active_model ?? ""),
      effort: (row.effort as EffortLevel) ?? "medium",
      permissionMode: (row.permission_mode as PermissionMode) ?? "acceptEdits",
      useWorktree: Boolean(row.use_worktree),
      worktreePath: row.worktree_path ? String(row.worktree_path) : null,
      claudeSessionId: row.claude_session_id ? String(row.claude_session_id) : null,
      hermesSessionId: row.hermes_session_id ? String(row.hermes_session_id) : null,
      agyConversationId: row.agy_conversation_id ? String(row.agy_conversation_id) : null,
      codexThreadId: row.codex_thread_id ? String(row.codex_thread_id) : null,
      sharedContext: {
        ...emptySharedContext(),
        ...safeJsonParse<Partial<SharedContextData>>(
          row.shared_context_json as string,
          {}
        ),
      },
      totalInputTokens: Number(row.total_input_tokens ?? 0),
      totalOutputTokens: Number(row.total_output_tokens ?? 0),
      totalCacheReadTokens: Number(row.total_cache_read_tokens ?? 0),
      totalCostUsd: Number(row.total_cost_usd ?? 0),
      estimatedSavingsUsd: Number(row.estimated_savings_usd ?? 0),
      status: (row.status as UnifiedThread["status"]) ?? "idle",
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Messages ----
  listMessages(threadId: string): ThreadMessage[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC")
      .all(threadId) as Record<string, unknown>[];
    return rows.map(this.mapMessage);
  }

  createMessage(msg: Omit<ThreadMessage, "id" | "createdAt"> & { id?: string; createdAt?: number }): ThreadMessage {
    const id = msg.id ?? newId("msg");
    const now = msg.createdAt ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO messages (
          id, thread_id, role, harness, model, content, thinking, tool_calls_json,
          handoff_meta_json, input_tokens, output_tokens, cache_read_tokens,
          cost_usd, duration_ms, status, created_at, notice_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        msg.threadId,
        msg.role,
        msg.harness ?? null,
        msg.model ?? null,
        msg.content,
        msg.thinking ?? null,
        JSON.stringify(msg.toolCalls ?? []),
        msg.handoffMeta ? JSON.stringify(msg.handoffMeta) : null,
        msg.inputTokens ?? 0,
        msg.outputTokens ?? 0,
        msg.cacheReadTokens ?? 0,
        msg.costUsd ?? 0,
        msg.durationMs ?? 0,
        msg.status ?? "done",
        now,
        msg.notice ? JSON.stringify(msg.notice) : null
      );
    return this.getMessage(id)!;
  }

  getMessage(id: string): ThreadMessage | null {
    const row = this.db
      .prepare("SELECT * FROM messages WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMessage(row) : null;
  }

  updateMessage(
    id: string,
    patch: Partial<
      Pick<
        ThreadMessage,
        | "content"
        | "thinking"
        | "toolCalls"
        | "handoffMeta"
        | "inputTokens"
        | "outputTokens"
        | "cacheReadTokens"
        | "costUsd"
        | "durationMs"
        | "status"
        | "model"
      >
    >
  ): void {
    const cur = this.getMessage(id);
    if (!cur) return;
    this.db
      .prepare(
        `UPDATE messages SET
          content = ?, thinking = ?, tool_calls_json = ?, handoff_meta_json = ?,
          input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
          cost_usd = ?, duration_ms = ?, status = ?, model = ?
         WHERE id = ?`
      )
      .run(
        patch.content !== undefined ? patch.content : cur.content,
        patch.thinking !== undefined ? patch.thinking : cur.thinking,
        JSON.stringify(patch.toolCalls ?? cur.toolCalls),
        patch.handoffMeta !== undefined
          ? patch.handoffMeta
            ? JSON.stringify(patch.handoffMeta)
            : null
          : cur.handoffMeta
            ? JSON.stringify(cur.handoffMeta)
            : null,
        patch.inputTokens ?? cur.inputTokens,
        patch.outputTokens ?? cur.outputTokens,
        patch.cacheReadTokens ?? cur.cacheReadTokens,
        patch.costUsd ?? cur.costUsd,
        patch.durationMs ?? cur.durationMs,
        patch.status ?? cur.status,
        patch.model !== undefined ? patch.model : cur.model,
        id
      );
  }

  private mapMessage(row: Record<string, unknown>): ThreadMessage {
    return {
      id: String(row.id),
      threadId: String(row.thread_id),
      role: row.role as ThreadMessage["role"],
      harness: row.harness ? (row.harness as HarnessId) : null,
      model: row.model ? String(row.model) : null,
      content: String(row.content ?? ""),
      thinking: row.thinking ? String(row.thinking) : null,
      toolCalls: safeJsonParse(row.tool_calls_json as string, []),
      handoffMeta: safeJsonParse(row.handoff_meta_json as string, null),
      notice: safeJsonParse(row.notice_json as string, null),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      status: (row.status as ThreadMessage["status"]) ?? "done",
      createdAt: Number(row.created_at),
    };
  }

  // ---- Runs ----
  createRun(input: Omit<RunRecord, "id" | "finishedAt"> & { id?: string }): RunRecord {
    const id = input.id ?? newId("run");
    this.db
      .prepare(
        `INSERT INTO runs (
          id, thread_id, task_id, schedule_id, project_id, harness, model, purpose, effort,
          prompt, status, input_tokens, output_tokens, cache_read_tokens, thinking_tokens,
          cost_usd, baseline_cost_usd, saved_usd, duration_ms, native_session_id, error, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.threadId,
        input.taskId,
        input.scheduleId,
        input.projectId,
        input.harness,
        input.model,
        input.purpose,
        input.effort,
        input.prompt,
        input.status,
        input.inputTokens,
        input.outputTokens,
        input.cacheReadTokens,
        input.thinkingTokens,
        input.costUsd,
        input.baselineCostUsd,
        input.savedUsd,
        input.durationMs,
        input.nativeSessionId,
        input.error,
        input.startedAt
      );
    return this.getRun(id)!;
  }

  finishRun(
    id: string,
    patch: Partial<
      Pick<
        RunRecord,
        | "status"
        | "model"
        | "inputTokens"
        | "outputTokens"
        | "cacheReadTokens"
        | "thinkingTokens"
        | "costUsd"
        | "baselineCostUsd"
        | "savedUsd"
        | "durationMs"
        | "nativeSessionId"
        | "error"
      >
    >
  ): void {
    const cur = this.getRun(id);
    if (!cur) return;
    this.db
      .prepare(
        `UPDATE runs SET
          status = ?, model = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
          thinking_tokens = ?, cost_usd = ?, baseline_cost_usd = ?, saved_usd = ?,
          duration_ms = ?, native_session_id = ?, error = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? cur.status,
        patch.model ?? cur.model,
        patch.inputTokens ?? cur.inputTokens,
        patch.outputTokens ?? cur.outputTokens,
        patch.cacheReadTokens ?? cur.cacheReadTokens,
        patch.thinkingTokens ?? cur.thinkingTokens,
        patch.costUsd ?? cur.costUsd,
        patch.baselineCostUsd ?? cur.baselineCostUsd,
        patch.savedUsd ?? cur.savedUsd,
        patch.durationMs ?? cur.durationMs,
        patch.nativeSessionId !== undefined ? patch.nativeSessionId : cur.nativeSessionId,
        patch.error !== undefined ? patch.error : cur.error,
        Date.now(),
        id
      );
  }

  getRun(id: string): RunRecord | null {
    const row = this.db
      .prepare("SELECT * FROM runs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRun(row) : null;
  }

  listRuns(limit = 100, sinceMs?: number): RunRecord[] {
    const rows = sinceMs
      ? (this.db
          .prepare("SELECT * FROM runs WHERE started_at >= ? ORDER BY started_at DESC LIMIT ?")
          .all(sinceMs, limit) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?")
          .all(limit) as Record<string, unknown>[]);
    return rows.map(this.mapRun);
  }

  private mapRun(row: Record<string, unknown>): RunRecord {
    return {
      id: String(row.id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      taskId: row.task_id ? String(row.task_id) : null,
      scheduleId: row.schedule_id ? String(row.schedule_id) : null,
      projectId: row.project_id ? String(row.project_id) : null,
      harness: row.harness as HarnessId,
      model: String(row.model),
      purpose: row.purpose as TaskPurpose,
      effort: row.effort as EffortLevel,
      prompt: String(row.prompt),
      status: row.status as RunRecord["status"],
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      thinkingTokens: Number(row.thinking_tokens ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      baselineCostUsd: Number(row.baseline_cost_usd ?? 0),
      savedUsd: Number(row.saved_usd ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      nativeSessionId: row.native_session_id ? String(row.native_session_id) : null,
      error: row.error ? String(row.error) : null,
      startedAt: Number(row.started_at),
      finishedAt: row.finished_at ? Number(row.finished_at) : null,
    };
  }

  // ---- Pipelines ----
  listPipelines(projectId?: string | null): PipelinePreset[] {
    const rows = projectId
      ? (this.db
          .prepare(
            `SELECT * FROM pipelines
             WHERE project_id = ? OR project_id IS NULL
             ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END ASC, built_in DESC, COALESCE(updated_at, created_at) DESC`
          )
          .all(projectId, projectId) as Record<string, unknown>[])
      : (this.db
          .prepare(
            "SELECT * FROM pipelines ORDER BY CASE WHEN project_id IS NOT NULL THEN 0 ELSE 1 END ASC, built_in DESC, COALESCE(updated_at, created_at) DESC"
          )
          .all() as Record<string, unknown>[]);
    return rows.map((row) => this.mapPipeline(row));
  }

  getPipeline(id: string): PipelinePreset | null {
    const row = this.db
      .prepare("SELECT * FROM pipelines WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapPipeline(row) : null;
  }

  createPipeline(input: {
    projectId?: string | null;
    name: string;
    description?: string;
    stages: PipelineStage[];
  }): PipelinePreset {
    const id = newId("pipe");
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO pipelines (id, project_id, name, description, stages_json, built_in, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.projectId ?? null,
        input.name.trim(),
        input.description ?? "",
        JSON.stringify(input.stages),
        now,
        now
      );
    return this.getPipeline(id)!;
  }

  updatePipeline(
    id: string,
    patch: Partial<{
      projectId: string | null;
      name: string;
      description: string;
      stages: PipelineStage[];
    }>
  ): PipelinePreset | null {
    const cur = this.getPipeline(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE pipelines SET
          project_id = ?, name = ?, description = ?, stages_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.projectId !== undefined ? patch.projectId : cur.projectId,
        patch.name !== undefined ? patch.name.trim() : cur.name,
        patch.description !== undefined ? patch.description : cur.description,
        patch.stages !== undefined ? JSON.stringify(patch.stages) : JSON.stringify(cur.stages),
        Date.now(),
        id
      );
    return this.getPipeline(id);
  }

  duplicatePipelineToProject(
    sourceId: string,
    projectId: string | null,
    newName?: string
  ): PipelinePreset | null {
    const src = this.getPipeline(sourceId);
    if (!src) return null;
    const clonedStages = src.stages.map((st, idx) => ({
      ...st,
      id: newId(`st${idx + 1}`),
    }));
    return this.createPipeline({
      projectId,
      name: (newName || `${src.name} (커스텀)`).trim(),
      description: src.description,
      stages: clonedStages,
    });
  }

  deletePipeline(id: string): boolean {
    const res = this.db.prepare("DELETE FROM pipelines WHERE id = ? AND built_in = 0").run(id);
    return Number(res.changes) > 0;
  }

  private mapPipeline(row: Record<string, unknown>): PipelinePreset {
    return {
      id: String(row.id),
      projectId: row.project_id ? String(row.project_id) : null,
      name: String(row.name),
      description: String(row.description ?? ""),
      stages: safeJsonParse<PipelineStage[]>(row.stages_json as string, []),
      builtIn: Boolean(row.built_in),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at ?? row.created_at),
    };
  }

  // ---- Tasks ----
  listTasks(projectId?: string): TaskItem[] {
    const rows = projectId
      ? (this.db
          .prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY updated_at DESC")
          .all(projectId) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM tasks ORDER BY updated_at DESC")
          .all() as Record<string, unknown>[]);
    return rows.map(this.mapTask);
  }

  getTask(id: string): TaskItem | null {
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapTask(row) : null;
  }

  createTask(input: {
    projectId: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: TaskItem["priority"];
    mode?: "single" | "pipeline";
    harness?: HarnessId;
    model?: string;
    purpose?: TaskPurpose;
    pipelineId?: string | null;
    useWorktree?: boolean;
  }): TaskItem {
    const id = newId("task");
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO tasks (
          id, project_id, title, description, status, priority, mode, harness, model,
          purpose, pipeline_id, use_worktree, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.title.trim(),
        input.description ?? "",
        input.status ?? "backlog",
        input.priority ?? "medium",
        input.mode ?? "single",
        input.harness ?? "hermes",
        input.model ?? "",
        input.purpose ?? "code",
        input.pipelineId ?? null,
        input.useWorktree ? 1 : 0,
        now,
        now
      );
    return this.getTask(id)!;
  }

  updateTask(id: string, patch: Partial<TaskItem>): TaskItem | null {
    const cur = this.getTask(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE tasks SET
          title = ?, description = ?, status = ?, priority = ?, mode = ?,
          harness = ?, model = ?, purpose = ?, pipeline_id = ?,
          use_worktree = ?, worktree_branch = ?, thread_id = ?,
          last_run_id = ?, last_output = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.title ?? cur.title,
        patch.description ?? cur.description,
        patch.status ?? cur.status,
        patch.priority ?? cur.priority,
        patch.mode ?? cur.mode,
        patch.harness ?? cur.harness,
        patch.model !== undefined ? patch.model : cur.model,
        patch.purpose ?? cur.purpose,
        patch.pipelineId !== undefined ? patch.pipelineId : cur.pipelineId,
        patch.useWorktree !== undefined ? (patch.useWorktree ? 1 : 0) : cur.useWorktree ? 1 : 0,
        patch.worktreeBranch !== undefined ? patch.worktreeBranch : cur.worktreeBranch,
        patch.threadId !== undefined ? patch.threadId : cur.threadId,
        patch.lastRunId !== undefined ? patch.lastRunId : cur.lastRunId,
        patch.lastOutput !== undefined ? patch.lastOutput : cur.lastOutput,
        Date.now(),
        id
      );
    return this.getTask(id);
  }

  deleteTask(id: string): boolean {
    const res = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private mapTask(row: Record<string, unknown>): TaskItem {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      title: String(row.title),
      description: String(row.description ?? ""),
      status: row.status as TaskStatus,
      priority: row.priority as TaskItem["priority"],
      mode: (row.mode as "single" | "pipeline") ?? "single",
      harness: row.harness as HarnessId,
      model: String(row.model ?? ""),
      purpose: (row.purpose as TaskPurpose) ?? "code",
      pipelineId: row.pipeline_id ? String(row.pipeline_id) : null,
      useWorktree: Boolean(row.use_worktree),
      worktreeBranch: row.worktree_branch ? String(row.worktree_branch) : null,
      lastRunId: row.last_run_id ? String(row.last_run_id) : null,
      lastOutput: row.last_output ? String(row.last_output) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Schedules ----
  listSchedules(projectId?: string): ScheduleItem[] {
    const rows = projectId
      ? (this.db
          .prepare("SELECT * FROM schedules WHERE project_id = ? ORDER BY updated_at DESC")
          .all(projectId) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM schedules ORDER BY updated_at DESC")
          .all() as Record<string, unknown>[]);
    return rows.map(this.mapSchedule);
  }

  getSchedule(id: string): ScheduleItem | null {
    const row = this.db
      .prepare("SELECT * FROM schedules WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSchedule(row) : null;
  }

  createSchedule(input: {
    projectId: string;
    name: string;
    description?: string;
    scheduleType: "cron" | "interval" | "once";
    cronExpr?: string | null;
    intervalMinutes?: number | null;
    activeWindowStart?: string | null;
    activeWindowEnd?: string | null;
    runAt?: number | null;
    targetType?: ScheduleTargetType;
    targetId?: string | null;
    mode?: "single" | "pipeline";
    harness?: HarnessId;
    model?: string;
    purpose?: TaskPurpose;
    pipelineId?: string | null;
    prompt: string;
    minimalTokenMode?: boolean;
    isWindowRenewal?: boolean;
    enabled?: boolean;
    nextRunAt?: number | null;
  }): ScheduleItem {
    const id = newId("sch");
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO schedules (
          id, project_id, name, description, schedule_type, cron_expr,
          interval_minutes, active_window_start, active_window_end, run_at,
          target_type, target_id, mode, harness, model, purpose, pipeline_id,
          prompt, minimal_token_mode, is_window_renewal, enabled, next_run_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.name.trim(),
        input.description ?? "",
        input.scheduleType,
        input.cronExpr ?? null,
        input.intervalMinutes ?? null,
        input.activeWindowStart ?? null,
        input.activeWindowEnd ?? null,
        input.runAt ?? null,
        input.targetType ?? "harness",
        input.targetId ?? null,
        input.mode ?? "single",
        input.harness ?? "hermes",
        input.model ?? "",
        input.purpose ?? "monitor",
        input.pipelineId ?? null,
        input.prompt,
        input.minimalTokenMode ? 1 : 0,
        input.isWindowRenewal ? 1 : 0,
        input.enabled === false ? 0 : 1,
        input.nextRunAt ?? null,
        now,
        now
      );
    return this.getSchedule(id)!;
  }

  updateSchedule(id: string, patch: Partial<ScheduleItem>): ScheduleItem | null {
    const cur = this.getSchedule(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE schedules SET
          name = ?, description = ?, schedule_type = ?, cron_expr = ?,
          interval_minutes = ?, active_window_start = ?, active_window_end = ?, run_at = ?,
          target_type = ?, target_id = ?, mode = ?, harness = ?, model = ?, purpose = ?,
          pipeline_id = ?, prompt = ?, minimal_token_mode = ?, is_window_renewal = ?,
          enabled = ?, last_run_at = ?, next_run_at = ?, last_status = ?, last_run_id = ?,
          last_response = ?, run_count = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? cur.name,
        patch.description ?? cur.description,
        patch.scheduleType ?? cur.scheduleType,
        patch.cronExpr !== undefined ? patch.cronExpr : cur.cronExpr,
        patch.intervalMinutes !== undefined ? patch.intervalMinutes : cur.intervalMinutes,
        patch.activeWindowStart !== undefined ? patch.activeWindowStart : cur.activeWindowStart,
        patch.activeWindowEnd !== undefined ? patch.activeWindowEnd : cur.activeWindowEnd,
        patch.runAt !== undefined ? patch.runAt : cur.runAt,
        patch.targetType ?? cur.targetType,
        patch.targetId !== undefined ? patch.targetId : cur.targetId,
        patch.mode ?? cur.mode,
        patch.harness ?? cur.harness,
        patch.model !== undefined ? patch.model : cur.model,
        patch.purpose ?? cur.purpose,
        patch.pipelineId !== undefined ? patch.pipelineId : cur.pipelineId,
        patch.prompt ?? cur.prompt,
        patch.minimalTokenMode !== undefined
          ? patch.minimalTokenMode
            ? 1
            : 0
          : cur.minimalTokenMode
            ? 1
            : 0,
        patch.isWindowRenewal !== undefined
          ? patch.isWindowRenewal
            ? 1
            : 0
          : cur.isWindowRenewal
            ? 1
            : 0,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : cur.lastRunAt,
        patch.nextRunAt !== undefined ? patch.nextRunAt : cur.nextRunAt,
        patch.lastStatus !== undefined ? patch.lastStatus : cur.lastStatus,
        patch.lastRunId !== undefined ? patch.lastRunId : cur.lastRunId,
        patch.lastResponse !== undefined ? patch.lastResponse : cur.lastResponse,
        patch.runCount ?? cur.runCount,
        Date.now(),
        id
      );
    return this.getSchedule(id);
  }

  deleteSchedule(id: string): boolean {
    const res = this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  addScheduleLog(log: Omit<ScheduleRunLog, "id">): ScheduleRunLog {
    const id = newId("slog");
    this.db
      .prepare(
        `INSERT INTO schedule_logs (
          id, schedule_id, schedule_name, target_type, target_summary,
          harness, model, status, input_tokens, output_tokens, cost_usd,
          response_preview, error, duration_ms, executed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        log.scheduleId,
        log.scheduleName,
        log.targetType,
        log.targetSummary,
        log.harness,
        log.model,
        log.status,
        log.inputTokens,
        log.outputTokens,
        log.costUsd,
        log.responsePreview.slice(0, 1200),
        log.error,
        log.durationMs,
        log.executedAt
      );
    return { id, ...log };
  }

  listScheduleLogs(scheduleId?: string, limit = 50): ScheduleRunLog[] {
    const rows = scheduleId
      ? (this.db
          .prepare(
            "SELECT * FROM schedule_logs WHERE schedule_id = ? ORDER BY executed_at DESC LIMIT ?"
          )
          .all(scheduleId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM schedule_logs ORDER BY executed_at DESC LIMIT ?")
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      scheduleId: String(r.schedule_id),
      scheduleName: String(r.schedule_name),
      targetType: r.target_type as ScheduleTargetType,
      targetSummary: String(r.target_summary),
      harness: r.harness ? (r.harness as HarnessId) : null,
      model: r.model ? String(r.model) : null,
      status: r.status as "done" | "error",
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      costUsd: Number(r.cost_usd ?? 0),
      responsePreview: String(r.response_preview ?? ""),
      error: r.error ? String(r.error) : null,
      durationMs: Number(r.duration_ms ?? 0),
      executedAt: Number(r.executed_at),
    }));
  }

  private mapSchedule(row: Record<string, unknown>): ScheduleItem {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      name: String(row.name),
      description: String(row.description ?? ""),
      scheduleType: row.schedule_type as "cron" | "interval" | "once",
      cronExpr: row.cron_expr ? String(row.cron_expr) : null,
      intervalMinutes: row.interval_minutes ? Number(row.interval_minutes) : null,
      activeWindowStart: row.active_window_start ? String(row.active_window_start) : null,
      activeWindowEnd: row.active_window_end ? String(row.active_window_end) : null,
      runAt: row.run_at ? Number(row.run_at) : null,
      targetType: (row.target_type as ScheduleTargetType) || "harness",
      targetId: row.target_id ? String(row.target_id) : null,
      mode: (row.mode as "single" | "pipeline") ?? "single",
      harness: row.harness as HarnessId,
      model: String(row.model ?? ""),
      purpose: (row.purpose as TaskPurpose) ?? "monitor",
      pipelineId: row.pipeline_id ? String(row.pipeline_id) : null,
      prompt: String(row.prompt),
      minimalTokenMode: Boolean(row.minimal_token_mode),
      isWindowRenewal: Boolean(row.is_window_renewal),
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at ? Number(row.last_run_at) : null,
      nextRunAt: row.next_run_at ? Number(row.next_run_at) : null,
      lastStatus: row.last_status ? String(row.last_status) : null,
      lastRunId: row.last_run_id ? String(row.last_run_id) : null,
      lastResponse: row.last_response ? String(row.last_response) : null,
      runCount: Number(row.run_count ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Routing Rules ----
  listRoutingRules(): RoutingRule[] {
    const rows = this.db
      .prepare("SELECT * FROM routing_rules")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      purpose: r.purpose as TaskPurpose,
      label: String(r.label),
      description: String(r.description),
      primaryHarness: r.primary_harness as HarnessId,
      primaryModel: String(r.primary_model),
      effort: r.effort as EffortLevel,
      fallbackHarness: r.fallback_harness as HarnessId,
      fallbackModel: String(r.fallback_model),
      maxBudgetUsd: Number(r.max_budget_usd),
      autoCompressHandoff: Boolean(r.auto_compress_handoff),
      updatedAt: Number(r.updated_at),
    }));
  }

  upsertRoutingRule(rule: RoutingRule): RoutingRule {
    this.db
      .prepare(
        `INSERT INTO routing_rules (
          purpose, label, description, primary_harness, primary_model, effort,
          fallback_harness, fallback_model, max_budget_usd, auto_compress_handoff, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(purpose) DO UPDATE SET
          label = excluded.label,
          description = excluded.description,
          primary_harness = excluded.primary_harness,
          primary_model = excluded.primary_model,
          effort = excluded.effort,
          fallback_harness = excluded.fallback_harness,
          fallback_model = excluded.fallback_model,
          max_budget_usd = excluded.max_budget_usd,
          auto_compress_handoff = excluded.auto_compress_handoff,
          updated_at = excluded.updated_at`
      )
      .run(
        rule.purpose,
        rule.label,
        rule.description,
        rule.primaryHarness,
        rule.primaryModel,
        rule.effort,
        rule.fallbackHarness,
        rule.fallbackModel,
        rule.maxBudgetUsd,
        rule.autoCompressHandoff ? 1 : 0,
        Date.now()
      );
    return this.listRoutingRules().find((r) => r.purpose === rule.purpose)!;
  }

  // ---- Budget Policies ----
  listBudgetPolicies(): BudgetPolicy[] {
    const rows = this.db
      .prepare("SELECT * FROM budget_policies")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      scope: r.scope as BudgetPolicy["scope"],
      dailyTokenLimit: Number(r.daily_token_limit),
      dailyUsdLimit: Number(r.daily_usd_limit),
      warnThresholdPct: Number(r.warn_threshold_pct),
      autoDowngrade: Boolean(r.auto_downgrade),
      downgradeToHarness: r.downgrade_to_harness as HarnessId,
      downgradeToModel: String(r.downgrade_to_model),
      updatedAt: Number(r.updated_at),
    }));
  }

  upsertBudgetPolicy(policy: BudgetPolicy): BudgetPolicy {
    this.db
      .prepare(
        `INSERT INTO budget_policies (
          scope, daily_token_limit, daily_usd_limit, warn_threshold_pct,
          auto_downgrade, downgrade_to_harness, downgrade_to_model, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope) DO UPDATE SET
          daily_token_limit = excluded.daily_token_limit,
          daily_usd_limit = excluded.daily_usd_limit,
          warn_threshold_pct = excluded.warn_threshold_pct,
          auto_downgrade = excluded.auto_downgrade,
          downgrade_to_harness = excluded.downgrade_to_harness,
          downgrade_to_model = excluded.downgrade_to_model,
          updated_at = excluded.updated_at`
      )
      .run(
        policy.scope,
        policy.dailyTokenLimit,
        policy.dailyUsdLimit,
        policy.warnThresholdPct,
        policy.autoDowngrade ? 1 : 0,
        policy.downgradeToHarness,
        policy.downgradeToModel,
        Date.now()
      );
    return this.listBudgetPolicies().find((b) => b.scope === policy.scope)!;
  }

  // ---- MCP Servers ----
  listMcpServers(): McpServerEntry[] {
    const rows = this.db
      .prepare("SELECT * FROM mcp_servers ORDER BY created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map(this.mapMcp);
  }

  upsertMcpServer(input: Omit<McpServerEntry, "id" | "createdAt" | "syncedAt"> & { id?: string }): McpServerEntry {
    const existing = this.db
      .prepare("SELECT id FROM mcp_servers WHERE name = ?")
      .get(input.name) as { id: string } | undefined;
    const id = existing?.id ?? input.id ?? newId("mcp");
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO mcp_servers (
          id, name, transport, command, args_json, url, env_keys_json,
          enabled_claude, enabled_hermes, enabled_agy, enabled_codex, description, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          transport = excluded.transport,
          command = excluded.command,
          args_json = excluded.args_json,
          url = excluded.url,
          env_keys_json = excluded.env_keys_json,
          enabled_claude = excluded.enabled_claude,
          enabled_hermes = excluded.enabled_hermes,
          enabled_agy = excluded.enabled_agy,
          enabled_codex = excluded.enabled_codex,
          description = excluded.description`
      )
      .run(
        id,
        input.name.trim(),
        input.transport,
        input.command ?? null,
        JSON.stringify(input.args ?? []),
        input.url ?? null,
        JSON.stringify(input.envKeys ?? []),
        input.enabledClaude ? 1 : 0,
        input.enabledHermes ? 1 : 0,
        input.enabledAgy ? 1 : 0,
        input.enabledCodex !== false ? 1 : 0,
        input.description ?? "",
        now
      );
    return this.listMcpServers().find((m) => m.name === input.name.trim())!;
  }

  markMcpSynced(id: string): void {
    this.db.prepare("UPDATE mcp_servers SET synced_at = ? WHERE id = ?").run(Date.now(), id);
  }

  deleteMcpServer(id: string): boolean {
    const res = this.db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private mapMcp(row: Record<string, unknown>): McpServerEntry {
    return {
      id: String(row.id),
      name: String(row.name),
      transport: row.transport as McpServerEntry["transport"],
      command: row.command ? String(row.command) : null,
      args: safeJsonParse<string[]>(row.args_json as string, []),
      url: row.url ? String(row.url) : null,
      envKeys: safeJsonParse<string[]>(row.env_keys_json as string, []),
      enabledClaude: Boolean(row.enabled_claude),
      enabledHermes: Boolean(row.enabled_hermes),
      enabledAgy: Boolean(row.enabled_agy),
      enabledCodex: row.enabled_codex === undefined ? true : Boolean(row.enabled_codex),
      description: String(row.description ?? ""),
      syncedAt: row.synced_at ? Number(row.synced_at) : null,
      createdAt: Number(row.created_at),
    };
  }

  // ---- Shared Memory (Cross-Agent Bus & MCP Bridge) ----
  listSharedMemory(projectId?: string | null, limit = 50): SharedMemoryEntry[] {
    const rows = projectId
      ? (this.db
          .prepare(
            "SELECT * FROM shared_memory WHERE project_id = ? OR project_id IS NULL ORDER BY updated_at DESC LIMIT ?"
          )
          .all(projectId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM shared_memory ORDER BY updated_at DESC LIMIT ?")
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : null,
      threadId: r.thread_id ? String(r.thread_id) : null,
      key: String(r.key),
      value: String(r.value),
      sourceHarness: r.source_harness as SharedMemoryEntry["sourceHarness"],
      tags: safeJsonParse<string[]>(r.tags_json as string, []),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  saveSharedMemory(input: {
    projectId?: string | null;
    threadId?: string | null;
    key: string;
    value: string;
    sourceHarness?: HarnessId | "user";
    tags?: string[];
  }): SharedMemoryEntry {
    const now = Date.now();
    const existing = this.db
      .prepare(
        "SELECT id FROM shared_memory WHERE COALESCE(project_id, '') = COALESCE(?, '') AND key = ?"
      )
      .get(input.projectId ?? null, input.key) as { id: string } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE shared_memory SET value = ?, source_harness = ?, tags_json = ?, thread_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.value,
          input.sourceHarness ?? "user",
          JSON.stringify(input.tags ?? []),
          input.threadId ?? null,
          now,
          existing.id
        );
      return this.listSharedMemory(input.projectId, 200).find((m) => m.id === existing.id)!;
    }

    const id = newId("mem");
    this.db
      .prepare(
        `INSERT INTO shared_memory (id, project_id, thread_id, key, value, source_harness, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId ?? null,
        input.threadId ?? null,
        input.key,
        input.value,
        input.sourceHarness ?? "user",
        JSON.stringify(input.tags ?? []),
        now,
        now
      );
    return this.listSharedMemory(input.projectId, 200).find((m) => m.id === id)!;
  }

  deleteSharedMemory(id: string): boolean {
    const res = this.db.prepare("DELETE FROM shared_memory WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ---- App Settings ----
  private sanitizeAppSettings(raw: Partial<AppSettings>, base: AppSettings): AppSettings {
    const validLang = new Set(["en", "ko"]);
    const validMode = new Set(["dark", "light", "system"]);
    const validRamp = new Set(["graphite", "warm", "ink"]);
    const validAccent = new Set(["emerald", "cobalt", "amber", "mono"]);
    const validDensity = new Set(["compact", "default", "comfortable"]);
    const validFont = new Set(["sm", "md", "lg"]);
    const validHarness = new Set(["auto", "hermes", "agy", "claude", "codex"]);
    const validPerm = new Set(["default", "acceptEdits", "plan", "auto", "bypass"]);
    const validEffort = new Set(["low", "medium", "high", "xhigh", "max"]);
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

    const renewalRaw = Number(raw.defaultRenewalMinutes);
    const defaultRenewalMinutes = Number.isFinite(renewalRaw)
      ? Math.round(Math.max(15, Math.min(1440, renewalRaw)))
      : base.defaultRenewalMinutes;

    return {
      language:
        typeof raw.language === "string" && validLang.has(raw.language)
          ? (raw.language as AppSettings["language"])
          : base.language,
      themeMode:
        typeof raw.themeMode === "string" && validMode.has(raw.themeMode)
          ? (raw.themeMode as AppSettings["themeMode"])
          : base.themeMode,
      themeRamp:
        typeof raw.themeRamp === "string" && validRamp.has(raw.themeRamp)
          ? (raw.themeRamp as AppSettings["themeRamp"])
          : base.themeRamp,
      themeAccent:
        typeof raw.themeAccent === "string" && validAccent.has(raw.themeAccent)
          ? (raw.themeAccent as AppSettings["themeAccent"])
          : base.themeAccent,
      density:
        typeof raw.density === "string" && validDensity.has(raw.density)
          ? (raw.density as AppSettings["density"])
          : base.density,
      fontScale:
        typeof raw.fontScale === "string" && validFont.has(raw.fontScale)
          ? (raw.fontScale as AppSettings["fontScale"])
          : base.fontScale,
      useCommas: typeof raw.useCommas === "boolean" ? raw.useCommas : base.useCommas,
      checkForUpdates:
        typeof raw.checkForUpdates === "boolean" ? raw.checkForUpdates : base.checkForUpdates,
      compactTokens:
        typeof raw.compactTokens === "boolean" ? raw.compactTokens : base.compactTokens,
      defaultHarness:
        typeof raw.defaultHarness === "string" && validHarness.has(raw.defaultHarness)
          ? (raw.defaultHarness as AppSettings["defaultHarness"])
          : base.defaultHarness,
      defaultPermissionMode:
        typeof raw.defaultPermissionMode === "string" && validPerm.has(raw.defaultPermissionMode)
          ? (raw.defaultPermissionMode as AppSettings["defaultPermissionMode"])
          : base.defaultPermissionMode,
      defaultEffort:
        typeof raw.defaultEffort === "string" && validEffort.has(raw.defaultEffort)
          ? (raw.defaultEffort as AppSettings["defaultEffort"])
          : base.defaultEffort,
      autoCompressHandoffWithHermes:
        typeof raw.autoCompressHandoffWithHermes === "boolean"
          ? raw.autoCompressHandoffWithHermes
          : base.autoCompressHandoffWithHermes,
      defaultRenewalMinutes,
      defaultActiveStart:
        typeof raw.defaultActiveStart === "string" && hhmm.test(raw.defaultActiveStart.trim())
          ? raw.defaultActiveStart.trim()
          : base.defaultActiveStart,
      defaultActiveEnd:
        typeof raw.defaultActiveEnd === "string" && hhmm.test(raw.defaultActiveEnd.trim())
          ? raw.defaultActiveEnd.trim()
          : base.defaultActiveEnd,
    };
  }

  getAppSettings(): AppSettings {
    const defaults: AppSettings = {
      language: "en",
      themeMode: "dark",
      themeRamp: "graphite",
      themeAccent: "emerald",
      density: "default",
      fontScale: "md",
      useCommas: true,
      compactTokens: true,
      defaultHarness: "auto",
      defaultPermissionMode: "acceptEdits",
      defaultEffort: "medium",
      autoCompressHandoffWithHermes: true,
      defaultRenewalMinutes: 302,
      defaultActiveStart: "07:00",
      defaultActiveEnd: "23:00",
      checkForUpdates: true,
    };
    const row = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'ui_settings'")
      .get() as { value_json: string } | undefined;
    if (!row) return defaults;
    return this.sanitizeAppSettings(
      safeJsonParse<Partial<AppSettings>>(row.value_json, {}),
      defaults
    );
  }

  updateAppSettings(patch: Partial<AppSettings>): AppSettings {
    const next = this.sanitizeAppSettings(patch ?? {}, this.getAppSettings());
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('ui_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(next), Date.now());
    return next;
  }

  resetAppSettings(): AppSettings {
    this.db.prepare("DELETE FROM app_settings WHERE key = 'ui_settings'").run();
    return this.getAppSettings();
  }

  // ---- Quota Limits (5-hour & Weekly Token Caps for Local Estimation) ----
  private sanitizeQuotaLimits(
    raw: Partial<QuotaLimitsConfig>,
    base: QuotaLimitsConfig
  ): QuotaLimitsConfig {
    const validClaudePlan = new Set(["pro", "max5x", "max20x", "custom"]);
    const validCodexPlan = new Set(["plus", "pro", "custom"]);
    const clampCap = (v: unknown, fb: number) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 10_000 ? Math.round(Math.min(n, 100_000_000_000)) : fb;
    };
    return {
      claudePlan:
        typeof raw.claudePlan === "string" && validClaudePlan.has(raw.claudePlan)
          ? (raw.claudePlan as QuotaLimitsConfig["claudePlan"])
          : base.claudePlan,
      claudeFiveHourTokens: clampCap(raw.claudeFiveHourTokens, base.claudeFiveHourTokens),
      claudeWeeklyTokens: clampCap(raw.claudeWeeklyTokens, base.claudeWeeklyTokens),
      codexPlan:
        typeof raw.codexPlan === "string" && validCodexPlan.has(raw.codexPlan)
          ? (raw.codexPlan as QuotaLimitsConfig["codexPlan"])
          : base.codexPlan,
      codexFiveHourTokens: clampCap(raw.codexFiveHourTokens, base.codexFiveHourTokens),
      codexWeeklyTokens: clampCap(raw.codexWeeklyTokens, base.codexWeeklyTokens),
    };
  }

  getQuotaLimits(): QuotaLimitsConfig {
    const defaults: QuotaLimitsConfig = {
      claudePlan: "max20x",
      claudeFiveHourTokens: 100_000_000,
      claudeWeeklyTokens: 500_000_000,
      codexPlan: "plus",
      codexFiveHourTokens: 15_000_000,
      codexWeeklyTokens: 120_000_000,
    };
    const row = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'quota_limits'")
      .get() as { value_json: string } | undefined;
    if (!row) return defaults;
    return this.sanitizeQuotaLimits(
      safeJsonParse<Partial<QuotaLimitsConfig>>(row.value_json, {}),
      defaults
    );
  }

  updateQuotaLimits(patch: Partial<QuotaLimitsConfig>): QuotaLimitsConfig {
    const next = this.sanitizeQuotaLimits(patch ?? {}, this.getQuotaLimits());
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('quota_limits', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(next), Date.now());
    return next;
  }

  // ---- Shared Skills (Built-in + Community + Custom, Cross-Harness) ----
  listSharedSkills(projectId?: string): SharedSkill[] {
    const rows = this.db
      .prepare("SELECT * FROM shared_skills ORDER BY built_in DESC, created_at ASC")
      .all() as Record<string, unknown>[];

    const stateMap = new Map<string, { enabled: boolean; mode: string | null }>();
    if (projectId) {
      const states = this.db
        .prepare("SELECT skill_id, enabled, mode FROM project_skill_states WHERE project_id = ?")
        .all(projectId) as Array<{ skill_id: string; enabled: number; mode: string | null }>;
      for (const st of states) {
        stateMap.set(st.skill_id, { enabled: Boolean(st.enabled), mode: st.mode ?? null });
      }
    }

    return rows.map((row) => {
      const base = this.mapSharedSkill(row);
      const st = stateMap.get(base.id);
      if (projectId) {
        return {
          ...base,
          enabledForProject: st ? st.enabled : base.enabledGlobal,
          projectMode: st?.mode ?? base.activeMode,
        };
      }
      return base;
    });
  }

  getSharedSkill(idOrSlug: string): SharedSkill | null {
    const row = this.db
      .prepare("SELECT * FROM shared_skills WHERE id = ? OR slug = ?")
      .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;
    return row ? this.mapSharedSkill(row) : null;
  }

  upsertSharedSkill(input: {
    id?: string;
    slug: string;
    name: string;
    slashCommand?: string;
    category?: SkillCategory;
    description?: string;
    inspiration?: string;
    sourceUrl?: string;
    modes?: string[];
    activeMode?: string;
    instructions: string;
    enabledGlobal?: boolean;
    builtIn?: boolean;
    harnesses?: HarnessId[];
  }): SharedSkill {
    const slug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-|-$/g, "");
    const existing = this.getSharedSkill(slug);
    const id = existing?.id ?? input.id ?? newId("skill");
    const now = Date.now();
    const modes = input.modes && input.modes.length > 0 ? input.modes : ["default"];
    const activeMode = input.activeMode || modes[0] || "default";
    const harnesses: HarnessId[] =
      input.harnesses && input.harnesses.length > 0
        ? input.harnesses
        : ["claude", "hermes", "agy", "codex"];

    this.db
      .prepare(
        `INSERT INTO shared_skills (
          id, slug, name, slash_command, category, description, inspiration, source_url,
          modes_json, active_mode, instructions, enabled_global, built_in, harnesses_json,
          synced_targets_json, last_synced_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(slug) DO UPDATE SET
          name = excluded.name,
          slash_command = excluded.slash_command,
          category = excluded.category,
          description = excluded.description,
          inspiration = excluded.inspiration,
          source_url = excluded.source_url,
          modes_json = excluded.modes_json,
          active_mode = excluded.active_mode,
          instructions = excluded.instructions,
          enabled_global = excluded.enabled_global,
          harnesses_json = excluded.harnesses_json,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        slug,
        input.name.trim(),
        input.slashCommand || `/${slug}`,
        input.category ?? "custom",
        input.description ?? "",
        input.inspiration ?? null,
        input.sourceUrl ?? null,
        JSON.stringify(modes),
        activeMode,
        input.instructions,
        input.enabledGlobal ? 1 : 0,
        input.builtIn ? 1 : 0,
        JSON.stringify(harnesses),
        JSON.stringify(existing?.syncedTargets ?? []),
        existing?.lastSyncedAt ?? null,
        existing?.createdAt ?? now,
        now
      );
    return this.getSharedSkill(slug)!;
  }

  updateSharedSkill(
    id: string,
    patch: Partial<{
      name: string;
      slashCommand: string;
      category: SkillCategory;
      description: string;
      modes: string[];
      activeMode: string;
      instructions: string;
      enabledGlobal: boolean;
      harnesses: HarnessId[];
      syncedTargets: string[];
      lastSyncedAt: number | null;
    }>
  ): SharedSkill | null {
    const cur = this.getSharedSkill(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE shared_skills SET
          name = ?, slash_command = ?, category = ?, description = ?, modes_json = ?,
          active_mode = ?, instructions = ?, enabled_global = ?, harnesses_json = ?,
          synced_targets_json = ?, last_synced_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : cur.name,
        patch.slashCommand !== undefined ? patch.slashCommand.trim() : cur.slashCommand,
        patch.category ?? cur.category,
        patch.description !== undefined ? patch.description : cur.description,
        patch.modes ? JSON.stringify(patch.modes) : JSON.stringify(cur.modes),
        patch.activeMode ?? cur.activeMode,
        patch.instructions !== undefined ? patch.instructions : cur.instructions,
        patch.enabledGlobal !== undefined
          ? patch.enabledGlobal
            ? 1
            : 0
          : cur.enabledGlobal
            ? 1
            : 0,
        patch.harnesses ? JSON.stringify(patch.harnesses) : JSON.stringify(cur.harnesses),
        patch.syncedTargets
          ? JSON.stringify(patch.syncedTargets)
          : JSON.stringify(cur.syncedTargets),
        patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : cur.lastSyncedAt,
        Date.now(),
        cur.id
      );
    return this.getSharedSkill(cur.id);
  }

  setProjectSkillState(
    projectId: string,
    skillId: string,
    enabled: boolean,
    mode?: string | null
  ): void {
    const cur = this.db
      .prepare("SELECT mode FROM project_skill_states WHERE project_id = ? AND skill_id = ?")
      .get(projectId, skillId) as { mode: string | null } | undefined;
    this.db
      .prepare(
        `INSERT INTO project_skill_states (project_id, skill_id, enabled, mode, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, skill_id) DO UPDATE SET
           enabled = excluded.enabled,
           mode = excluded.mode,
           updated_at = excluded.updated_at`
      )
      .run(projectId, skillId, enabled ? 1 : 0, mode !== undefined ? mode : cur?.mode ?? null, Date.now());
  }

  deleteSharedSkill(id: string): boolean {
    const res = this.db
      .prepare("DELETE FROM shared_skills WHERE id = ? AND built_in = 0")
      .run(id);
    return Number(res.changes) > 0;
  }

  private mapSharedSkill(row: Record<string, unknown>): SharedSkill {
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      slashCommand: String(row.slash_command ?? ""),
      category: (row.category as SkillCategory) ?? "custom",
      description: String(row.description ?? ""),
      inspiration: row.inspiration ? String(row.inspiration) : undefined,
      sourceUrl: row.source_url ? String(row.source_url) : undefined,
      modes: safeJsonParse<string[]>(row.modes_json as string, ["default"]),
      activeMode: String(row.active_mode ?? "default"),
      instructions: String(row.instructions ?? ""),
      enabledGlobal: Boolean(row.enabled_global),
      builtIn: Boolean(row.built_in),
      harnesses: safeJsonParse<HarnessId[]>(row.harnesses_json as string, [
        "claude",
        "hermes",
        "agy",
        "codex",
      ]),
      syncedTargets: safeJsonParse<string[]>(row.synced_targets_json as string, []),
      lastSyncedAt: row.last_synced_at ? Number(row.last_synced_at) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Compounding Project Knowledge Journal ----
  createKnowledgeEntry(input: {
    projectId: string;
    projectName?: string;
    threadId?: string | null;
    threadTitle?: string | null;
    runId?: string | null;
    taskId?: string | null;
    messageId?: string | null;
    harness: HarnessId;
    agentRole?: string;
    model: string;
    purpose?: TaskPurpose;
    outcome?: KnowledgeOutcome;
    title: string;
    attempted: string;
    problem: string;
    resolution: string;
    whyAndTransfer: string;
    tags?: string[];
    filesTouched?: string[];
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    durationMs?: number;
    pinned?: boolean;
    sharedGlobal?: boolean;
    autoCaptured?: boolean;
    extractionMode?: KnowledgeExtractionMode;
    createdAt?: number;
  }): KnowledgeEntry {
    const now = input.createdAt ?? Date.now();
    const id = newId("kn");
    const projectName =
      input.projectName ?? this.getProject(input.projectId)?.name ?? input.projectId;
    const threadTitle =
      input.threadTitle !== undefined
        ? input.threadTitle
        : input.threadId
          ? this.getThread(input.threadId)?.title ?? null
          : null;

    this.db
      .prepare(
        `INSERT INTO knowledge_entries (
          id, project_id, project_name, thread_id, thread_title, run_id, task_id, message_id,
          harness, agent_role, model, purpose, outcome, title,
          attempted, problem, resolution, why_and_transfer,
          tags_json, files_touched_json,
          input_tokens, output_tokens, cost_usd, duration_ms,
          pinned, shared_global, auto_captured, extraction_mode, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        projectName,
        input.threadId ?? null,
        threadTitle,
        input.runId ?? null,
        input.taskId ?? null,
        input.messageId ?? null,
        input.harness,
        input.agentRole?.trim() || "메인 스레드",
        input.model.trim() || "default",
        input.purpose ?? "code",
        input.outcome ?? "resolved",
        input.title.trim() || "작업 지식 기록",
        input.attempted.trim(),
        input.problem.trim(),
        input.resolution.trim(),
        input.whyAndTransfer.trim(),
        JSON.stringify(Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean)))),
        JSON.stringify(
          Array.from(new Set((input.filesTouched ?? []).map((f) => f.trim()).filter(Boolean)))
        ),
        Math.max(0, Math.round(input.inputTokens ?? 0)),
        Math.max(0, Math.round(input.outputTokens ?? 0)),
        Number((input.costUsd ?? 0).toFixed(6)),
        Math.max(0, Math.round(input.durationMs ?? 0)),
        input.pinned ? 1 : 0,
        input.sharedGlobal ? 1 : 0,
        input.autoCaptured === false ? 0 : 1,
        input.extractionMode ?? "deterministic",
        now,
        now
      );
    return this.getKnowledgeEntry(id)!;
  }

  getKnowledgeEntry(id: string): KnowledgeEntry | null {
    const row = this.db.prepare("SELECT * FROM knowledge_entries WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapKnowledgeEntry(row) : null;
  }

  hasKnowledgeForRun(runId: string): boolean {
    const row = this.db
      .prepare("SELECT id FROM knowledge_entries WHERE run_id = ? LIMIT 1")
      .get(runId) as { id: string } | undefined;
    return Boolean(row);
  }

  listKnowledgeEntries(filters?: {
    projectId?: string;
    scope?: "project" | "project_plus_global" | "all";
    harness?: HarnessId;
    model?: string;
    outcome?: KnowledgeOutcome;
    query?: string;
    sinceMs?: number;
    untilMs?: number;
    pinnedOnly?: boolean;
    sort?: "newest" | "oldest" | "pinned";
    limit?: number;
  }): KnowledgeEntry[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    const scope = filters?.scope ?? (filters?.projectId ? "project_plus_global" : "all");
    if (filters?.projectId && scope === "project") {
      where.push("project_id = ?");
      params.push(filters.projectId);
    } else if (filters?.projectId && scope === "project_plus_global") {
      where.push("(project_id = ? OR shared_global = 1)");
      params.push(filters.projectId);
    }

    if (filters?.harness) {
      where.push("harness = ?");
      params.push(filters.harness);
    }
    if (filters?.model) {
      where.push("model = ?");
      params.push(filters.model);
    }
    if (filters?.outcome) {
      where.push("outcome = ?");
      params.push(filters.outcome);
    }
    if (filters?.pinnedOnly) {
      where.push("pinned = 1");
    }
    if (filters?.sinceMs && filters.sinceMs > 0) {
      where.push("created_at >= ?");
      params.push(filters.sinceMs);
    }
    if (filters?.untilMs && filters.untilMs > 0) {
      where.push("created_at <= ?");
      params.push(filters.untilMs);
    }
    if (filters?.query && filters.query.trim()) {
      const q = `%${filters.query.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(title) LIKE ? OR LOWER(attempted) LIKE ? OR LOWER(problem) LIKE ? OR LOWER(resolution) LIKE ? OR LOWER(why_and_transfer) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(files_touched_json) LIKE ? OR LOWER(model) LIKE ? OR LOWER(agent_role) LIKE ?)`
      );
      for (let i = 0; i < 9; i++) params.push(q);
    }

    const orderBy =
      filters?.sort === "oldest"
        ? "created_at ASC"
        : filters?.sort === "pinned"
          ? "pinned DESC, created_at DESC"
          : "created_at DESC";

    const limit = Math.min(500, Math.max(1, filters?.limit ?? 200));
    const sql = `SELECT * FROM knowledge_entries${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${orderBy} LIMIT ?`;
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.mapKnowledgeEntry(r));
  }

  getKnowledgeStats(projectId?: string, scope: "project" | "project_plus_global" | "all" = "project_plus_global"): KnowledgeStats {
    const entries = this.listKnowledgeEntries({ projectId, scope, limit: 500 });
    const byOutcome: Record<KnowledgeOutcome, number> = {
      resolved: 0,
      failed: 0,
      partial: 0,
      insight: 0,
    };
    const byHarness: Record<HarnessId, number> = {
      hermes: 0,
      agy: 0,
      claude: 0,
      codex: 0,
    };
    const modelMap = new Map<string, { harness: HarnessId; model: string; count: number }>();
    let projectCount = 0;
    let globalSharedCount = 0;
    let pinnedCount = 0;
    let latestRecordedAt: number | null = null;

    for (const e of entries) {
      byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;
      byHarness[e.harness] = (byHarness[e.harness] ?? 0) + 1;
      const mKey = `${e.harness}::${e.model}`;
      const existing = modelMap.get(mKey);
      if (existing) existing.count += 1;
      else modelMap.set(mKey, { harness: e.harness, model: e.model, count: 1 });

      if (!projectId || e.projectId === projectId) projectCount += 1;
      if (e.sharedGlobal) globalSharedCount += 1;
      if (e.pinned) pinnedCount += 1;
      if (latestRecordedAt === null || e.createdAt > latestRecordedAt) {
        latestRecordedAt = e.createdAt;
      }
    }

    const byModel = Array.from(modelMap.values()).sort((a, b) => b.count - a.count);

    return {
      total: entries.length,
      projectCount,
      globalSharedCount,
      pinnedCount,
      byOutcome,
      byHarness,
      byModel,
      latestRecordedAt,
    };
  }

  updateKnowledgeEntry(
    id: string,
    patch: Partial<{
      title: string;
      outcome: KnowledgeOutcome;
      attempted: string;
      problem: string;
      resolution: string;
      whyAndTransfer: string;
      tags: string[];
      filesTouched: string[];
      pinned: boolean;
      sharedGlobal: boolean;
      extractionMode: KnowledgeExtractionMode;
    }>
  ): KnowledgeEntry | null {
    const cur = this.getKnowledgeEntry(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE knowledge_entries SET
          title = ?, outcome = ?, attempted = ?, problem = ?, resolution = ?, why_and_transfer = ?,
          tags_json = ?, files_touched_json = ?, pinned = ?, shared_global = ?, extraction_mode = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.title !== undefined ? patch.title.trim() : cur.title,
        patch.outcome ?? cur.outcome,
        patch.attempted !== undefined ? patch.attempted.trim() : cur.attempted,
        patch.problem !== undefined ? patch.problem.trim() : cur.problem,
        patch.resolution !== undefined ? patch.resolution.trim() : cur.resolution,
        patch.whyAndTransfer !== undefined ? patch.whyAndTransfer.trim() : cur.whyAndTransfer,
        patch.tags ? JSON.stringify(patch.tags) : JSON.stringify(cur.tags),
        patch.filesTouched ? JSON.stringify(patch.filesTouched) : JSON.stringify(cur.filesTouched),
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : cur.pinned ? 1 : 0,
        patch.sharedGlobal !== undefined ? (patch.sharedGlobal ? 1 : 0) : cur.sharedGlobal ? 1 : 0,
        patch.extractionMode ?? cur.extractionMode,
        Date.now(),
        cur.id
      );
    return this.getKnowledgeEntry(cur.id);
  }

  deleteKnowledgeEntry(id: string): boolean {
    const res = this.db.prepare("DELETE FROM knowledge_entries WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private mapKnowledgeEntry(row: Record<string, unknown>): KnowledgeEntry {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      projectName: String(row.project_name ?? ""),
      threadId: row.thread_id ? String(row.thread_id) : null,
      threadTitle: row.thread_title ? String(row.thread_title) : null,
      runId: row.run_id ? String(row.run_id) : null,
      taskId: row.task_id ? String(row.task_id) : null,
      messageId: row.message_id ? String(row.message_id) : null,
      harness: (row.harness as HarnessId) ?? "hermes",
      agentRole: String(row.agent_role ?? "메인 스레드"),
      model: String(row.model ?? "default"),
      purpose: (row.purpose as TaskPurpose) ?? "code",
      outcome: (row.outcome as KnowledgeOutcome) ?? "resolved",
      title: String(row.title ?? ""),
      attempted: String(row.attempted ?? ""),
      problem: String(row.problem ?? ""),
      resolution: String(row.resolution ?? ""),
      whyAndTransfer: String(row.why_and_transfer ?? ""),
      tags: safeJsonParse<string[]>(row.tags_json as string, []),
      filesTouched: safeJsonParse<string[]>(row.files_touched_json as string, []),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      pinned: Boolean(row.pinned),
      sharedGlobal: Boolean(row.shared_global),
      autoCaptured: Boolean(row.auto_captured),
      extractionMode: (row.extraction_mode as KnowledgeExtractionMode) ?? "deterministic",
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- Home TODO List & Daily Activity Signals ----
  private sanitizeDueDate(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return trimmed;
  }

  private sanitizeTodoPriority(raw: unknown, fallback: TodoPriority = "medium"): TodoPriority {
    return raw === "low" || raw === "medium" || raw === "high" ? raw : fallback;
  }

  listTodos(filters?: {
    projectId?: string;
    scope?: "project" | "all";
    dueDate?: string;
    completed?: boolean;
  }): TodoItem[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.projectId && filters.scope !== "all") {
      where.push("(project_id = ? OR project_id IS NULL)");
      params.push(filters.projectId);
    }
    if (filters?.dueDate) {
      const validDue = this.sanitizeDueDate(filters.dueDate);
      if (validDue) {
        where.push("due_date = ?");
        params.push(validDue);
      }
    }
    if (filters?.completed !== undefined) {
      where.push("completed = ?");
      params.push(filters.completed ? 1 : 0);
    }

    const sql = `SELECT * FROM todos${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
      ORDER BY completed ASC,
        CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC,
        due_date ASC,
        CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC,
        created_at DESC
      LIMIT 500`;
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.mapTodo(r));
  }

  getTodo(id: string): TodoItem | null {
    const row = this.db.prepare("SELECT * FROM todos WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapTodo(row) : null;
  }

  createTodo(input: {
    projectId?: string | null;
    title: string;
    notes?: string;
    dueDate?: string | null;
    priority?: TodoPriority;
    linkedTaskId?: string | null;
    linkedHarness?: HarnessId | null;
  }): TodoItem {
    const title = String(input.title ?? "").trim().slice(0, 300);
    if (!title) {
      throw new Error("TODO 제목이 필요합니다.");
    }
    const now = Date.now();
    const id = newId("todo");
    const dueDate = this.sanitizeDueDate(input.dueDate);
    const priority = this.sanitizeTodoPriority(input.priority, "medium");
    const notes = String(input.notes ?? "").trim().slice(0, 4000);
    const linkedHarness =
      input.linkedHarness && ["hermes", "agy", "claude", "codex"].includes(input.linkedHarness)
        ? input.linkedHarness
        : null;

    this.db
      .prepare(
        `INSERT INTO todos (
          id, project_id, title, notes, due_date, priority, completed, completed_at,
          linked_task_id, linked_harness, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId ?? null,
        title,
        notes,
        dueDate,
        priority,
        input.linkedTaskId ?? null,
        linkedHarness,
        now,
        now
      );
    return this.getTodo(id)!;
  }

  updateTodo(
    id: string,
    patch: Partial<{
      projectId: string | null;
      title: string;
      notes: string;
      dueDate: string | null;
      priority: TodoPriority;
      completed: boolean;
      linkedTaskId: string | null;
      linkedHarness: HarnessId | null;
    }>
  ): TodoItem | null {
    const cur = this.getTodo(id);
    if (!cur) return null;

    const nextTitle =
      patch.title !== undefined ? String(patch.title).trim().slice(0, 300) || cur.title : cur.title;
    const nextNotes =
      patch.notes !== undefined ? String(patch.notes).trim().slice(0, 4000) : cur.notes;
    const nextDueDate =
      patch.dueDate !== undefined
        ? patch.dueDate === null || patch.dueDate === ""
          ? null
          : this.sanitizeDueDate(patch.dueDate) ?? cur.dueDate
        : cur.dueDate;
    const nextPriority =
      patch.priority !== undefined
        ? this.sanitizeTodoPriority(patch.priority, cur.priority)
        : cur.priority;
    const nextCompleted = patch.completed !== undefined ? Boolean(patch.completed) : cur.completed;
    const nextCompletedAt =
      patch.completed !== undefined
        ? nextCompleted
          ? cur.completedAt ?? Date.now()
          : null
        : cur.completedAt;
    const nextLinkedHarness =
      patch.linkedHarness !== undefined
        ? patch.linkedHarness && ["hermes", "agy", "claude", "codex"].includes(patch.linkedHarness)
          ? patch.linkedHarness
          : null
        : cur.linkedHarness;

    this.db
      .prepare(
        `UPDATE todos SET
          project_id = ?, title = ?, notes = ?, due_date = ?, priority = ?,
          completed = ?, completed_at = ?, linked_task_id = ?, linked_harness = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.projectId !== undefined ? patch.projectId : cur.projectId,
        nextTitle,
        nextNotes,
        nextDueDate,
        nextPriority,
        nextCompleted ? 1 : 0,
        nextCompletedAt,
        patch.linkedTaskId !== undefined ? patch.linkedTaskId : cur.linkedTaskId,
        nextLinkedHarness,
        Date.now(),
        cur.id
      );
    return this.getTodo(cur.id);
  }

  deleteTodo(id: string): boolean {
    const res = this.db.prepare("DELETE FROM todos WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  listCompletedTodoTimestamps(sinceMs: number, projectId?: string): number[] {
    const rows = projectId
      ? (this.db
          .prepare(
            "SELECT completed_at FROM todos WHERE completed = 1 AND completed_at >= ? AND (project_id = ? OR project_id IS NULL)"
          )
          .all(sinceMs, projectId) as Array<{ completed_at: number }>)
      : (this.db
          .prepare("SELECT completed_at FROM todos WHERE completed = 1 AND completed_at >= ?")
          .all(sinceMs) as Array<{ completed_at: number }>);
    return rows.map((r) => Number(r.completed_at)).filter((n) => Number.isFinite(n) && n > 0);
  }

  listKnowledgeTimestamps(sinceMs: number, projectId?: string): number[] {
    const rows = projectId
      ? (this.db
          .prepare("SELECT created_at FROM knowledge_entries WHERE created_at >= ? AND project_id = ?")
          .all(sinceMs, projectId) as Array<{ created_at: number }>)
      : (this.db
          .prepare("SELECT created_at FROM knowledge_entries WHERE created_at >= ?")
          .all(sinceMs) as Array<{ created_at: number }>);
    return rows.map((r) => Number(r.created_at)).filter((n) => Number.isFinite(n) && n > 0);
  }

  listScheduleLogTimestamps(sinceMs: number): number[] {
    const rows = this.db
      .prepare("SELECT executed_at FROM schedule_logs WHERE executed_at >= ?")
      .all(sinceMs) as Array<{ executed_at: number }>;
    return rows.map((r) => Number(r.executed_at)).filter((n) => Number.isFinite(n) && n > 0);
  }

  private mapTodo(row: Record<string, unknown>): TodoItem {
    return {
      id: String(row.id),
      projectId: row.project_id ? String(row.project_id) : null,
      title: String(row.title ?? ""),
      notes: String(row.notes ?? ""),
      dueDate: row.due_date ? String(row.due_date) : null,
      priority: this.sanitizeTodoPriority(row.priority, "medium"),
      completed: Boolean(row.completed),
      completedAt: row.completed_at !== null && row.completed_at !== undefined ? Number(row.completed_at) : null,
      linkedTaskId: row.linked_task_id ? String(row.linked_task_id) : null,
      linkedHarness: row.linked_harness ? (String(row.linked_harness) as HarnessId) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }
}
