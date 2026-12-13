import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type {
  Project,
  TrustPyramidSnapshot,
  TrustPyramidStageSummary,
  VerificationEvidenceBundle,
  VerificationEvidenceCheck,
} from "../types.js";
import { runArchitectureLint } from "./arch-lint.js";
import { verifyFeatureMap } from "./feature-map.js";
import { runFormalVerification } from "./formal-verify.js";

function evidencePaths(projectPath: string) {
  const dir = path.join(path.resolve(projectPath), ".braid", "evidence");
  return {
    dir,
    jsonPath: path.join(dir, "latest.json"),
    reportPath: path.join(dir, "VERIFICATION_REPORT.md"),
  };
}

export function loadLatestEvidence(projectPath: string): VerificationEvidenceBundle | null {
  const { jsonPath } = evidencePaths(projectPath);
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as VerificationEvidenceBundle;
    if (!Array.isArray(parsed.checks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveVerificationEvidence(
  projectPath: string,
  checks: VerificationEvidenceCheck[]
): VerificationEvidenceBundle {
  const root = path.resolve(projectPath);
  const { dir, jsonPath, reportPath } = evidencePaths(root);
  fs.mkdirSync(dir, { recursive: true });

  const overallPassed = checks.length > 0 && checks.every((c) => c.passed);
  const totalDurationMs = checks.reduce((acc, c) => acc + c.durationMs, 0);
  const bundle: VerificationEvidenceBundle = {
    generatedAt: Date.now(),
    projectPath: root,
    overallPassed,
    totalDurationMs,
    evidenceDir: dir,
    reportPath,
    checks,
  };

  fs.writeFileSync(jsonPath, JSON.stringify(bundle, null, 2), "utf8");

  const lines: string[] = [
    "# Braid Verification Evidence Report",
    "",
    `- Generated: \`${new Date(bundle.generatedAt).toISOString()}\``,
    `- Project: \`${root}\``,
    `- Overall Status: **${overallPassed ? "PASS" : "FAIL"}** (${totalDurationMs}ms)`,
    "",
    "| Stage | Check | Status | Duration | Summary | Command |",
    "| --- | --- | --- | ---: | --- | --- |",
    ...checks.map(
      (c) =>
        `| Stage ${c.stage} | ${c.name} | ${c.passed ? "PASS" : "FAIL"} | ${c.durationMs}ms | ${c.summary.replace(/\|/g, "/")} | \`${c.command}\` |`
    ),
    "",
  ];
  fs.writeFileSync(reportPath, lines.join("\n"), "utf8");

  return bundle;
}

function runNodeTestFile(
  projectPath: string,
  relTestFile: string
): { passed: boolean; durationMs: number; summary: string } {
  const startedAt = Date.now();
  const abs = path.join(projectPath, relTestFile);
  if (!fs.existsSync(abs)) {
    return {
      passed: false,
      durationMs: 0,
      summary: `테스트 파일 없음 (${relTestFile})`,
    };
  }
  const tsxBin = path.join(projectPath, "node_modules", ".bin", "tsx");
  const bin = fs.existsSync(tsxBin) ? tsxBin : "npx";
  const args = fs.existsSync(tsxBin)
    ? ["--test", relTestFile]
    : ["tsx", "--test", relTestFile];

  const proc = spawnSync(bin, args, {
    cwd: projectPath,
    encoding: "utf8",
    timeout: 120_000,
  });

  const combined = `${proc.stdout ?? ""}\n${proc.stderr ?? ""}`;
  const passMatch = combined.match(/(?:#|ℹ)\s*pass\s+(\d+)/);
  const failMatch = combined.match(/(?:#|ℹ)\s*fail\s+(\d+)/);
  const passedCount = passMatch ? Number(passMatch[1]) : 0;
  const failedCount = failMatch ? Number(failMatch[1]) : proc.status === 0 ? 0 : 1;
  const passed = proc.status === 0 && failedCount === 0;

  return {
    passed,
    durationMs: Date.now() - startedAt,
    summary: passed
      ? `${passedCount}개 스위트 통과 (실패 0)`
      : `통과 ${passedCount} / 실패 ${failedCount}`,
  };
}

export function buildTrustPyramidSnapshot(
  project: Pick<Project, "id" | "name" | "path">,
  options?: { runDynamicTests?: boolean; includeCoreTests?: boolean; persistEvidence?: boolean }
): TrustPyramidSnapshot {
  const root = path.resolve(project.path);
  const archLint = runArchitectureLint(root);
  const featureMap = verifyFeatureMap(root);
  const formal = runFormalVerification(root);

  let evidence = loadLatestEvidence(root);

  if (options?.persistEvidence) {
    const checks: VerificationEvidenceCheck[] = [
      {
        id: "arch-lint",
        stage: 1,
        name: "결정론적 아키텍처 · 린트 게이트",
        command: "npm run verify:arch",
        passed: archLint.passed,
        durationMs: archLint.durationMs,
        summary: `${archLint.scannedFiles}개 파일 스캔 · 위반 ${archLint.errorCount}건`,
      },
      {
        id: "feature-map",
        stage: 2,
        name: "Feature Map 경로 드리프트 검증",
        command: "npm run verify:feature-map",
        passed: featureMap.passed,
        durationMs: 2,
        summary: featureMap.exists
          ? `${featureMap.features.length}개 기능 · ${featureMap.verifiedPaths}/${featureMap.totalPathsChecked} 경로 확인`
          : "docs/feature-map.yaml 미생성",
      },
    ];

    if (options.runDynamicTests) {
      const pbtPath = path.join(root, "tests", "pbt.test.ts");
      if (fs.existsSync(pbtPath)) {
        const pbt = runNodeTestFile(root, "tests/pbt.test.ts");
        checks.push({
          id: "pbt-fast-check",
          stage: 3,
          name: "fast-check 속성 기반 테스트 (PBT)",
          command: "npm run verify:pbt",
          passed: pbt.passed,
          durationMs: pbt.durationMs,
          summary: pbt.summary,
        });
      }

      const stressPath = path.join(root, "tests", "stress-edge.test.ts");
      if (fs.existsSync(stressPath)) {
        const stress = runNodeTestFile(root, "tests/stress-edge.test.ts");
        checks.push({
          id: "stress-adversarial-fuzz",
          stage: 3,
          name: "적대적 퍼징 · 동시성 스트레스 테스트",
          command: "npm run verify:stress",
          passed: stress.passed,
          durationMs: stress.durationMs,
          summary: stress.summary,
        });
      }

      if (options.includeCoreTests) {
        const corePath = path.join(root, "tests", "core.test.ts");
        if (fs.existsSync(corePath)) {
          const core = runNodeTestFile(root, "tests/core.test.ts");
          checks.push({
            id: "core-integration-tests",
            stage: 3,
            name: "핵심 런타임 · API 통합 테스트",
            command: "npm test",
            passed: core.passed,
            durationMs: core.durationMs,
            summary: core.summary,
          });
        }
      }
    } else if (evidence) {
      // Preserve existing Stage 3 dynamic test checks when doing a lightweight refresh
      for (const prev of evidence.checks.filter((c) => c.stage === 3)) {
        checks.push(prev);
      }
    }

    checks.push({
      id: "formal-model-check",
      stage: 4,
      name: "TLA+ 유한 상태 모델 체킹 · 수학 불변식",
      command: "npm run verify:formal",
      passed: formal.passed,
      durationMs: formal.durationMs,
      summary: `${formal.totalStatesExplored}개 상태 · ${formal.totalTransitionsChecked}개 전이 · 데드락 ${formal.totalDeadlocks}건`,
    });

    evidence = saveVerificationEvidence(root, checks);
  }

  const stage3Checks = (evidence?.checks ?? []).filter((c) => c.stage === 3);
  const stage3Passed = stage3Checks.length > 0 && stage3Checks.every((c) => c.passed);

  const stages: TrustPyramidStageSummary[] = [
    {
      stage: 1,
      title: "결정론적 아키텍처 · 린트",
      subtitle: "계층 경계 · any 금지 · 도피 주석 차단 · 에이전트 자가수정 에러",
      passed: archLint.passed,
      metricLabel: `${archLint.scannedFiles}개 파일 · 위반 ${archLint.errorCount}건`,
    },
    {
      stage: 2,
      title: "Feature Map · 표준 CLI",
      subtitle: "기능→컴포넌트/API/서비스 경로 매핑 및 단일 검증 CLI",
      passed: featureMap.passed,
      metricLabel: featureMap.exists
        ? `${featureMap.verifiedPaths}/${featureMap.totalPathsChecked} 경로 일치`
        : "Feature Map 미구성",
    },
    {
      stage: 3,
      title: "런타임 증거 · PBT 루프",
      subtitle: "fast-check 무작위 불변성 탐색 + 검증 증거 번들 자동 저장",
      passed: stage3Passed,
      metricLabel:
        stage3Checks.length > 0
          ? `${stage3Checks.filter((c) => c.passed).length}/${stage3Checks.length} 증거 통과`
          : "검증 실행 대기",
    },
    {
      stage: 4,
      title: "정형 검증 · 상태 머신 시각화",
      subtitle: "TLA+ 동시성 모델 체킹(데드락 0) + 수학적 불변식 + 상태 다이어그램",
      passed: formal.passed,
      metricLabel: `${formal.totalStatesExplored} 상태 · 데드락 ${formal.totalDeadlocks}`,
    },
  ];

  const passedStages = stages.filter((s) => s.passed).length;
  const scorePct = Math.round((passedStages / stages.length) * 100);

  return {
    projectId: project.id,
    projectName: project.name,
    projectPath: root,
    generatedAt: Date.now(),
    overallPassed: passedStages === stages.length,
    scorePct,
    stages,
    archLint,
    featureMap,
    evidence,
    formal,
  };
}
