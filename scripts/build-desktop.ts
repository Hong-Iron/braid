/**
 * Builds the Braid desktop app (Electron) for the current platform:
 *
 *   npm run build:desktop
 *     -> release/desktop/Braid-darwin-arm64/Braid.app        (macOS)
 *     -> release/Braid-app-<version>-<platform>-<arch>.zip|.tar.gz + .sha256
 *
 * The server is bundled into one CommonJS file and runs inside the app's main process;
 * the web UI ships as an extra resource. macOS builds are ad hoc signed.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { packager } from "@electron/packager";

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
  version: string;
};
const electronVersion = (
  JSON.parse(fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")) as {
    version: string;
  }
).version;
const webDist = path.join(root, "dist", "web");
const stage = path.join(root, "release", ".desktop-stage");
const outDir = path.join(root, "release", "desktop");
const platform = process.platform as "darwin" | "win32" | "linux";
const arch = process.arch as "arm64" | "x64";
if (!["darwin", "win32", "linux"].includes(platform) || !["arm64", "x64"].includes(arch)) {
  throw new Error(`Unsupported build host ${process.platform}-${process.arch}`);
}

function run(cmd: string, args: string[], cwd?: string): void {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited with ${res.status ?? res.signal}`);
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(webDist, "index.html"))) {
    throw new Error("dist/web is missing; run `npm run build:web` first.");
  }
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  // 1. Bundle the main process (server included).
  await build({
    entryPoints: [path.join(root, "desktop", "main.ts")],
    outfile: path.join(stage, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "bufferutil", "utf-8-validate"],
    define: { "process.env.BRAID_BUILD_VERSION": JSON.stringify(pkg.version) },
    logLevel: "warning",
    logOverride: { "empty-import-meta": "silent" },
  });
  fs.writeFileSync(
    path.join(stage, "package.json"),
    JSON.stringify(
      { name: "braid", productName: "Braid", version: pkg.version, author: "Braid contributors", main: "main.cjs" },
      null,
      2
    )
  );

  // 2. Package with the Electron runtime.
  fs.rmSync(outDir, { recursive: true, force: true });
  const icon = path.join(root, "desktop", "icons", platform === "win32" ? "icon.ico" : "icon.icns");
  const [appDir] = await packager({
    dir: stage,
    out: outDir,
    name: "Braid",
    executableName: platform === "linux" ? "braid" : "Braid",
    platform,
    arch,
    electronVersion,
    appVersion: pkg.version,
    appBundleId: "io.github.hong-iron.braid",
    appCategoryType: "public.app-category.developer-tools",
    win32metadata: { CompanyName: "Braid contributors", ProductName: "Braid", FileDescription: "Braid" },
    icon: platform === "linux" ? undefined : icon,
    extraResource: [webDist],
    asar: true,
    overwrite: true,
    prune: false,
    quiet: true,
  });
  if (platform === "linux") {
    fs.copyFileSync(path.join(root, "desktop", "icons", "icon.png"), path.join(appDir, "braid.png"));
  }

  // 3. macOS refuses a modified Electron bundle until it is signed again (ad hoc).
  if (platform === "darwin") {
    run("codesign", ["--force", "--deep", "--sign", "-", path.join(appDir, "Braid.app")]);
  }

  // 4. Archive + checksum, as attached to GitHub releases.
  // GitHub treats asset names case-insensitively, so this must differ from the CLI's "braid-…".
  const base = `Braid-app-${pkg.version}-${platform}-${arch}`;
  const archive =
    platform === "linux" ? path.join(root, "release", `${base}.tar.gz`) : path.join(root, "release", `${base}.zip`);
  fs.rmSync(archive, { force: true });
  if (platform === "darwin") {
    run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", "Braid.app", archive], appDir);
  } else if (platform === "win32") {
    // Windows' own bsdtar writes zip files (Git's GNU tar would not).
    const winTar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    run(winTar, ["-a", "-c", "-f", archive, "-C", outDir, path.basename(appDir)]);
  } else {
    run("tar", ["-czf", archive, "-C", outDir, path.basename(appDir)]);
  }
  const hash = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  fs.writeFileSync(`${archive}.sha256`, `${hash}  ${path.basename(archive)}\n`);

  fs.rmSync(stage, { recursive: true, force: true });
  const mb = (fs.statSync(archive).size / 1024 / 1024).toFixed(1);
  console.log(`\nBuilt ${path.relative(root, appDir)}`);
  console.log(`      ${path.relative(root, archive)} (${mb} MB, Electron ${electronVersion})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
