import fs from "node:fs";
import path from "node:path";
import type {
  CodeGraphCluster,
  CodeGraphEdge,
  CodeGraphNode,
  CodeGraphSnapshot,
  Project,
} from "../types.js";
import { estimateTextTokens } from "./router.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "build",
  ".next",
  ".nuxt",
  ".data",
  ".braid",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".idea",
  ".vscode",
]);

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".css",
  ".md",
]);

function walkProjectFiles(rootDir: string, maxFiles = 380): string[] {
  const results: string[] = [];

  const visit = (dir: string) => {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.isSymbolicLink()) continue;
      if (ent.name.startsWith(".") && ent.name !== ".env.example") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!IGNORED_DIRS.has(ent.name)) visit(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          results.push(full);
        }
      }
    }
  };

  visit(rootDir);
  return results;
}

function extractSymbols(ext: string, content: string): string[] {
  const syms = new Set<string>();
  if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
    const rx =
      /export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null && syms.size < 14) {
      syms.add(m[1]);
    }
  } else if (ext === ".py") {
    const rx = /^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null && syms.size < 14) {
      if (!m[1].startsWith("_")) syms.add(m[1]);
    }
  } else if (ext === ".go") {
    const rx = /^(?:func|type)\s+(?:\([^)]+\)\s*)?([A-Z][A-Za-z0-9_]*)/gm;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null && syms.size < 14) {
      syms.add(m[1]);
    }
  } else if (ext === ".rs") {
    const rx = /^pub\s+(?:async\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null && syms.size < 14) {
      syms.add(m[1]);
    }
  } else if (ext === ".md") {
    const rx = /^#{1,2}\s+(.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null && syms.size < 6) {
      syms.add(m[1].trim().slice(0, 48));
    }
  }
  return Array.from(syms);
}

function extractRawImports(ext: string, content: string): string[] {
  const specs: string[] = [];
  if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
    const rx = /(?:from|import)\s+["'](\.[^"']+)["']|require\(\s*["'](\.[^"']+)["']\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null) {
      const target = m[1] || m[2];
      if (target) specs.push(target);
    }
  } else if (ext === ".py") {
    const rx = /^from\s+(\.[A-Za-z0-9_.]*)\s+import/gm;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(content)) !== null) {
      if (m[1]) specs.push(m[1]);
    }
  }
  return specs;
}

function resolveImportTarget(
  fromRel: string,
  spec: string,
  knownFiles: Set<string>
): string | null {
  const fromDir = path.posix.dirname(fromRel);

  // Python relative import like ".utils" or "..core.db"
  if (spec.startsWith(".") && !spec.startsWith("./") && !spec.startsWith("../")) {
    const dots = spec.match(/^\.+/)?.[0].length ?? 1;
    const rest = spec.slice(dots).replace(/\./g, "/");
    let base = fromDir;
    for (let i = 1; i < dots; i++) base = path.posix.dirname(base);
    const joined = rest ? path.posix.normalize(path.posix.join(base, rest)) : base;
    for (const cand of [`${joined}.py`, `${joined}/__init__.py`]) {
      if (knownFiles.has(cand)) return cand;
    }
    return null;
  }

  let normalized = path.posix.normalize(path.posix.join(fromDir, spec));
  if (knownFiles.has(normalized)) return normalized;

  // TypeScript ESM often imports "./foo.js" while source is "./foo.ts" or "./foo.tsx"
  const withoutJs = normalized.replace(/\.(m|c)?js$/i, "");
  const candidates = [
    `${withoutJs}.ts`,
    `${withoutJs}.tsx`,
    `${withoutJs}.js`,
    `${withoutJs}.jsx`,
    `${withoutJs}/index.ts`,
    `${withoutJs}/index.tsx`,
    `${withoutJs}/index.js`,
    `${normalized}.ts`,
    `${normalized}.tsx`,
    `${normalized}.js`,
    `${normalized}/index.ts`,
    `${normalized}/index.tsx`,
  ];
  for (const cand of candidates) {
    const c = cand.replace(/^\.\//, "");
    if (knownFiles.has(c)) return c;
  }
  return null;
}

function clusterForPath(relPath: string): string {
  const parts = relPath.split("/");
  if (parts.length === 1) return "root";
  if (parts[0] === "web" && parts[1] === "src" && parts[2]) return `web/${parts[2]}`;
  if (parts[0] === "src" && parts[1]) return `src/${parts[1]}`;
  if (parts[0] === "server" && parts[1] && parts.length > 2) return `server/${parts[1]}`;
  return parts[0];
}

function buildGraphReportMarkdown(
  projectName: string,
  stats: CodeGraphSnapshot["stats"],
  hubs: CodeGraphSnapshot["hubs"],
  clusters: CodeGraphCluster[],
  nodes: CodeGraphNode[],
  edges: CodeGraphEdge[]
): string {
  const lines: string[] = [
    `# Graphify Codebase Knowledge Graph — ${projectName}`,
    ``,
    `> Built-in zero-token structural index by Braid (inspired by Graphify-Labs/graphify).`,
    `> Consult this map FIRST before running broad repo greps or reading unrelated files.`,
    ``,
    `## Overview`,
    `- Files indexed: **${stats.fileCount.toLocaleString("en-US")}** | Dependency edges: **${stats.edgeCount.toLocaleString("en-US")}** | Exported symbols: **${stats.symbolCount.toLocaleString("en-US")}** | Clusters: **${stats.clusterCount}**`,
    `- Full-repo read estimate: **${stats.estimatedFullRepoTokens.toLocaleString("en-US")} tok** → Graph report: **${stats.compactReportTokens.toLocaleString("en-US")} tok** (**${stats.tokenReductionPct}% reduction**)`,
    ``,
    `## Architectural Hubs (Highest Fan-In / Core Dependencies)`,
  ];

  for (const h of hubs.slice(0, 12)) {
    const syms = h.exports.length > 0 ? ` — exports: \`${h.exports.slice(0, 5).join("`, `")}\`` : "";
    lines.push(`- \`${h.id}\` (in: ${h.inDegree}, out: ${h.outDegree})${syms}`);
  }

  lines.push(``, `## Module Clusters`);
  for (const c of clusters.slice(0, 14)) {
    lines.push(
      `- **${c.name}** (${c.fileCount} files, ${c.totalLines.toLocaleString("en-US")} lines): ${c.topFiles
        .slice(0, 5)
        .map((f) => `\`${f}\``)
        .join(", ")}`
    );
  }

  // Key dependency flows (top edges involving hubs)
  const hubSet = new Set(hubs.slice(0, 10).map((h) => h.id));
  const keyEdges = edges.filter((e) => hubSet.has(e.target) || hubSet.has(e.source)).slice(0, 28);
  if (keyEdges.length > 0) {
    lines.push(``, `## Key Dependency Flows`);
    for (const e of keyEdges) {
      lines.push(`- \`${e.source}\` → \`${e.target}\``);
    }
  }

  const symbolIndex = nodes
    .filter((n) => n.exports.length > 0)
    .sort((a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree))
    .slice(0, 25);
  if (symbolIndex.length > 0) {
    lines.push(``, `## Symbol Directory (Top Modules)`);
    for (const n of symbolIndex) {
      lines.push(`- \`${n.id}\`: ${n.exports.slice(0, 6).join(", ")}`);
    }
  }

  return lines.join("\n");
}

export class GraphifyService {
  getGraphDir(projectPath: string): string {
    return path.join(projectPath, ".braid", "graphify");
  }

  loadCachedGraph(project: Project): CodeGraphSnapshot | null {
    const jsonPath = path.join(this.getGraphDir(project.path), "graph.json");
    if (!fs.existsSync(jsonPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as CodeGraphSnapshot;
      if (parsed && Array.isArray(parsed.nodes) && typeof parsed.reportMarkdown === "string") {
        return parsed;
      }
    } catch {
      // ignore corrupt cache
    }
    return null;
  }

  readCompactReport(projectPath: string, maxChars = 3600): string | null {
    const mdPath = path.join(this.getGraphDir(projectPath), "GRAPH_REPORT.md");
    if (!fs.existsSync(mdPath)) return null;
    try {
      const raw = fs.readFileSync(mdPath, "utf8");
      return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n...(truncated)` : raw;
    } catch {
      return null;
    }
  }

  buildProjectGraph(project: Project, writeFiles = true): CodeGraphSnapshot {
    const rootDir = project.path;
    const absFiles = walkProjectFiles(rootDir);
    const relFiles = absFiles.map((f) => path.relative(rootDir, f).split(path.sep).join("/"));
    const knownSet = new Set(relFiles);

    const nodesMap = new Map<string, CodeGraphNode>();
    const rawImportsByFile = new Map<string, string[]>();
    let totalRepoChars = 0;
    let totalSymbols = 0;

    for (let i = 0; i < absFiles.length; i++) {
      const abs = absFiles[i];
      const rel = relFiles[i];
      const ext = path.extname(rel).toLowerCase();
      let content = "";
      try {
        const stat = fs.statSync(abs);
        if (stat.size > 240_000) continue;
        content = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }

      totalRepoChars += content.length;
      const lines = content ? content.split("\n").length : 0;
      const exports = extractSymbols(ext, content);
      totalSymbols += exports.length;
      rawImportsByFile.set(rel, extractRawImports(ext, content));

      nodesMap.set(rel, {
        id: rel,
        label: path.posix.basename(rel),
        cluster: clusterForPath(rel),
        ext,
        lines,
        exports,
        inDegree: 0,
        outDegree: 0,
      });
    }

    const edgeSet = new Set<string>();
    const edges: CodeGraphEdge[] = [];

    for (const [src, specs] of rawImportsByFile.entries()) {
      const srcNode = nodesMap.get(src);
      if (!srcNode) continue;
      for (const spec of specs) {
        const target = resolveImportTarget(src, spec, knownSet);
        if (!target || target === src || !nodesMap.has(target)) continue;
        const key = `${src}->${target}`;
        if (edgeSet.has(key)) continue;
        edgeSet.add(key);
        edges.push({ source: src, target });
        srcNode.outDegree += 1;
        nodesMap.get(target)!.inDegree += 1;
      }
    }

    const nodes = Array.from(nodesMap.values());
    const hubs = [...nodes]
      .sort((a, b) => b.inDegree - a.inDegree || b.outDegree - a.outDegree)
      .slice(0, 15)
      .map((n) => ({
        id: n.id,
        inDegree: n.inDegree,
        outDegree: n.outDegree,
        exports: n.exports,
      }));

    const clusterMap = new Map<string, CodeGraphNode[]>();
    for (const n of nodes) {
      const arr = clusterMap.get(n.cluster) ?? [];
      arr.push(n);
      clusterMap.set(n.cluster, arr);
    }
    const clusters: CodeGraphCluster[] = Array.from(clusterMap.entries())
      .map(([name, list]) => ({
        name,
        fileCount: list.length,
        totalLines: list.reduce((s, n) => s + n.lines, 0),
        topFiles: [...list]
          .sort((a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree))
          .slice(0, 6)
          .map((n) => n.id),
      }))
      .sort((a, b) => b.fileCount - a.fileCount);

    const estimatedFullRepoTokens = Math.max(1, Math.ceil(totalRepoChars / 3.2));
    const draftStats: CodeGraphSnapshot["stats"] = {
      fileCount: nodes.length,
      edgeCount: edges.length,
      symbolCount: totalSymbols,
      clusterCount: clusters.length,
      estimatedFullRepoTokens,
      compactReportTokens: 0,
      tokenReductionPct: 0,
    };

    const reportMarkdown = buildGraphReportMarkdown(
      project.name,
      draftStats,
      hubs,
      clusters,
      nodes,
      edges
    );
    const compactReportTokens = estimateTextTokens(reportMarkdown);
    const tokenReductionPct =
      estimatedFullRepoTokens > 0
        ? Math.max(
            0,
            Math.min(
              99,
              Math.round(((estimatedFullRepoTokens - compactReportTokens) / estimatedFullRepoTokens) * 100)
            )
          )
        : 0;

    const finalStats: CodeGraphSnapshot["stats"] = {
      ...draftStats,
      compactReportTokens,
      tokenReductionPct,
    };
    const finalReport = buildGraphReportMarkdown(
      project.name,
      finalStats,
      hubs,
      clusters,
      nodes,
      edges
    );

    const outputDir = this.getGraphDir(project.path);
    const snapshot: CodeGraphSnapshot = {
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      generatedAt: Date.now(),
      stats: finalStats,
      hubs,
      clusters,
      nodes: nodes
        .sort((a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree))
        .slice(0, 140),
      edges: edges.slice(0, 320),
      reportMarkdown: finalReport,
      outputDir,
    };

    if (writeFiles) {
      try {
        fs.mkdirSync(outputDir, { recursive: true });
        fs.writeFileSync(path.join(outputDir, "graph.json"), JSON.stringify(snapshot, null, 2), "utf8");
        fs.writeFileSync(path.join(outputDir, "GRAPH_REPORT.md"), finalReport, "utf8");
      } catch {
        // ignore read-only workspace directories
      }
    }

    return snapshot;
  }
}
