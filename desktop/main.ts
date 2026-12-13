/**
 * Braid desktop app (Electron). Runs the Braid server inside the app process on a
 * loopback port and shows the cockpit in its own window instead of a browser tab.
 *
 *   Braid.app                  open the cockpit window
 *   Braid.app/.../Braid mcp-bridge   run the stdio MCP bridge (what CLIs launch); no window
 *
 * Data lives in ~/.braid/data, shared with the `braid` CLI.
 */
import { app, BrowserWindow, Menu, shell, dialog } from "electron";
import net from "node:net";
import path from "node:path";

process.env.BRAID_STANDALONE = "1";
if (!process.env.BRAID_WEB_DIR) {
  process.env.BRAID_WEB_DIR = app.isPackaged
    ? path.join(process.resourcesPath, "web")
    : path.resolve(__dirname, "..", "web");
}

const PREFERRED_PORTS = Array.from({ length: 20 }, (_, i) => 4310 + i);

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

/** A fixed port keeps the page origin (and its saved UI state) stable between launches. */
async function pickPort(): Promise<number> {
  for (const p of PREFERRED_PORTS) {
    if (await portIsFree(p)) return p;
  }
  throw new Error("Ports 4310-4329 are all in use");
}

let mainWindow: BrowserWindow | null = null;
let appUrl = "";

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "Braid",
    backgroundColor: "#0b0b0c",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The Workspace's Browser panel renders pages in a <webview>.
      webviewTag: true,
    },
  });
  mainWindow = win;
  win.once("ready-to-show", () => win.show());
  // Keep the window titled "Braid" rather than the page's longer <title>.
  win.on("page-title-updated", (event) => event.preventDefault());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Links to anything but the cockpit (release notes, docs) open in the default browser.
  const isAppUrl = (url: string) => url === appUrl || url.startsWith(`${appUrl}/`);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isAppUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  // Browser-panel pages get no Node, no preload, and only http(s) URLs.
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete (webPreferences as { preload?: string }).preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (!/^https?:/i.test(params.src || "")) event.preventDefault();
  });
  win.webContents.on("did-attach-webview", (_event, guest) => {
    // Pop-ups from a page open in the default browser rather than new Braid windows.
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    guest.on("will-navigate", (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    });
  });

  void win.loadURL(appUrl);
}

function buildMenu(): void {
  const isMac = process.platform === "darwin";
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "Braid on GitHub",
          click: () => void shell.openExternal("https://github.com/Hong-Iron/braid"),
        },
        {
          label: "Release Notes",
          click: () => void shell.openExternal("https://github.com/Hong-Iron/braid/releases"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function runCockpit(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (!mainWindow) {
      if (appUrl) createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.setName("Braid");
  await app.whenReady();
  buildMenu();

  try {
    const port = await pickPort();
    const { startBraidServer } = await import("../server/index.js");
    await startBraidServer(port);
    appUrl = `http://127.0.0.1:${port}`;
  } catch (err) {
    dialog.showErrorBox("Braid could not start", err instanceof Error ? err.message : String(err));
    app.quit();
    return;
  }

  createWindow();
  app.on("activate", () => {
    if (!mainWindow) createWindow();
  });
  // On macOS the app (and its schedulers) keep running with no window, like other Mac apps.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

async function runBridge(): Promise<void> {
  app.dock?.hide();
  const { runMcpBridgeStdio } = await import("../server/mcp-bridge.js");
  runMcpBridgeStdio();
  process.stdin.on("end", () => app.quit());
}

if (process.argv.includes("mcp-bridge")) {
  void runBridge();
} else if (process.argv.includes("--version")) {
  void import("../server/runtime.js").then((r) => {
    console.log(r.getAppVersion());
    app.quit();
  });
} else {
  void runCockpit();
}
