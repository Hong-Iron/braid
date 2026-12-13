import { execFile } from "node:child_process";
import os from "node:os";

export type FolderPickResult = { path: string } | { cancelled: true } | { error: string };

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10 * 60 * 1000, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** AppleScript string literal (double quotes and backslashes escaped). */
function asString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Opens the operating system's own folder chooser (Finder on macOS, the shell dialog on
 * Windows, zenity/kdialog on Linux) and returns the absolute path the user picked.
 * Only reachable through the loopback-only API, so the dialog always appears on the
 * machine Braid runs on.
 */
export async function pickFolder(prompt = "Choose a project folder", startIn = os.homedir()): Promise<FolderPickResult> {
  if (process.platform === "darwin") {
    const script =
      `set p to POSIX path of (choose folder with prompt ${asString(prompt)} default location (POSIX file ${asString(startIn)}))\n` +
      `return p`;
    // `activate` brings osascript's own dialog in front of the browser; it targets no other
    // app, so macOS asks for no Automation permission.
    const res = await run("osascript", ["-e", "activate", "-e", script]);
    if (res.code === 0) return { path: res.stdout.trim().replace(/\/$/, "") || "/" };
    if (/-128|User canceled/i.test(res.stderr)) return { cancelled: true };
    return { error: res.stderr.trim() || "Folder dialog failed" };
  }

  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
      `$d.Description = '${prompt.replace(/'/g, "''")}'`,
      `$d.SelectedPath = '${startIn.replace(/'/g, "''")}'`,
      "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath } else { exit 3 }",
    ].join("; ");
    const res = await run("powershell.exe", ["-NoProfile", "-STA", "-Command", ps]);
    if (res.code === 0) return { path: res.stdout.trim() };
    if (res.code === 3) return { cancelled: true };
    return { error: res.stderr.trim() || "Folder dialog failed" };
  }

  for (const [cmd, args] of [
    ["zenity", ["--file-selection", "--directory", `--title=${prompt}`, `--filename=${startIn}/`]],
    ["kdialog", ["--getexistingdirectory", startIn, "--title", prompt]],
  ] as const) {
    const res = await run(cmd, [...args]);
    if (res.code === 0) return { path: res.stdout.trim() };
    if (res.code === 1) return { cancelled: true };
    // ENOENT (code -1) -> try the next tool
  }
  return { error: "No folder dialog available (install zenity or kdialog), type the path instead." };
}
