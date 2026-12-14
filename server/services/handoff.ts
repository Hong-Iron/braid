import type { OrchestratorDB } from "../db.js";
import type { AdapterRegistry } from "../adapters/index.js";
import type { HandoffMetadata, HarnessId, SharedContextData, ThreadMessage } from "../types.js";
import { estimateTextTokens } from "./router.js";
import { inspectProjectGit } from "./git.js";

/**
 * Zero-Waste Cross-Harness Handoff Compressor.
 *
 * When a conversation switches from Harness A -> Harness B (e.g. Hermes -> Claude,
 * or Claude -> AGY, or inside a multi-stage pipeline), we NEVER dump raw 30k+ token
 * transcripts into the target model. Instead we synthesize a compact 400-1200 token
 * Structured Handoff Packet, optionally using Hermes local LLM ($0) for semantic
 * distillation with instant deterministic fallback.
 */
const GOAL_CHARS = 4_000;
const LAST_REPLY_CHARS = 12_000;
const DIFF_CHARS = 6_000;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…(truncated, ${text.length - max} more characters)` : text;
}

function findLastReply(messages: ThreadMessage[]): ThreadMessage | undefined {
  return [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim().length > 0);
}

function lastReplySection(messages: ThreadMessage[]): string {
  const m = findLastReply(messages);
  return m
    ? `\n### Last Reply from ${m.harness ?? "the previous agent"} (full)\n${clip(m.content.trim(), LAST_REPLY_CHARS)}`
    : "";
}

export class HandoffService {
  constructor(
    private readonly db: OrchestratorDB,
    private readonly adapters: AdapterRegistry
  ) {}

  async buildHandoffPacket(params: {
    threadId: string;
    projectPath: string;
    fromHarness: HarnessId;
    toHarness: HarnessId;
    fromModel?: string;
    toModel?: string;
    useHermesCompressor?: boolean;
    extraInstruction?: string;
  }): Promise<HandoffMetadata> {
    const thread = this.db.getThread(params.threadId);
    const messages = this.db.listMessages(params.threadId);
    const git = await inspectProjectGit(params.projectPath);
    const sharedMem = this.db.listSharedMemory(thread?.projectId ?? null, 10);

    const rawTranscript = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => {
        const tools =
          m.toolCalls.length > 0
            ? `\n[Tools: ${m.toolCalls.map((t) => `${t.name}(${t.status})`).join(", ")}]`
            : "";
        return `[${m.role.toUpperCase()}${m.harness ? `:${m.harness}` : ""}]\n${m.content}${tools}`;
      })
      .join("\n\n");

    const rawEstimatedTokens = estimateTextTokens(rawTranscript + "\n" + git.diffPreview);

    const deterministicPacket = this.buildDeterministicPacket({
      fromHarness: params.fromHarness,
      toHarness: params.toHarness,
      sharedContext: thread?.sharedContext,
      messages,
      changedFiles: git.changedFiles.map((f) => `${f.status} ${f.file}`),
      diffStat: git.diffStat,
      diffPreview: git.diffPreview,
      sharedMem: sharedMem.map((m) => `- ${m.key}: ${m.value.slice(0, 180)}`),
      extraInstruction: params.extraInstruction,
    });

    let finalPacket = deterministicPacket;
    let compressor: HandoffMetadata["compressor"] = "deterministic";

    // Optional: Use Hermes local LLM ($0) to semantically distill large transcripts (> 1800 tokens)
    if (
      params.useHermesCompressor &&
      rawEstimatedTokens > 1800 &&
      (await this.adapters.isInstalled("hermes"))
    ) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const hermes = this.adapters.get("hermes");
        const compressPrompt = [
          "You are a zero-waste technical handoff compressor.",
          `Compress the following ${params.fromHarness} session transcript so ${params.toHarness} can seamlessly continue WITHOUT re-reading everything.`,
          "Output strict concise markdown (< 350 words) with sections:",
          "1. Goal",
          "2. Verified Facts & Decisions",
          "3. Exact Files & Code State",
          "4. Immediate Next Step",
          "",
          "--- TRANSCRIPT (tail) ---",
          rawTranscript.slice(-14_000),
          git.diffStat ? `\n--- GIT DIFF STAT ---\n${git.diffStat}` : "",
        ].join("\n");

        const res = await hermes.run({
          prompt: compressPrompt,
          cwd: params.projectPath,
          effort: "low",
          permissionMode: "plan",
          onEvent: () => {},
          signal: controller.signal,
        });

        if (res.exitCode === 0 && res.text.trim().length > 60) {
          finalPacket = [
            `[BRAID HANDOFF: ${params.fromHarness.toUpperCase()} -> ${params.toHarness.toUpperCase()} | Compressed by Hermes Local ($0)]`,
            res.text.trim(),
            // The summary can drop details the next agent needs; keep the last reply whole.
            lastReplySection(messages),
            git.changedFiles.length > 0
              ? `\n### Active Working Tree Files\n${git.changedFiles.slice(0, 20).map((f) => `- \`${f.status}\` ${f.file}`).join("\n")}`
              : "",
            params.extraInstruction ? `\n### User Handoff Note\n${params.extraInstruction}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          compressor = "hermes-local";
        }
      } catch {
        // Silent fallback to deterministic packet
      } finally {
        clearTimeout(timer);
      }
    }

    const compressedTokens = estimateTextTokens(finalPacket);
    const tokensSaved = Math.max(0, rawEstimatedTokens - compressedTokens);

    // Update thread's persistent shared context ledger
    if (thread) {
      const updatedCtx: SharedContextData = {
        ...thread.sharedContext,
        touchedFiles: Array.from(
          new Set([
            ...thread.sharedContext.touchedFiles,
            ...git.changedFiles.map((f) => f.file),
          ])
        ).slice(0, 40),
        compressedSummary: finalPacket.slice(0, 3500),
        lastUpdatedBy: params.fromHarness,
        lastUpdatedAt: Date.now(),
      };
      this.db.updateThread(thread.id, { sharedContext: updatedCtx });
    }

    return {
      fromHarness: params.fromHarness,
      toHarness: params.toHarness,
      fromModel: params.fromModel,
      toModel: params.toModel,
      compressor,
      rawEstimatedTokens,
      compressedTokens,
      tokensSaved,
      packet: finalPacket,
      touchedFiles: git.changedFiles.map((f) => f.file),
    };
  }

  private buildDeterministicPacket(input: {
    fromHarness: HarnessId;
    toHarness: HarnessId;
    sharedContext?: SharedContextData;
    messages: ThreadMessage[];
    changedFiles: string[];
    diffStat: string;
    diffPreview?: string;
    sharedMem: string[];
    extraInstruction?: string;
  }): string {
    const recent = input.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-6);

    // The first request usually carries the whole task, so keep it (up to ~1k tokens).
    const goal =
      input.sharedContext?.goal ||
      clip(input.messages.find((m) => m.role === "user")?.content ?? "", GOAL_CHARS) ||
      "(No explicit goal recorded)";

    // The previous agent's last reply is what the next one continues from: keep it whole
    // (up to ~3.7k tokens). Cutting it to a few hundred characters lost review findings.
    const lastReply = findLastReply(input.messages);

    const recentHighlights = recent
      .map((m) => {
        const who = m.role === "user" ? "User" : `${m.harness ?? "assistant"}`;
        const body =
          m === lastReply
            ? "(full text in Last Reply below)"
            : m.content.replace(/\s+/g, " ").trim().slice(0, 360);
        const tools =
          m.toolCalls.length > 0
            ? ` [tools: ${Array.from(new Set(m.toolCalls.map((t) => t.name))).slice(0, 5).join(", ")}]`
            : "";
        return `- **${who}**${tools}: ${body}`;
      })
      .join("\n");

    const sections = [
      `[BRAID CROSS-HARNESS HANDOFF: ${input.fromHarness.toUpperCase()} → ${input.toHarness.toUpperCase()}]`,
      `Continue seamlessly from the previous agent's verified state. Avoid re-reading files unnecessarily to conserve tokens.`,
      `\n### Goal\n${goal}`,
      input.sharedContext?.decisions?.length
        ? `\n### Locked Decisions\n${input.sharedContext.decisions.map((d) => `- ${d}`).join("\n")}`
        : "",
      recentHighlights ? `\n### Recent Context (Distilled)\n${recentHighlights}` : "",
      lastReplySection(input.messages),
      input.changedFiles.length
        ? `\n### Modified Files\n${input.changedFiles.slice(0, 20).map((f) => `- ${f}`).join("\n")}`
        : "",
      input.diffStat ? `\n### Git Diff Summary\n\`\`\`\n${input.diffStat.slice(0, 800)}\n\`\`\`` : "",
      // The diff itself, so the next agent can review or continue without running git.
      input.diffPreview?.trim()
        ? `\n### Uncommitted Diff\n\`\`\`diff\n${clip(input.diffPreview.trim(), DIFF_CHARS)}\n\`\`\``
        : "",
      input.sharedMem.length
        ? `\n### Shared Project Memory\n${input.sharedMem.join("\n")}`
        : "",
      input.extraInstruction ? `\n### Handoff Instruction\n${input.extraInstruction}` : "",
    ];

    return sections.filter(Boolean).join("\n");
  }
}
