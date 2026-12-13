import path from "node:path";
import { runArchitectureLint } from "../server/services/arch-lint.js";
import { verifyFeatureMap, scaffoldFeatureMap } from "../server/services/feature-map.js";
import { runFormalVerification } from "../server/services/formal-verify.js";
import { buildTrustPyramidSnapshot } from "../server/services/trust-pyramid.js";
import { GraphifyService } from "../server/services/graphify.js";

const [, , command = "verify", ...args] = process.argv;
const projectPath = path.resolve(args.find((a) => !a.startsWith("-")) ?? process.cwd());
const jsonMode = args.includes("--json");

function printSection(title: string) {
  if (!jsonMode) console.log(`\n=== ${title} ===`);
}

async function main() {
  switch (command) {
    case "verify:arch": {
      const report = runArchitectureLint(projectPath);
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        printSection("Stage 1: Deterministic Architecture & Agent-Remediation Lint");
        console.log(
          `Files: ${report.scannedFiles} | Errors: ${report.errorCount} | Duration: ${report.durationMs}ms | Status: ${report.passed ? "PASS" : "FAIL"}`
        );
        for (const r of report.rules) {
          console.log(`  [${r.passed ? "PASS" : "FAIL"}] ${r.id} (${r.violations}) - ${r.title}`);
        }
        for (const v of report.violations) {
          console.error(`\n[ERROR] ${v.ruleId} at ${v.file}:${v.line}`);
          console.error(`  원인: ${v.message}`);
          console.error(`  해결: ${v.remediation}`);
        }
      }
      process.exit(report.passed ? 0 : 1);
      break;
    }

    case "verify:feature-map": {
      const report = verifyFeatureMap(projectPath);
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        printSection("Stage 2: Feature Map Path Drift Verification");
        console.log(
          `App: ${report.appName} | Features: ${report.features.length} | Verified Paths: ${report.verifiedPaths}/${report.totalPathsChecked} | Status: ${report.passed ? "PASS" : "FAIL"}`
        );
        for (const m of report.missingPaths) {
          console.error(
            `  [MISSING] feature=${m.featureId} (${m.role}) -> ${m.path} (파일을 생성하거나 docs/feature-map.yaml 경로를 갱신하세요)`
          );
        }
      }
      process.exit(report.passed ? 0 : 1);
      break;
    }

    case "scaffold:feature-map": {
      const report = scaffoldFeatureMap(projectPath);
      console.log(
        `Generated ${report.yamlPath} (${report.features.length} features, ${report.verifiedPaths}/${report.totalPathsChecked} verified)`
      );
      process.exit(report.passed ? 0 : 1);
      break;
    }

    case "verify:formal": {
      const report = runFormalVerification(projectPath);
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        printSection("Stage 4: Formal Verification (TLA+ Bounded Model Checker & Math Invariants)");
        console.log(
          `Spec: ${report.specPath} (${report.specExists ? "found" : "fallback"}) | States: ${report.totalStatesExplored} | Transitions: ${report.totalTransitionsChecked} | Deadlocks: ${report.totalDeadlocks} | Status: ${report.passed ? "PASS" : "FAIL"}`
        );
        for (const m of report.models) {
          console.log(
            `  [${m.passed ? "PASS" : "FAIL"}] ${m.name} -> ${m.statesExplored} states, ${m.transitionsChecked} transitions, ${m.deadlocksFound} deadlocks`
          );
          if (m.counterexample) {
            console.error(`    Counterexample: ${m.counterexample.join(" -> ")}`);
          }
        }
        for (const p of report.mathProofs) {
          console.log(`  [${p.passed ? "PASS" : "FAIL"}] ${p.theorem} (${p.casesChecked} cases)`);
        }
      }
      process.exit(report.passed ? 0 : 1);
      break;
    }

    case "graph": {
      const graphify = new GraphifyService();
      const snap = graphify.buildProjectGraph(
        {
          id: "cli",
          name: path.basename(projectPath),
          path: projectPath,
        },
        true
      );
      console.log(
        `Graphify built: ${snap.stats.fileCount} files, ${snap.stats.edgeCount} edges, ${snap.stats.symbolCount} symbols (${snap.stats.tokenReductionPct}% token reduction) -> ${snap.outputDir}`
      );
      break;
    }

    case "health": {
      const port = Number(process.env.PORT || 4310);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        const body = await res.json();
        console.log(JSON.stringify({ url: `http://127.0.0.1:${port}`, status: res.status, body }, null, 2));
        process.exit(res.ok ? 0 : 1);
      } catch (err) {
        console.error(
          `Braid server unreachable on http://127.0.0.1:${port}: ${err instanceof Error ? err.message : String(err)}`
        );
        process.exit(1);
      }
      break;
    }

    case "verify":
    default: {
      const includeCore = !args.includes("--fast");
      const snapshot = buildTrustPyramidSnapshot(
        {
          id: "cli",
          name: path.basename(projectPath),
          path: projectPath,
        },
        {
          runDynamicTests: true,
          includeCoreTests: includeCore,
          persistEvidence: true,
        }
      );

      if (jsonMode) {
        console.log(JSON.stringify(snapshot, null, 2));
      } else {
        printSection("Braid 4-Stage Trust Pyramid Verification");
        for (const st of snapshot.stages) {
          console.log(
            `  [${st.passed ? "PASS" : "FAIL"}] Stage ${st.stage}: ${st.title} (${st.metricLabel})`
          );
        }
        if (snapshot.evidence) {
          console.log(`\nEvidence Bundle saved: ${snapshot.evidence.reportPath}`);
          for (const ch of snapshot.evidence.checks) {
            console.log(
              `  - [${ch.passed ? "PASS" : "FAIL"}] Stage ${ch.stage} ${ch.name} (${ch.durationMs}ms): ${ch.summary}`
            );
          }
        }
        console.log(
          `\nOverall Trust Pyramid Score: ${snapshot.scorePct}% (${snapshot.overallPassed ? "ALL 4 STAGES PASSED" : "ACTION REQUIRED"})`
        );
      }
      process.exit(snapshot.overallPassed ? 0 : 1);
      break;
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
