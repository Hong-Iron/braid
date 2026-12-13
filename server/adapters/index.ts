import { ClaudeAdapter } from "./claude.js";
import { HermesAdapter } from "./hermes.js";
import { AgyAdapter } from "./agy.js";
import { CodexAdapter } from "./codex.js";
import type { HarnessAdapter } from "./base.js";
import type { HarnessId, HarnessStatus } from "../types.js";

export class AdapterRegistry {
  private readonly adapters: Record<HarnessId, HarnessAdapter>;
  private statusCache: { expiresAt: number; statuses: HarnessStatus[] } | null = null;

  constructor() {
    this.adapters = {
      hermes: new HermesAdapter(),
      agy: new AgyAdapter(),
      claude: new ClaudeAdapter(),
      codex: new CodexAdapter(),
    };
  }

  get(id: HarnessId): HarnessAdapter {
    return this.adapters[id];
  }

  async detectAll(force = false): Promise<HarnessStatus[]> {
    const now = Date.now();
    if (!force && this.statusCache && this.statusCache.expiresAt > now) {
      return this.statusCache.statuses;
    }
    const statuses = await Promise.all([
      this.adapters.hermes.detectStatus(),
      this.adapters.agy.detectStatus(),
      this.adapters.claude.detectStatus(),
      this.adapters.codex.detectStatus(),
    ]);
    this.statusCache = {
      expiresAt: now + 30_000,
      statuses,
    };
    return statuses;
  }

  async isInstalled(id: HarnessId): Promise<boolean> {
    const statuses = await this.detectAll(false);
    return statuses.find((s) => s.id === id)?.installed ?? false;
  }
}
