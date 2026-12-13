import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useFileViewer, type OpenFileRequest } from "./fileViewerContext";
import { useI18n } from "../lib/i18n";

function parseClickableFileCode(raw: string): { path: string; line?: number } | null {
  const s = raw.trim();
  if (!s || s.includes(" ") || s.startsWith("http://") || s.startsWith("https://")) return null;
  const lineMatch = s.match(/^(.+\.[a-zA-Z0-9]{1,8}):(\d+)(?::\d+)?$/);
  const candidate = lineMatch ? lineMatch[1] : s;
  const line = lineMatch ? Number(lineMatch[2]) : undefined;
  const looksLikeFile =
    /^(?:\.?\/|server\/|web\/|src\/|docs\/|scripts\/|tests\/|app\/|lib\/|\.braid\/|[A-Z0-9_-]+\.md$|package\.json$|tsconfig\.[a-z]+\.json$)/.test(
      candidate
    ) && /\.[a-zA-Z0-9]{1,8}$/.test(candidate);
  if (!looksLikeFile) return null;
  return { path: candidate, line };
}

interface Block {
  type: "code" | "text";
  lang?: string;
  content: string;
}

function splitMarkdownBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(src)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({ type: "text", content: src.slice(lastIndex, match.index) });
    }
    blocks.push({ type: "code", lang: match[1] || "text", content: match[2] });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < src.length) {
    blocks.push({ type: "text", content: src.slice(lastIndex) });
  }
  return blocks;
}

function renderInline(
  text: string,
  tr: (en: string, ko: string) => string,
  onOpenFile?: (req: OpenFileRequest | string) => void
): React.ReactNode[] {
  const tokens = text.split(
    /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\((?:https?|file):\/\/[^)\s]+\))/g
  );
  return tokens.map((tok, i) => {
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      const inner = tok.slice(1, -1);
      const parsedFile = onOpenFile ? parseClickableFileCode(inner) : null;
      if (parsedFile && onOpenFile) {
        return (
          <button
            key={i}
            type="button"
            onClick={() => onOpenFile(parsedFile)}
            className="rounded bg-raised px-1.5 py-0.5 font-mono text-[12px] text-accent border border-line hover:border-accent hover:underline cursor-pointer"
            title={tr(`Open ${parsedFile.path}`, `${parsedFile.path} 파일 열기`)}
          >
            {inner}
          </button>
        );
      }
      return (
        <code
          key={i}
          className="rounded bg-raised px-1.5 py-0.5 font-mono text-[12px] text-ink border border-line"
        >
          {inner}
        </code>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    const fileLinkMatch = tok.match(/^\[([^\]]+)\]\(file:\/\/([^)#\s]+)(?:#L(\d+)(?:-L?\d+)?)?\)$/);
    if (fileLinkMatch && onOpenFile) {
      const targetPath = decodeURIComponent(fileLinkMatch[2]);
      const targetLine = fileLinkMatch[3] ? Number(fileLinkMatch[3]) : undefined;
      return (
        <button
          key={i}
          type="button"
          onClick={() => onOpenFile({ path: targetPath, line: targetLine })}
          className="underline decoration-accent/50 underline-offset-2 text-accent hover:opacity-80 cursor-pointer"
          title={tr(`Open ${targetPath}`, `${targetPath} 파일 열기`)}
        >
          {fileLinkMatch[1]}
        </button>
      );
    }
    const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (linkMatch) {
      return (
        <a
          key={i}
          href={linkMatch[2]}
          target="_blank"
          rel="noreferrer"
          className="underline decoration-line-strong underline-offset-2 text-ink hover:text-accent transition-colors duration-150"
        >
          {linkMatch[1]}
        </a>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function renderTextBlock(
  content: string,
  keyPrefix: string,
  tr: (en: string, ko: string) => string,
  onOpenFile?: (req: OpenFileRequest | string) => void
): React.ReactNode[] {
  const lines = content.split("\n");
  const nodes: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // GFM Table detection: header line with pipes followed by separator row
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = parseTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim().length > 1) {
        rows.push(parseTableRow(lines[i]));
        i += 1;
      }
      nodes.push(
        <div
          key={`${keyPrefix}-tbl-${i}`}
          className="my-2.5 overflow-x-auto rounded-lg border border-line"
        >
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-line bg-canvas text-[11.5px] text-ink-3">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="whitespace-nowrap px-3 py-2 font-medium text-ink-2">
                    {renderInline(h, tr, onOpenFile)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-raised/40">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 align-top text-ink">
                      {renderInline(row[cIdx] ?? "", tr, onOpenFile)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (!trimmed) {
      nodes.push(<div key={`${keyPrefix}-sp-${i}`} className="h-1.5" />);
      i += 1;
      continue;
    }

    if (trimmed.startsWith("### ")) {
      nodes.push(
        <h4 key={`${keyPrefix}-h4-${i}`} className="pt-2 text-[14px] font-semibold text-ink">
          {renderInline(trimmed.slice(4), tr, onOpenFile)}
        </h4>
      );
    } else if (trimmed.startsWith("## ")) {
      nodes.push(
        <h3 key={`${keyPrefix}-h3-${i}`} className="pt-2 text-[15px] font-semibold text-ink">
          {renderInline(trimmed.slice(3), tr, onOpenFile)}
        </h3>
      );
    } else if (trimmed.startsWith("# ")) {
      nodes.push(
        <h2 key={`${keyPrefix}-h2-${i}`} className="pt-2 text-[16px] font-semibold text-ink">
          {renderInline(trimmed.slice(2), tr, onOpenFile)}
        </h2>
      );
    } else if (trimmed.startsWith("> ")) {
      nodes.push(
        <blockquote
          key={`${keyPrefix}-bq-${i}`}
          className="border-l-2 border-line-strong bg-canvas pl-3 py-1.5 text-[13px] text-ink-2 rounded-r"
        >
          {renderInline(trimmed.slice(2), tr, onOpenFile)}
        </blockquote>
      );
    } else if (/^[-*]\s+/.test(trimmed)) {
      nodes.push(
        <div key={`${keyPrefix}-ul-${i}`} className="flex gap-2 pl-1">
          <span className="text-ink-3 select-none">·</span>
          <span className="flex-1">
            {renderInline(trimmed.replace(/^[-*]\s+/, ""), tr, onOpenFile)}
          </span>
        </div>
      );
    } else if (/^\d+\.\s+/.test(trimmed)) {
      const m = trimmed.match(/^(\d+\.)\s+(.*)$/);
      nodes.push(
        <div key={`${keyPrefix}-ol-${i}`} className="flex gap-2 pl-1">
          <span className="font-mono text-[12px] text-ink-3 pt-0.5">{m?.[1]}</span>
          <span className="flex-1">{renderInline(m?.[2] ?? trimmed, tr, onOpenFile)}</span>
        </div>
      );
    } else {
      nodes.push(<p key={`${keyPrefix}-p-${i}`}>{renderInline(line, tr, onOpenFile)}</p>);
    }

    i += 1;
  }

  return nodes;
}

function CodeBlock({ lang, content }: { lang: string; content: string }) {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);
  const isDiff = lang === "diff";

  const copy = () => {
    navigator.clipboard?.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-line bg-deep">
      <div className="flex items-center justify-between border-b border-line bg-card px-3 py-1.5 text-[12px] text-ink-3">
        <span className="font-mono">{lang}</span>
        <button
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
          ) : (
            <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
          )}
          <span>{copied ? tr("Copied", "복사됨") : tr("Copy", "복사")}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-ink">
        {isDiff
          ? content.split("\n").map((line, idx) => {
              let cls = "text-ink-2";
              if (line.startsWith("+") && !line.startsWith("+++")) cls = "bg-accent/10 text-accent";
              else if (line.startsWith("-") && !line.startsWith("---")) cls = "bg-negative/10 text-negative";
              else if (line.startsWith("@@")) cls = "text-ink-3";
              return (
                <div key={idx} className={`px-1 ${cls}`}>
                  {line}
                </div>
              );
            })
          : content}
      </pre>
    </div>
  );
}

export function MarkdownView({ content }: { content: string }) {
  const { tr } = useI18n();
  const blocks = splitMarkdownBlocks(content || "");
  const { openFile } = useFileViewer();

  return (
    <div className="space-y-1.5 text-[14px] leading-[1.6] text-ink break-words">
      {blocks.map((block, bIdx) => {
        if (block.type === "code") {
          return <CodeBlock key={bIdx} lang={block.lang || "text"} content={block.content} />;
        }

        return (
          <div key={bIdx} className="space-y-1">
            {renderTextBlock(block.content, `b${bIdx}`, tr, openFile)}
          </div>
        );
      })}
    </div>
  );
}
