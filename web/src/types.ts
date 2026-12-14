export type HarnessId = "hermes" | "agy" | "claude" | "codex";
export type TaskPurpose =
  | "explore"
  | "summarize"
  | "plan"
  | "code"
  | "deep-debug"
  | "review"
  | "monitor";
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypass";
export type TaskStatus = "backlog" | "scheduled" | "running" | "review" | "done" | "failed";

export interface HarnessModelOption {
  id: string;
  label: string;
  group?: string;
  contextLength?: number;
  isDefault?: boolean;
}

export interface HarnessStatus {
  id: HarnessId;
  name: string;
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  activeModel: string | null;
  models: string[];
  modelOptions?: HarnessModelOption[];
  costTier: "free-local" | "quota-pool" | "premium-api";
  strengths: string[];
  installCommand?: string;
  notes: string[];
  quotaSummary?: unknown;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  description: string;
  defaultHarness: HarnessId;
  dailyBudgetUsd: number;
  roleCount?: number;
  pipelineCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectRole {
  id: string;
  projectId: string;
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
  createdAt: number;
  updatedAt: number;
}

export interface SharedContextData {
  goal: string;
  decisions: string[];
  touchedFiles: string[];
  openQuestions: string[];
  compressedSummary: string;
  lastUpdatedBy?: HarnessId | "user";
  lastUpdatedAt?: number;
}

export interface UnifiedThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  subagentRole: string | null;
  mergedIntoParentAt: number | null;
  title: string;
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
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCostUsd: number;
  estimatedSavingsUsd: number;
  status: "idle" | "running" | "error";
  createdAt: number;
  updatedAt: number;
}

export interface ToolCallItem {
  id: string;
  name: string;
  input?: Record<string, unknown> | string;
  output?: string;
  durationMs?: number;
  isError?: boolean;
  status: "running" | "done" | "error";
}

export interface HandoffMetadata {
  fromHarness: HarnessId;
  toHarness: HarnessId;
  fromModel?: string;
  toModel?: string;
  /** "raw": the previous pipeline stage's output passed on as-is (stage compression off). */
  compressor: "hermes-local" | "deterministic" | "raw";
  rawEstimatedTokens: number;
  compressedTokens: number;
  tokensSaved: number;
  packet: string;
  touchedFiles: string[];
}

export interface ThreadMessage {
  id: string;
  threadId: string;
  role: "user" | "assistant" | "handoff" | "system";
  harness: HarnessId | null;
  model: string | null;
  content: string;
  thinking: string | null;
  toolCalls: ToolCallItem[];
  handoffMeta: HandoffMetadata | null;
  /** Structured meaning of a system note, e.g. a CLI usage limit with engines to hand off to. */
  notice?: MessageNotice | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  durationMs: number;
  status: "streaming" | "done" | "error" | "cancelled";
  createdAt: number;
}

export interface MessageNotice {
  kind: "usage_limit";
  /** The engine that hit its limit. */
  harness: HarnessId;
  /** When it resets, in the CLI's own words, if it said. */
  resetsHint?: string;
  /** Installed engines the thread can continue on. */
  targets: HarnessId[];
  /** Set when Auto mode already moved the turn to this engine. */
  autoSwitchedTo?: HarnessId | null;
}

export interface PipelineStage {
  id: string;
  name: string;
  roleId?: string | null;
  roleName?: string | null;
  purpose: TaskPurpose;
  harness: HarnessId;
  model: string;
  effort: EffortLevel;
  promptTemplate: string;
  compressHandoff: boolean;
  onlyIfPreviousMatches?: string;
}

export interface PipelinePreset {
  id: string;
  projectId: string | null;
  name: string;
  description: string;
  stages: PipelineStage[];
  builtIn: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TaskItem {
  id: string;
  projectId: string;
  threadId: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: "low" | "medium" | "high" | "urgent";
  mode: "single" | "pipeline";
  harness: HarnessId;
  model: string;
  purpose: TaskPurpose;
  pipelineId: string | null;
  useWorktree: boolean;
  worktreeBranch: string | null;
  lastRunId: string | null;
  lastOutput: string | null;
  createdAt: number;
  updatedAt: number;
}

export type ScheduleTargetType =
  | "harness"
  | "thread"
  | "native-session"
  | "hermes-platform"
  | "webhook";

export interface ScheduleItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  scheduleType: "cron" | "interval" | "once";
  cronExpr: string | null;
  intervalMinutes: number | null;
  activeWindowStart: string | null;
  activeWindowEnd: string | null;
  runAt: number | null;
  targetType: ScheduleTargetType;
  targetId: string | null;
  mode: "single" | "pipeline";
  harness: HarnessId;
  model: string;
  purpose: TaskPurpose;
  pipelineId: string | null;
  prompt: string;
  minimalTokenMode: boolean;
  isWindowRenewal: boolean;
  enabled: boolean;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastStatus: string | null;
  lastRunId: string | null;
  lastResponse: string | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduleRunLog {
  id: string;
  scheduleId: string;
  scheduleName: string;
  targetType: ScheduleTargetType;
  targetSummary: string;
  harness: HarnessId | null;
  model: string | null;
  status: "done" | "error";
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  responsePreview: string;
  error: string | null;
  durationMs: number;
  executedAt: number;
}

export interface RoutingRule {
  purpose: TaskPurpose;
  label: string;
  description: string;
  primaryHarness: HarnessId;
  primaryModel: string;
  effort: EffortLevel;
  fallbackHarness: HarnessId;
  fallbackModel: string;
  maxBudgetUsd: number;
  autoCompressHandoff: boolean;
  updatedAt: number;
}

export interface BudgetPolicy {
  scope: "global" | HarnessId;
  dailyTokenLimit: number;
  dailyUsdLimit: number;
  warnThresholdPct: number;
  autoDowngrade: boolean;
  downgradeToHarness: HarnessId;
  downgradeToModel: string;
  updatedAt: number;
}

export interface RouteDecision {
  purpose: TaskPurpose;
  harness: HarnessId;
  model: string;
  effort: EffortLevel;
  maxBudgetUsd: number;
  reason: string;
  roleId?: string;
  roleName?: string;
  wasDowngraded: boolean;
  wasFallback: boolean;
  estimatedSavingsPct: number;
}

export interface TelemetryOverview {
  windowDays: number;
  totals: {
    totalTokens: number;
    claudeTokens: number;
    hermesTokens: number;
    agyTokens: number;
    codexTokens: number;
    cacheReadTokens: number;
    cacheHitRatePct: number;
    actualUsd: number;
    claudeOnlyBaselineUsd: number;
    estimatedSavingsUsd: number;
    offloadedTokenSharePct: number;
  };
  today: {
    claudeTokens: number;
    claudeUsd: number;
    hermesTokens: number;
    hermesUsd: number;
    agyTokens: number;
    agyUsd: number;
    codexTokens: number;
    codexUsd: number;
    totalUsd: number;
    savedUsd: number;
  };
  dailySeries: Array<{
    date: string;
    claudeTokens: number;
    hermesTokens: number;
    agyTokens: number;
    codexTokens: number;
    actualUsd: number;
    savedUsd: number;
  }>;
  byModel: Array<{
    harness: HarnessId;
    model: string;
    sessions: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    actualUsd: number;
    savedUsd: number;
  }>;
  sources: {
    claudeJsonlFiles: number;
    claudeSubagentFiles: number;
    hermesDbSessions: number;
    hermesSubSessions: number;
    agyDbConversations: number;
    agySubConversations: number;
    codexJsonlFiles: number;
    orchestratorRuns: number;
    orchestratorSubSessions: number;
  };
}

export interface RunRecord {
  id: string;
  threadId: string | null;
  taskId: string | null;
  scheduleId: string | null;
  projectId: string | null;
  harness: HarnessId;
  model: string;
  purpose: TaskPurpose;
  effort: EffortLevel;
  prompt: string;
  status: "running" | "done" | "error" | "cancelled";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
  costUsd: number;
  baselineCostUsd: number;
  savedUsd: number;
  durationMs: number;
  nativeSessionId: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface NativeSessionSummary {
  id: string;
  harness: HarnessId;
  source: "orchestrator" | "claude-jsonl" | "hermes-db" | "agy-db" | "codex-jsonl";
  title: string;
  cwd: string | null;
  model: string | null;
  messageCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  estimatedCostUsd: number;
  updatedAt: number;
  preview: string;
  isSubSession: boolean;
  parentId: string | null;
  agentRole: string | null;
  subSessionCount: number;
  status?: string;
}

export interface SessionDeliverableFile {
  path: string;
  action: "created" | "modified" | "read" | "artifact";
  count: number;
}

export interface SessionCommandRecord {
  command: string;
  outputPreview?: string;
  isError?: boolean;
}

export interface SessionArtifactItem {
  name: string;
  path: string;
  sizeBytes: number;
  preview: string;
}

export interface SessionInspectTurn {
  id: string;
  role: "user" | "assistant" | "handoff" | "system";
  content: string;
  thinking: string | null;
  toolCalls: ToolCallItem[];
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  timestamp?: number;
}

export interface SessionInspection {
  summary: NativeSessionSummary;
  goal: string;
  finalOutput: string;
  files: SessionDeliverableFile[];
  commands: SessionCommandRecord[];
  artifacts: SessionArtifactItem[];
  toolBreakdown: Array<{ name: string; count: number }>;
  turns: SessionInspectTurn[];
  subSessions: NativeSessionSummary[];
}

export type AppLanguage = "en" | "ko";
export type ThemeMode = "dark" | "light" | "system";
export type ThemeRamp = "graphite" | "warm" | "ink";
export type ThemeAccent = "emerald" | "cobalt" | "amber" | "mono";
export type UiDensity = "compact" | "default" | "comfortable";
export type FontScale = "sm" | "md" | "lg";

export interface AppSettings {
  language: AppLanguage;
  themeMode: ThemeMode;
  themeRamp: ThemeRamp;
  themeAccent: ThemeAccent;
  density: UiDensity;
  fontScale: FontScale;
  useCommas: boolean;
  compactTokens: boolean;
  defaultHarness: HarnessId | "auto";
  defaultPermissionMode: PermissionMode;
  defaultEffort: EffortLevel;
  autoCompressHandoffWithHermes: boolean;
  defaultRenewalMinutes: number;
  defaultActiveStart: string;
  defaultActiveEnd: string;
  /** Ask GitHub for a newer Braid release and show a notice when one exists. */
  checkForUpdates: boolean;
}

export interface QuotaWindowState {
  window: "5h" | "weekly";
  remainingPct: number | null;
  usedTokens: number;
  cacheReadTokens: number;
  limitTokens: number | null;
  remainingTokens: number | null;
  usedUsd: number;
  resetAt: string | null;
  resetLabel: string | null;
}

export interface QuotaPoolSummary {
  id: string;
  harness: HarnessId;
  label: string;
  source: "live-cli" | "local-estimate" | "unlimited-local";
  installed: boolean;
  unlimited?: boolean;
  fiveHour: QuotaWindowState;
  weekly: QuotaWindowState;
  note?: string;
}

export interface QuotaLimitsConfig {
  claudePlan: "pro" | "max5x" | "max20x" | "custom";
  claudeFiveHourTokens: number;
  claudeWeeklyTokens: number;
  codexPlan: "plus" | "pro" | "custom";
  codexFiveHourTokens: number;
  codexWeeklyTokens: number;
}

export interface QuotaSnapshot {
  fetchedAt: number;
  pools: QuotaPoolSummary[];
  limits: QuotaLimitsConfig;
  renewalCount: number;
  nextRenewalAt: number | null;
}

export type SkillCategory =
  | "token-saving"
  | "knowledge-graph"
  | "code-quality"
  | "workflow"
  | "design"
  | "security"
  | "custom";

export interface SharedSkill {
  id: string;
  slug: string;
  name: string;
  slashCommand: string;
  category: SkillCategory;
  description: string;
  inspiration?: string;
  sourceUrl?: string;
  modes: string[];
  activeMode: string;
  instructions: string;
  enabledGlobal: boolean;
  enabledForProject?: boolean;
  projectMode?: string | null;
  builtIn: boolean;
  harnesses: HarnessId[];
  syncedTargets: string[];
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LocalDiscoveredSkill {
  slug: string;
  name: string;
  description: string;
  harness: HarnessId;
  filePath: string;
  alreadyImported: boolean;
}

export interface CodeGraphNode {
  id: string;
  label: string;
  cluster: string;
  ext: string;
  lines: number;
  exports: string[];
  inDegree: number;
  outDegree: number;
}

export interface CodeGraphEdge {
  source: string;
  target: string;
}

export interface CodeGraphCluster {
  name: string;
  fileCount: number;
  totalLines: number;
  topFiles: string[];
}

export interface CodeGraphSnapshot {
  projectId: string;
  projectName: string;
  projectPath: string;
  generatedAt: number;
  stats: {
    fileCount: number;
    edgeCount: number;
    symbolCount: number;
    clusterCount: number;
    estimatedFullRepoTokens: number;
    compactReportTokens: number;
    tokenReductionPct: number;
  };
  hubs: Array<{ id: string; inDegree: number; outDegree: number; exports: string[] }>;
  clusters: CodeGraphCluster[];
  nodes: CodeGraphNode[];
  edges: CodeGraphEdge[];
  reportMarkdown: string;
  outputDir: string;
}

export interface FeatureMapEntry {
  id: string;
  name: string;
  shortcut?: string;
  entryComponent: string;
  relatedComponents: string[];
  apiEndpoints: string[];
  coreServices: string[];
  keyStates: string[];
}

export interface FeatureMapPathCheck {
  featureId: string;
  featureName: string;
  role: "entry" | "component" | "service";
  path: string;
  exists: boolean;
}

export interface FeatureMapReport {
  projectPath: string;
  yamlPath: string;
  markdownPath: string;
  exists: boolean;
  markdownExists: boolean;
  appName: string;
  description: string;
  features: FeatureMapEntry[];
  totalPathsChecked: number;
  verifiedPaths: number;
  missingPaths: FeatureMapPathCheck[];
  passed: boolean;
  cliCommands: Array<{ command: string; description: string }>;
}

export interface FormalInvariantStatus {
  name: string;
  description: string;
  passed: boolean;
}

export interface FormalModelCheckResult {
  id: string;
  name: string;
  targetFile: string;
  tlaModule: string;
  statesExplored: number;
  transitionsChecked: number;
  deadlocksFound: number;
  passed: boolean;
  durationMs: number;
  invariants: FormalInvariantStatus[];
  counterexample: string[] | null;
}

export interface MathInvariantProof {
  id: string;
  theorem: string;
  description: string;
  casesChecked: number;
  passed: boolean;
}

export interface StateMachineNode {
  id: string;
  label: string;
  sublabel: string;
  x: number;
  y: number;
  kind: "initial" | "normal" | "active" | "error" | "terminal";
}

export interface StateMachineEdge {
  from: string;
  to: string;
  label: string;
}

export interface StateMachineDiagram {
  id: string;
  title: string;
  description: string;
  sourceFile: string;
  nodes: StateMachineNode[];
  edges: StateMachineEdge[];
  mermaid: string;
}

export interface FormalVerificationReport {
  generatedAt: number;
  durationMs: number;
  specPath: string;
  cfgPath: string;
  specExists: boolean;
  specSource: string;
  passed: boolean;
  totalStatesExplored: number;
  totalTransitionsChecked: number;
  totalDeadlocks: number;
  models: FormalModelCheckResult[];
  mathProofs: MathInvariantProof[];
  stateMachines: StateMachineDiagram[];
}

export interface VerificationEvidenceCheck {
  id: string;
  stage: 1 | 2 | 3 | 4;
  name: string;
  command: string;
  passed: boolean;
  durationMs: number;
  summary: string;
}

export interface VerificationEvidenceBundle {
  generatedAt: number;
  projectPath: string;
  overallPassed: boolean;
  totalDurationMs: number;
  evidenceDir: string;
  reportPath: string;
  checks: VerificationEvidenceCheck[];
}

export interface TrustPyramidStageSummary {
  stage: 1 | 2 | 3 | 4;
  title: string;
  subtitle: string;
  passed: boolean;
  metricLabel: string;
}

export interface TrustPyramidSnapshot {
  projectId: string;
  projectName: string;
  projectPath: string;
  generatedAt: number;
  overallPassed: boolean;
  scorePct: number;
  stages: TrustPyramidStageSummary[];
  archLint: {
    projectPath: string;
    scannedFiles: number;
    passed: boolean;
    errorCount: number;
    warnCount: number;
    durationMs: number;
    rules: Array<{
      id: string;
      category: "boundary" | "escape-hatch" | "type-safety" | "security" | "ui-theme";
      title: string;
      violations: number;
      passed: boolean;
    }>;
    violations: Array<{
      ruleId: string;
      severity: "error" | "warn";
      file: string;
      line: number;
      message: string;
      remediation: string;
    }>;
  };
  featureMap: FeatureMapReport;
  evidence: VerificationEvidenceBundle | null;
  formal: FormalVerificationReport;
}

export interface McpServerEntry {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string | null;
  args: string[];
  url: string | null;
  envKeys: string[];
  enabledClaude: boolean;
  enabledHermes: boolean;
  enabledAgy: boolean;
  enabledCodex: boolean;
  description: string;
  syncedAt: number | null;
  createdAt: number;
}

export interface GitProjectSnapshot {
  isGitRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  changedFiles: Array<{ status: string; file: string }>;
  diffStat: string;
  diffPreview: string;
  worktrees: Array<{ path: string; branch: string; head: string }>;
  instructionFiles: Array<{ name: string; path: string; sizeBytes: number; preview: string }>;
}

export type KnowledgeOutcome = "resolved" | "failed" | "partial" | "insight";

export type KnowledgeExtractionMode =
  | "agent-structured"
  | "hermes-distilled"
  | "deterministic"
  | "manual";

export interface KnowledgeEntry {
  id: string;
  projectId: string;
  projectName: string;
  threadId: string | null;
  threadTitle: string | null;
  runId: string | null;
  taskId: string | null;
  messageId: string | null;
  harness: HarnessId;
  agentRole: string;
  model: string;
  purpose: TaskPurpose;
  outcome: KnowledgeOutcome;
  title: string;
  attempted: string;
  problem: string;
  resolution: string;
  whyAndTransfer: string;
  tags: string[];
  filesTouched: string[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  pinned: boolean;
  sharedGlobal: boolean;
  autoCaptured: boolean;
  extractionMode: KnowledgeExtractionMode;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeStats {
  total: number;
  projectCount: number;
  globalSharedCount: number;
  pinnedCount: number;
  byOutcome: Record<KnowledgeOutcome, number>;
  byHarness: Record<HarnessId, number>;
  byModel: Array<{ harness: HarnessId; model: string; count: number }>;
  latestRecordedAt: number | null;
}

export interface KnowledgeListResponse {
  entries: KnowledgeEntry[];
  stats: KnowledgeStats;
  ledgerPath: string | null;
}

export interface FilePreviewResponse {
  path: string;
  displayPath: string;
  name: string;
  ext: string;
  language: string;
  sizeBytes: number;
  lineCount: number;
  modifiedAt: number;
  truncated: boolean;
  isBinary: boolean;
  content: string;
}

export type TodoPriority = "low" | "medium" | "high";

export interface TodoItem {
  id: string;
  projectId: string | null;
  title: string;
  notes: string;
  dueDate: string | null;
  priority: TodoPriority;
  completed: boolean;
  completedAt: number | null;
  linkedTaskId: string | null;
  linkedHarness: HarnessId | null;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityHeatmapDay {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
  sessionsCount: number;
  runsCount: number;
  todosCompleted: number;
  knowledgeCount: number;
  scheduleRuns: number;
  totalTokens: number;
  savedUsd: number;
  byHarness: Record<HarnessId, number>;
}

export interface ActivityHeatmapResponse {
  days: number;
  startDate: string;
  endDate: string;
  totalContributions: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  totalTokens: number;
  totalSavedUsd: number;
  maxDayCount: number;
  entries: ActivityHeatmapDay[];
}

export interface StreamEvent {
  type:
    | "connected"
    | "init"
    | "thinking_delta"
    | "text_delta"
    | "tool_use"
    | "tool_result"
    | "handoff"
    | "pipeline_stage"
    | "system_note"
    | "knowledge_recorded"
    | "usage"
    | "result"
    | "error";
  threadId?: string;
  messageId?: string;
  runId?: string;
  harness?: HarnessId;
  model?: string;
  nativeSessionId?: string;
  text?: string;
  toolCall?: ToolCallItem;
  handoff?: HandoffMetadata;
  knowledgeEntry?: KnowledgeEntry;
  stageIndex?: number;
  stageTotal?: number;
  stageName?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    thinkingTokens?: number;
    costUsd?: number;
  };
  durationMs?: number;
  error?: string;
  timestamp: number;
}
