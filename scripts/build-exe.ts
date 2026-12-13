/**
 * Builds the standalone `braid` executable for the current platform as a Node single
 * executable application (SEA): the server bundled into one CommonJS file, the web UI
 * embedded as assets, injected into a copy of the running Node binary.
 *
 *   npm run build:exe            -> release/braid-<version>-<platform>-<arch>[.exe]
 *
 * Requires a Node >= 25.5 binary built with SEA support (`node --build-sea`). Some
 * distributions (e.g. Homebrew) disable SEA; point BRAID_SEA_NODE at an official
 * nodejs.org binary in that case:
 *
 *   BRAID_SEA_NODE=/path/to/node-v26/bin/node npm run build:exe
 *
 * The executable embeds that Node binary, so it also decides the runtime version.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const seaNode = process.env.BRAID_SEA_NODE || process.execPath;
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
const webDist = path.join(root, "dist", "web");
const workDir = path.join(root, "release", ".build");
const ext = process.platform === "win32" ? ".exe" : "";
const outName = `braid-${pkg.version}-${process.platform}-${process.arch}${ext}`;
const outPath = path.join(root, "release", outName);

function run(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} exited with ${res.status ?? res.signal}`);
  }
}

function nodeVersionOf(bin: string): string {
  const res = spawnSync(bin, ["-p", "process.versions.node"], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`Cannot run ${bin}`);
  return res.stdout.trim();
}

function supportsSea(bin: string): boolean {
  const res = spawnSync(bin, ["-p", "require('node:sea').isSea() === false"], { encoding: "utf8" });
  // A binary built without SEA support still has node:sea; --build-sea is what fails,
  // so probe it with a missing config and look for the "disabled" message.
  const probe = spawnSync(bin, ["--build-sea", path.join(workDir, "missing.json")], { encoding: "utf8" });
  return res.status === 0 && !/Single executable application is disabled/i.test(`${probe.stderr}${probe.stdout}`);
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFiles(full, base));
    else if (ent.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

async function main(): Promise<void> {
  const seaNodeVersion = nodeVersionOf(seaNode);
  const [major, minor] = seaNodeVersion.split(".").map(Number);
  if (major < 25 || (major === 25 && minor < 5)) {
    throw new Error(`Node ${seaNodeVersion} (${seaNode}) lacks --build-sea; use Node 25.5 or newer.`);
  }
  if (!fs.existsSync(path.join(webDist, "index.html"))) {
    throw new Error("dist/web is missing; run `npm run build:web` first.");
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  if (!supportsSea(seaNode)) {
    throw new Error(
      `${seaNode} was built without single-executable support (Homebrew's Node is). ` +
        "Download an official build from https://nodejs.org and rerun with BRAID_SEA_NODE=/path/to/node."
    );
  }

  // 1. Bundle the server into one CommonJS file.
  const bundlePath = path.join(workDir, "braid.cjs");
  await build({
    entryPoints: [path.join(root, "server", "standalone.ts")],
    outfile: bundlePath,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: `node${major}`,
    // ws loads these optional native speedups inside try/catch.
    external: ["bufferutil", "utf-8-validate"],
    define: { "process.env.BRAID_BUILD_VERSION": JSON.stringify(pkg.version) },
    logLevel: "warning",
    logOverride: { "empty-import-meta": "silent" },
  });

  // 2. Embed the web UI: every file under dist/web plus a manifest of their paths.
  const webFiles = listFiles(webDist);
  const manifestPath = path.join(workDir, "web-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(webFiles));
  const assets: Record<string, string> = { "web-manifest.json": manifestPath };
  for (const rel of webFiles) assets[`web/${rel}`] = path.join(webDist, rel);

  // 3. Build the executable.
  const seaConfigPath = path.join(workDir, "sea-config.json");
  fs.writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: bundlePath,
        output: outPath,
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
        assets,
      },
      null,
      2
    )
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.rmSync(outPath, { force: true });
  run(seaNode, ["--build-sea", seaConfigPath]);

  // 4. macOS refuses to run a modified binary until it is signed again (ad hoc).
  if (process.platform === "darwin") {
    run("codesign", ["--sign", "-", "--force", outPath]);
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  const mb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
  console.log(
    `\nBuilt ${path.relative(root, outPath)} (${mb} MB, Node ${seaNodeVersion}, ${webFiles.length} web assets)`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
