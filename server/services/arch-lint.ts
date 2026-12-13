import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface ArchLintViolation {
  ruleId: string;
  severity: "error" | "warn";
  file: string;
  line: number;
  message: string;
  remediation: string;
}

export interface ArchLintRuleSummary {
  id: string;
  category: "boundary" | "escape-hatch" | "type-safety" | "security" | "ui-theme";
  title: string;
  violations: number;
  passed: boolean;
}

export interface ArchLintReport {
  projectPath: string;
  scannedFiles: number;
  passed: boolean;
  errorCount: number;
  warnCount: number;
  durationMs: number;
  rules: ArchLintRuleSummary[];
  violations: ArchLintViolation[];
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "build",
  ".data",
  ".braid",
  ".next",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"]);

interface BoundaryRule {
  fromPrefix: string;
  forbiddenTargetPrefix: string;
  reason: string;
  remediation: string;
}

const LAYER_BOUNDARIES: BoundaryRule[] = [
  {
    fromPrefix: "web/",
    forbiddenTargetPrefix: "server/",
    reason: "프론트엔드(web/)가 백엔드(server/) 모듈을 직접 import할 수 없습니다.",
    remediation:
      "공유 타입은 web/src/types.ts에 선언하고, 런타임 데이터는 REST/WebSocket API(web/src/lib/api.ts)를 통해 호출하세요.",
  },
  {
    fromPrefix: "server/",
    forbiddenTargetPrefix: "web/",
    reason: "백엔드(server/)가 프론트엔드(web/) 모듈을 직접 import할 수 없습니다.",
    remediation:
      "서버 공용 로직은 server/services/ 또는 server/types.ts로 이동해 단방향 경계를 유지하세요.",
  },
  {
    fromPrefix: "server/adapters/",
    forbiddenTargetPrefix: "server/services/",
    reason: "하네스 어댑터(server/adapters/)는 순수 실행 드라이버로 상위 서비스(server/services/)에 의존하면 안 됩니다.",
    remediation:
      "어댑터는 server/types.ts와 server/adapters/base.ts만 참조하고, 오케스트레이션 로직은 server/services/에 두세요.",
  },
  {
    fromPrefix: "server/adapters/",
    forbiddenTargetPrefix: "server/db",
    reason: "하네스 어댑터(server/adapters/)가 SQLite DB(server/db.ts)에 직접 접근할 수 없습니다.",
    remediation:
      "필요한 상태는 AdapterRunOptions 파라미터로 주입받아 어댑터를 무상태(stateless)로 유지하세요.",
  },
  {
    fromPrefix: "web/src/components/",
    forbiddenTargetPrefix: "web/src/views/",
    reason: "재사용 UI 컴포넌트(web/src/components/)가 상위 뷰(web/src/views/)에 역의존할 수 없습니다.",
    remediation:
      "상위 뷰 의존 데이터를 props 콜백으로 전달받거나 공용 헬퍼를 web/src/lib/로 추출하세요.",
  },
  {
    fromPrefix: "web/src/lib/",
    forbiddenTargetPrefix: "web/src/views/",
    reason: "유틸리티 계층(web/src/lib/)은 UI 뷰(web/src/views/)를 import할 수 없습니다.",
    remediation:
      "순수 함수/클라이언트 유틸리티만 web/src/lib/에 배치하고 타입은 web/src/types.ts에서 가져오세요.",
  },
  {
    fromPrefix: "web/src/lib/",
    forbiddenTargetPrefix: "web/src/components/",
    reason: "유틸리티 계층(web/src/lib/)은 UI 컴포넌트(web/src/components/)를 import할 수 없습니다.",
    remediation:
      "UI 의존성이 없는 순수 유틸리티만 web/src/lib/에 유지하세요.",
  },
];

const RULE_CATALOG: Array<{
  id: string;
  category: ArchLintRuleSummary["category"];
  title: string;
}> = [
  { id: "arch/layer-boundary", category: "boundary", title: "디렉터리 계층 경계 강제 (server / web / adapters / components / lib)" },
  { id: "safety/no-escape-hatch-comments", category: "escape-hatch", title: "도피성 주석 금지 (eslint-disable, @ts-ignore, @ts-expect-error, # type: ignore)" },
  { id: "types/no-explicit-any", category: "type-safety", title: "명시적 any 타입 금지 (unknown + 타입 가드 강제)" },
  { id: "security/no-unsafe-exec-or-html", category: "security", title: "위험 패턴 금지 (shell exec 문자열 보간, dangerouslySetInnerHTML)" },
  { id: "security/no-secret-file-read", category: "security", title: "민감 인증 파일(.env / auth.json / credentials.json) 직접 읽기 금지" },
  { id: "ui/no-hardcoded-dark-surface", category: "ui-theme", title: "하드코딩 다크 테마 색상 금지 (시맨틱 테마 토큰 강제)" },
];

function walkSourceFiles(rootDir: string, maxFiles = 500): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    if (out.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) return;
      if (ent.name.startsWith(".") || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!IGNORED_DIRS.has(ent.name)) visit(full);
      } else if (ent.isFile() && CODE_EXTS.has(path.extname(ent.name).toLowerCase())) {
        out.push(full);
      }
    }
  };
  visit(rootDir);
  return out;
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function runArchitectureLint(projectPath: string): ArchLintReport {
  const startedAt = Date.now();
  const root = path.resolve(projectPath);
  const absFiles = walkSourceFiles(root);
  const violations: ArchLintViolation[] = [];

  for (const abs of absFiles) {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    // Skip test files and this linter definition file itself from production lint rules
    const isTestFile =
      rel.startsWith("tests/") ||
      rel.includes(".test.") ||
      rel.includes(".spec.") ||
      rel.endsWith("arch-lint.ts");

    let content = "";
    try {
      const stat = fs.statSync(abs);
      if (stat.size > 300_000) continue;
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }

    const ext = path.extname(rel).toLowerCase();

    // 1. Escape-hatch comment ban (TS/JS & Python)
    if (!isTestFile) {
      const escapeRx =
        ext === ".py"
          ? /#\s*(type:\s*ignore|noqa|pylint:\s*disable)/gi
          : /\/\/\s*(@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable(?:-next-line|-line)?)|\/\*\s*eslint-disable/gi;
      let m: RegExpExecArray | null;
      while ((m = escapeRx.exec(content)) !== null) {
        violations.push({
          ruleId: "safety/no-escape-hatch-comments",
          severity: "error",
          file: rel,
          line: lineNumberAt(content, m.index),
          message: `도피성 예외 주석(${m[0].trim()})이 감지되었습니다.`,
          remediation:
            "검사를 우회하는 주석을 제거하고 타입 정의를 보완하거나 런타임 타입 가드(typeof/Array.isArray)로 근본 원인을 해결하세요.",
        });
      }
    }

    // 2. Hardcoded dark theme hex classes inside web views/components (breaks 6-theme light mode)
    if (
      !isTestFile &&
      (rel.startsWith("web/src/views/") || rel.startsWith("web/src/components/")) &&
      !rel.endsWith("SettingsView.tsx")
    ) {
      const hexClassRx =
        /\b(?:bg|text|border|divide)-\[#(0f0f10|141415|19191b|232325|ededed|a1a1a6|85858b)\]/g;
      let m: RegExpExecArray | null;
      while ((m = hexClassRx.exec(content)) !== null) {
        violations.push({
          ruleId: "ui/no-hardcoded-dark-surface",
          severity: "error",
          file: rel,
          line: lineNumberAt(content, m.index),
          message: `하드코딩 다크 테마 클래스 "${m[0]}"는 라이트 테마(Graphite/Warm/Ink) 대비를 깨뜨립니다.`,
          remediation:
            "시맨틱 토큰(bg-deep, bg-canvas, bg-card, bg-raised, text-ink, text-ink-2, text-ink-3, border-line, border-line-strong)으로 교체하세요.",
        });
      }
    }

    // 3. Dangerous patterns: dangerouslySetInnerHTML & shell exec interpolation
    if (!isTestFile) {
      const htmlIdx = content.indexOf("dangerouslySetInnerHTML");
      if (htmlIdx >= 0) {
        violations.push({
          ruleId: "security/no-unsafe-exec-or-html",
          severity: "error",
          file: rel,
          line: lineNumberAt(content, htmlIdx),
          message: "dangerouslySetInnerHTML 직접 사용은 XSS 취약점을 유발합니다.",
          remediation:
            "JSX 렌더링 또는 web/src/components/MarkdownView.tsx 컴포넌트를 사용해 안전하게 렌더링하세요.",
        });
      }
      if (rel.startsWith("server/")) {
        const execRx = /\b(?:execSync|child_process\.exec)\s*\(/g;
        let em: RegExpExecArray | null;
        while ((em = execRx.exec(content)) !== null) {
          violations.push({
            ruleId: "security/no-unsafe-exec-or-html",
            severity: "error",
            file: rel,
            line: lineNumberAt(content, em.index),
            message: "쉘 문자열 실행(execSync/exec)은 명령어 인젝션 위험이 있습니다.",
            remediation:
              "server/adapters/base.ts의 execQuick(bin, args[]) 또는 spawnLineStream(bin, args[])처럼 인자 배열 기반 실행 유틸리티를 사용하세요.",
          });
        }

        const secretReadRx =
          /readFileSync\([^)]*(?:\.env["'`]|auth\.json|credentials\.json|id_rsa)/g;
        let sm: RegExpExecArray | null;
        while ((sm = secretReadRx.exec(content)) !== null) {
          violations.push({
            ruleId: "security/no-secret-file-read",
            severity: "error",
            file: rel,
            line: lineNumberAt(content, sm.index),
            message: "민감 자격증명 파일 직접 읽기가 감지되었습니다.",
            remediation:
              "자격증명/키 파일(.env, auth.json 등)을 직접 읽지 말고 각 CLI 바이너리의 공식 상태 조회 명령 또는 비민감 메타데이터 파일만 사용하세요.",
          });
        }
      }
    }

    // 4. TypeScript AST checks: layer boundary enforcement & explicit `any` ban
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
      const kind =
        ext === ".tsx"
          ? ts.ScriptKind.TSX
          : ext === ".ts"
            ? ts.ScriptKind.TS
            : ext === ".jsx"
              ? ts.ScriptKind.JSX
              : ts.ScriptKind.JS;
      const sf = ts.createSourceFile(abs, content, ts.ScriptTarget.Latest, true, kind);

      const visitAst = (node: ts.Node) => {
        // Explicit `any` keyword check (production TS files only)
        if (!isTestFile && (ext === ".ts" || ext === ".tsx") && node.kind === ts.SyntaxKind.AnyKeyword) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push({
            ruleId: "types/no-explicit-any",
            severity: "error",
            file: rel,
            line: pos.line + 1,
            message: "명시적 `any` 타입 사용이 감지되었습니다.",
            remediation:
              "`unknown`과 런타임 타입 가드로 좁히거나 server/types.ts / web/src/types.ts에 명시적 인터페이스를 선언하세요.",
          });
        }

        // Import / export boundary enforcement
        let specText: string | null = null;
        if (
          ts.isImportDeclaration(node) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specText = node.moduleSpecifier.text;
        } else if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specText = node.moduleSpecifier.text;
        }

        if (!isTestFile && specText && specText.startsWith(".")) {
          const fromDir = path.posix.dirname(rel);
          const resolvedTarget = path.posix.normalize(path.posix.join(fromDir, specText));
          for (const br of LAYER_BOUNDARIES) {
            if (
              rel.startsWith(br.fromPrefix) &&
              resolvedTarget.startsWith(br.forbiddenTargetPrefix)
            ) {
              const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              violations.push({
                ruleId: "arch/layer-boundary",
                severity: "error",
                file: rel,
                line: pos.line + 1,
                message: `${br.reason} (import "${specText}" → "${resolvedTarget}")`,
                remediation: br.remediation,
              });
            }
          }
        }

        ts.forEachChild(node, visitAst);
      };

      visitAst(sf);
    }
  }

  const countsByRule = new Map<string, number>();
  for (const v of violations) {
    countsByRule.set(v.ruleId, (countsByRule.get(v.ruleId) ?? 0) + 1);
  }

  const rules: ArchLintRuleSummary[] = RULE_CATALOG.map((r) => {
    const count = countsByRule.get(r.id) ?? 0;
    return {
      id: r.id,
      category: r.category,
      title: r.title,
      violations: count,
      passed: count === 0,
    };
  });

  const errorCount = violations.filter((v) => v.severity === "error").length;
  const warnCount = violations.filter((v) => v.severity === "warn").length;

  return {
    projectPath: root,
    scannedFiles: absFiles.length,
    passed: errorCount === 0,
    errorCount,
    warnCount,
    durationMs: Date.now() - startedAt,
    rules,
    violations,
  };
}
