import { useEffect, useRef, useState } from "react";
import { Eraser, Square } from "lucide-react";
import { useI18n } from "../../lib/i18n";

const END_MARK = "\u001eBRAID_END ";

interface Entry {
  id: number;
  cwd: string;
  command: string;
  output: string;
  exitCode: number | null | undefined; // undefined while running
}

interface TerminalPaneProps {
  /** Folder new sessions start in (the project or its worktree). */
  initialCwd: string;
}

function shortCwd(cwd: string): string {
  const m = cwd.match(/^\/Users\/[^/]+(\/.*)?$/);
  return m ? `~${m[1] ?? ""}` : cwd;
}

/**
 * A command terminal in the project folder. Each command runs in a login shell on this
 * machine and streams its output; `cd` carries over. Not a full TTY: interactive
 * full-screen programs and password prompts are not supported.
 */
export function TerminalPane({ initialCwd }: TerminalPaneProps) {
  const { tr } = useI18n();
  const [cwd, setCwd] = useState(initialCwd);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const running = entries.some((e) => e.exitCode === undefined);

  useEffect(() => {
    setCwd(initialCwd);
  }, [initialCwd]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [entries]);

  const run = async (command: string) => {
    const id = nextId.current++;
    setEntries((prev) => [...prev.slice(-199), { id, cwd, command, output: "", exitCode: undefined }]);
    setHistory((h) => (h[h.length - 1] === command ? h : [...h, command].slice(-200)));
    setHistoryIdx(null);
    if (command.trim() === "clear") {
      setEntries([]);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const append = (text: string) =>
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, output: e.output + text } : e)));
    let exitCode: number | null = null;
    try {
      const res = await fetch("/api/terminal/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Braid-Terminal": "1" },
        body: JSON.stringify({ command, cwd }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        append(`${await res.text()}\n`);
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const mark = buf.indexOf(END_MARK);
          if (mark >= 0) {
            append(buf.slice(0, mark).replace(/\n$/, ""));
            try {
              const result = JSON.parse(buf.slice(mark + END_MARK.length).trim()) as {
                exitCode: number | null;
                cwd: string;
              };
              exitCode = result.exitCode;
              if (result.cwd) setCwd(result.cwd);
            } catch {
              // ignore a malformed trailer
            }
            buf = "";
            break;
          }
          // keep a possible partial marker for the next chunk
          const hold = buf.lastIndexOf("\u001e");
          if (hold >= 0) {
            append(buf.slice(0, hold));
            buf = buf.slice(hold);
          } else {
            append(buf);
            buf = "";
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) append(`${err instanceof Error ? err.message : String(err)}\n`);
      else append(`\n^C\n`);
    } finally {
      abortRef.current = null;
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, exitCode: exitCode ?? 130 } : e)));
      inputRef.current?.focus();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-deep font-mono text-[12px]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-[11.5px] text-ink-3">
        <span className="min-w-0 flex-1 truncate" title={cwd}>
          {shortCwd(cwd)}
        </span>
        {running && (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-negative hover:bg-card"
          >
            <Square className="h-3 w-3" strokeWidth={1.5} />
            {tr("Stop", "중지")}
          </button>
        )}
        <button
          type="button"
          onClick={() => setEntries([])}
          aria-label={tr("Clear terminal", "터미널 지우기")}
          title={tr("Clear", "지우기")}
          className="rounded p-1 hover:bg-card hover:text-ink"
        >
          <Eraser className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </div>

      <div
        ref={scrollRef}
        onClick={() => inputRef.current?.focus()}
        className="min-h-0 flex-1 overflow-auto px-3 py-2 leading-relaxed"
      >
        {entries.length === 0 && (
          <div className="text-ink-3">
            {tr(
              "Runs commands in this project's folder. Interactive full-screen programs (vim, top) and password prompts aren't supported.",
              "이 프로젝트 폴더에서 명령을 실행합니다. vim·top 같은 전체 화면 프로그램과 비밀번호 입력은 지원하지 않습니다."
            )}
          </div>
        )}
        {entries.map((e) => (
          <div key={e.id} className="mb-2">
            <div className="text-ink-2">
              <span className="text-ink-3">{shortCwd(e.cwd)}</span> <span className="text-accent">❯</span>{" "}
              <span className="text-ink">{e.command}</span>
            </div>
            {e.output && <pre className="whitespace-pre-wrap break-all text-ink-2">{e.output}</pre>}
            {e.exitCode !== undefined && e.exitCode !== 0 && (
              <div className="text-[11px] text-negative">exit {e.exitCode}</div>
            )}
          </div>
        ))}
      </div>

      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          const cmd = input.trim();
          if (!cmd || running) return;
          setInput("");
          void run(cmd);
        }}
        className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2"
      >
        <span className="text-accent">❯</span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "c" && e.ctrlKey && running) {
              e.preventDefault();
              abortRef.current?.abort();
            } else if (e.key === "ArrowUp" && history.length) {
              e.preventDefault();
              const i = historyIdx === null ? history.length - 1 : Math.max(0, historyIdx - 1);
              setHistoryIdx(i);
              setInput(history[i]);
            } else if (e.key === "ArrowDown" && historyIdx !== null) {
              e.preventDefault();
              const i = historyIdx + 1;
              if (i >= history.length) {
                setHistoryIdx(null);
                setInput("");
              } else {
                setHistoryIdx(i);
                setInput(history[i]);
              }
            }
          }}
          disabled={running}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          aria-label={tr("Terminal command", "터미널 명령")}
          placeholder={running ? tr("Running… (Ctrl+C to stop)", "실행 중… (Ctrl+C로 중지)") : ""}
          className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-3"
        />
      </form>
    </div>
  );
}
