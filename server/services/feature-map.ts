import fs from "node:fs";
import path from "node:path";
import type {
  FeatureMapEntry,
  FeatureMapPathCheck,
  FeatureMapReport,
} from "../types.js";

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Deterministic zero-dependency parser for the Braid Feature Map schema
 * (`docs/feature-map.yaml`).
 */
export function parseFeatureMapYaml(content: string): {
  appName: string;
  description: string;
  features: FeatureMapEntry[];
} {
  let appName = "";
  let description = "";
  const features: FeatureMapEntry[] = [];

  let inFeatures = false;
  let current: FeatureMapEntry | null = null;
  let currentListKey: "relatedComponents" | "apiEndpoints" | "coreServices" | "keyStates" | null =
    null;

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      currentListKey = null;
      if (trimmed === "features:") {
        inFeatures = true;
        continue;
      }
      inFeatures = false;
      const kv = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (kv) {
        const key = kv[1];
        const val = unquoteYamlScalar(kv[2]);
        if (key === "app") appName = val;
        if (key === "description") description = val;
      }
      continue;
    }

    if (!inFeatures) continue;

    // Start of a new feature entry: "  - id: ..."
    const itemStart = rawLine.match(/^\s{2}-\s+([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (itemStart) {
      currentListKey = null;
      current = {
        id: "",
        name: "",
        entryComponent: "",
        relatedComponents: [],
        apiEndpoints: [],
        coreServices: [],
        keyStates: [],
      };
      features.push(current);
      const key = itemStart[1];
      const val = unquoteYamlScalar(itemStart[2]);
      if (key === "id") current.id = val;
      if (key === "name") current.name = val;
      if (key === "shortcut") current.shortcut = val;
      if (key === "entryComponent") current.entryComponent = val;
      continue;
    }

    if (!current) continue;

    // List item under a feature list key: "      - "path/to/file""
    const listItem = rawLine.match(/^\s{4,}-\s+(.*)$/);
    if (listItem && currentListKey) {
      const val = unquoteYamlScalar(listItem[1]);
      if (val) current[currentListKey].push(val);
      continue;
    }

    // Property on current feature: "    entryComponent: ..."
    const propMatch = rawLine.match(/^\s{4}([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (propMatch) {
      const key = propMatch[1];
      const rawVal = propMatch[2].trim();
      if (
        key === "relatedComponents" ||
        key === "apiEndpoints" ||
        key === "coreServices" ||
        key === "keyStates"
      ) {
        if (rawVal === "[]") {
          current[key] = [];
          currentListKey = null;
        } else {
          currentListKey = key;
        }
      } else {
        currentListKey = null;
        const val = unquoteYamlScalar(rawVal);
        if (key === "id") current.id = val;
        if (key === "name") current.name = val;
        if (key === "shortcut") current.shortcut = val;
        if (key === "entryComponent") current.entryComponent = val;
      }
    }
  }

  return { appName, description, features };
}

function readStandardCliCommands(projectPath: string): Array<{ command: string; description: string }> {
  const pkgPath = path.join(projectPath, "package.json");
  const defaults: Array<{ command: string; description: string }> = [
    { command: "npm run verify", description: "4단계 신뢰 피라미드 전체 검증 및 증거 번들(.braid/evidence) 생성" },
    { command: "npm run verify:arch", description: "1단계: 결정론적 아키텍처 경계 · 도피 주석 · any · 보안 린트" },
    { command: "npm run verify:feature-map", description: "2단계: docs/feature-map.yaml 실존 파일 경로 드리프트 검증" },
    { command: "npm run verify:pbt", description: "3단계: fast-check 속성 기반 테스트(PBT) 불변성 무작위 탐색" },
    { command: "npm run verify:formal", description: "4단계: TLA+ 동시성 유한 상태 모델 체킹 & 수학적 불변식 검증" },
    { command: "npm run cli -- health", description: "로컬 서버 헬스체크 및 4개 하네스 상태 요약" },
  ];

  if (!fs.existsSync(pkgPath)) return defaults;
  try {
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    const scripts = raw.scripts ?? {};
    const matched = defaults.filter((item) => {
      const m = item.command.match(/^npm run ([a-zA-Z0-9:_-]+)/);
      return m ? Boolean(scripts[m[1]]) : true;
    });
    if (matched.length > 0) return matched;
    // Fallback: surface the target project's own npm scripts
    return Object.entries(scripts)
      .slice(0, 6)
      .map(([name, cmd]) => ({
        command: `npm run ${name}`,
        description: cmd,
      }));
  } catch {
    return defaults;
  }
}

export function verifyFeatureMap(projectPath: string): FeatureMapReport {
  const root = path.resolve(projectPath);
  const candidateYaml = [
    path.join(root, "docs", "feature-map.yaml"),
    path.join(root, "feature-map.yaml"),
  ];
  const yamlPath = candidateYaml.find((p) => fs.existsSync(p)) ?? candidateYaml[0];
  const markdownPath = path.join(root, "FEATURE_MAP.md");
  const exists = fs.existsSync(yamlPath);
  const markdownExists = fs.existsSync(markdownPath);
  const cliCommands = readStandardCliCommands(root);

  if (!exists) {
    return {
      projectPath: root,
      yamlPath,
      markdownPath,
      exists: false,
      markdownExists,
      appName: path.basename(root),
      description: "",
      features: [],
      totalPathsChecked: 0,
      verifiedPaths: 0,
      missingPaths: [],
      passed: false,
      cliCommands,
    };
  }

  const content = fs.readFileSync(yamlPath, "utf8");
  const parsed = parseFeatureMapYaml(content);
  const checks: FeatureMapPathCheck[] = [];

  for (const feat of parsed.features) {
    if (feat.entryComponent) {
      checks.push({
        featureId: feat.id,
        featureName: feat.name,
        role: "entry",
        path: feat.entryComponent,
        exists: fs.existsSync(path.join(root, feat.entryComponent)),
      });
    }
    for (const relPath of feat.relatedComponents) {
      checks.push({
        featureId: feat.id,
        featureName: feat.name,
        role: "component",
        path: relPath,
        exists: fs.existsSync(path.join(root, relPath)),
      });
    }
    for (const svcPath of feat.coreServices) {
      checks.push({
        featureId: feat.id,
        featureName: feat.name,
        role: "service",
        path: svcPath,
        exists: fs.existsSync(path.join(root, svcPath)),
      });
    }
  }

  const missingPaths = checks.filter((c) => !c.exists);
  const verifiedPaths = checks.length - missingPaths.length;

  return {
    projectPath: root,
    yamlPath,
    markdownPath,
    exists: true,
    markdownExists,
    appName: parsed.appName || path.basename(root),
    description: parsed.description,
    features: parsed.features,
    totalPathsChecked: checks.length,
    verifiedPaths,
    missingPaths,
    passed: parsed.features.length > 0 && missingPaths.length === 0,
    cliCommands,
  };
}

/**
 * Auto-scaffolds a starter `docs/feature-map.yaml` and `FEATURE_MAP.md`
 * for any managed project by scanning its top-level modules so agents
 * immediately get a grounded feature-to-file index.
 */
export function scaffoldFeatureMap(projectPath: string, projectName?: string): FeatureMapReport {
  const root = path.resolve(projectPath);
  const appName = projectName || path.basename(root);
  const docsDir = path.join(root, "docs");
  fs.mkdirSync(docsDir, { recursive: true });

  const candidateDirs = ["src", "app", "server", "web/src", "lib", "pages"];
  const discovered: Array<{ id: string; name: string; files: string[] }> = [];

  for (const dirRel of candidateDirs) {
    const abs = path.join(root, dirRel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
    const files: string[] = [];
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (ent.isFile() && /\.(ts|tsx|js|jsx|py|go|rs)$/i.test(ent.name)) {
        files.push(`${dirRel}/${ent.name}`);
      }
      if (files.length >= 6) break;
    }
    if (files.length > 0) {
      discovered.push({
        id: dirRel.replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
        name: `${dirRel} 모듈`,
        files,
      });
    }
  }

  if (discovered.length === 0) {
    const rootFiles = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .slice(0, 4)
      .map((e) => e.name);
    discovered.push({
      id: "core",
      name: "핵심 진입점",
      files: rootFiles.length > 0 ? rootFiles : ["README.md"],
    });
  }

  const yamlLines = [
    "version: 1",
    `app: ${appName}`,
    `description: "Auto-generated Feature Map for deterministic agent navigation"`,
    "features:",
  ];

  for (const mod of discovered) {
    const [entry, ...rest] = mod.files;
    yamlLines.push(`  - id: ${mod.id}`);
    yamlLines.push(`    name: "${mod.name}"`);
    yamlLines.push(`    entryComponent: "${entry}"`);
    yamlLines.push("    relatedComponents:");
    if (rest.length === 0) {
      yamlLines[yamlLines.length - 1] = "    relatedComponents: []";
    } else {
      for (const f of rest) yamlLines.push(`      - "${f}"`);
    }
    yamlLines.push("    apiEndpoints: []");
    yamlLines.push("    coreServices: []");
    yamlLines.push("    keyStates:");
    yamlLines.push('      - "init -> ready"');
    yamlLines.push("");
  }

  const yamlPath = path.join(docsDir, "feature-map.yaml");
  fs.writeFileSync(yamlPath, yamlLines.join("\n"), "utf8");

  const mdLines = [
    `# ${appName} Feature Map`,
    "",
    "에이전트가 추측 없이 정확한 진입 파일과 핵심 모듈로 이동할 수 있도록 매핑한 표준 기능 지도입니다.",
    "기계 판독 원본은 [`docs/feature-map.yaml`](docs/feature-map.yaml)에 있습니다.",
    "",
    "| ID | 기능 | 진입 파일 | 연관 파일 |",
    "| --- | --- | --- | --- |",
    ...discovered.map((m) => `| \`${m.id}\` | ${m.name} | \`${m.files[0]}\` | ${m.files.slice(1).map((f) => `\`${f}\``).join(", ") || "-"} |`),
    "",
  ];
  fs.writeFileSync(path.join(root, "FEATURE_MAP.md"), mdLines.join("\n"), "utf8");

  return verifyFeatureMap(root);
}
