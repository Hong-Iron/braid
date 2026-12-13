import type { ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { SETTINGS_SECTIONS, type NavTab } from "./Sidebar";

interface SettingsShellProps {
  active: NavTab;
  onSelect: (tab: NavTab) => void;
  children: ReactNode;
}

/** Settings frame: a tab bar for General, Scheduler, Sessions, Skills & Verify, and Projects & MCP. */
export function SettingsShell({ active, onSelect, children }: SettingsShellProps) {
  const { tr } = useI18n();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line px-6 pt-4">
        <div className="text-[12px] text-ink-3">{tr("Settings", "설정")}</div>
        <nav role="tablist" aria-label={tr("Settings sections", "설정 항목")} className="mt-2 flex gap-1 overflow-x-auto">
          {SETTINGS_SECTIONS.map((section) => {
            const Icon = section.icon;
            const selected = section.id === active;
            return (
              <button
                key={section.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelect(section.id)}
                className={`-mb-px inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium transition-colors duration-150 ${
                  selected
                    ? "border-accent text-ink"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                {tr(section.en, section.ko)}
              </button>
            );
          })}
        </nav>
      </div>
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    </div>
  );
}
