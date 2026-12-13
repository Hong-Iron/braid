import { createElement, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from "lucide-react";
import { useI18n } from "../../lib/i18n";

/** In the desktop app the page renders in an Electron <webview>; in a browser, an iframe. */
const IN_DESKTOP_APP = typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

interface WebviewElement extends HTMLElement {
  src: string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  getURL(): string;
}

function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(v)) return `http://${v}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(v)) return `https://${v}`;
  return `https://www.google.com/search?q=${encodeURIComponent(v)}`;
}

/** A small web browser for docs and local dev servers (e.g. localhost:3000). */
export function BrowserPane() {
  const { tr } = useI18n();
  const [url, setUrl] = useState("");
  const [address, setAddress] = useState("");
  const [nav, setNav] = useState({ back: false, forward: false });
  const viewRef = useRef<WebviewElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const el = viewRef.current;
    if (!IN_DESKTOP_APP || !el) return;
    const sync = () => {
      try {
        const current = el.getURL();
        setAddress(current);
        setNav({ back: el.canGoBack(), forward: el.canGoForward() });
      } catch {
        // not attached yet
      }
    };
    el.addEventListener("did-navigate", sync);
    el.addEventListener("did-navigate-in-page", sync);
    return () => {
      el.removeEventListener("did-navigate", sync);
      el.removeEventListener("did-navigate-in-page", sync);
    };
  }, [url]);

  const go = (raw: string) => {
    const next = normalizeUrl(raw);
    if (!next) return;
    setAddress(next);
    if (url && IN_DESKTOP_APP && viewRef.current) viewRef.current.src = next;
    setUrl(next);
  };

  const btn =
    "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-card hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go(address);
        }}
        className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2"
      >
        {IN_DESKTOP_APP && (
          <>
            <button type="button" className={btn} disabled={!nav.back} onClick={() => viewRef.current?.goBack()} aria-label={tr("Back", "뒤로")}>
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <button type="button" className={btn} disabled={!nav.forward} onClick={() => viewRef.current?.goForward()} aria-label={tr("Forward", "앞으로")}>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </>
        )}
        <button
          type="button"
          className={btn}
          disabled={!url}
          onClick={() => {
            if (IN_DESKTOP_APP) viewRef.current?.reload();
            else if (frameRef.current) frameRef.current.src = url;
          }}
          aria-label={tr("Reload", "새로고침")}
        >
          <RotateCw className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          placeholder={tr("URL or localhost:3000", "URL 또는 localhost:3000")}
          aria-label={tr("Address", "주소")}
          spellCheck={false}
          className="surface-input h-7 min-w-0 flex-1 px-2.5 font-mono text-[12px]"
        />
        <a
          href={url || undefined}
          target="_blank"
          rel="noreferrer"
          aria-disabled={!url}
          className={`${btn} ${url ? "" : "pointer-events-none opacity-40"}`}
          aria-label={tr("Open in your browser", "기본 브라우저에서 열기")}
          title={tr("Open in your browser", "기본 브라우저에서 열기")}
        >
          <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
        </a>
      </form>

      <div className="relative min-h-0 flex-1 bg-white">
        {!url ? (
          <div className="flex h-full items-center justify-center bg-deep p-6 text-center text-[12.5px] text-ink-3">
            {tr(
              "Open docs or a local dev server (localhost:3000) next to the chat.",
              "문서나 로컬 개발 서버(localhost:3000)를 채팅 옆에서 엽니다."
            )}
          </div>
        ) : IN_DESKTOP_APP ? (
          createElement("webview", {
            ref: viewRef,
            src: url,
            partition: "persist:braid-browser",
            style: { width: "100%", height: "100%" },
          })
        ) : (
          <>
            <iframe
              ref={frameRef}
              src={url}
              title={tr("Web page", "웹 페이지")}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className="h-full w-full border-0"
            />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-deep/90 px-3 py-1.5 text-[11px] text-ink-3">
              {tr(
                "Many sites refuse to load inside a page; use the desktop app or open them in your browser.",
                "많은 사이트가 페이지 안에서 열리지 않습니다. 데스크톱 앱을 쓰거나 기본 브라우저에서 여세요."
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
