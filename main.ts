import {
  FileSystemAdapter,
  FileView,
  Notice,
  Plugin,
  TFile,
  WorkspaceLeaf,
} from "obsidian";

const VIEW_TYPE = "html-webviewer";
const HTML_EXTENSIONS = ["html", "htm"];

type ElectronWebView = HTMLElement & {
  src: string;
  loadURL?: (url: string) => Promise<void>;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  executeJavaScript?: (code: string) => Promise<unknown>;
};

const NAV_PREFIX = "__HAWV_NAV__";
// Installed once per page load via executeJavaScript on dom-ready. We can't
// drive navigation from inside the guest (Obsidian's main process blocks
// will-navigate on guest webContents), so we intercept the click here, cancel
// it, and signal the URL back via console.log — the host's `console-message`
// listener parses the prefix and calls our own navigate().
const CLICK_INTERCEPTOR = `
  (function () {
    if (window.__hawvInstalled) return;
    window.__hawvInstalled = true;
    var PREFIX = ${JSON.stringify(NAV_PREFIX)};
    // Bubble phase so SPA frameworks that preventDefault in their own handlers
    // (also in bubble phase) win, and we only fire when no one else handles it.
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented) return;
      if (e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      var t = a.getAttribute('target');
      if (t && t !== '_self') return;
      var href = a.getAttribute('href') || '';
      // Pseudo-protocols aren't real navigation — let the browser handle them
      // (or do nothing for javascript: which already ran on the inline handler).
      if (/^(javascript|mailto|tel|sms|data):/i.test(href)) return;
      // Same-page hash anchors: native scroll-to-anchor behavior is fine, and
      // forcing a full reload via src= would be a regression.
      try {
        if (
          a.pathname === location.pathname &&
          a.search === location.search &&
          a.hash &&
          a.origin === location.origin
        ) return;
      } catch (_) {}
      e.preventDefault();
      console.log(PREFIX + a.href);
    }, false);

    // Catch JS-driven location changes so single-page apps that don't use
    // history.pushState still navigate. We can't patch location itself (it's
    // not configurable), but assignment to location.href / .assign / .replace
    // can be observed by patching the prototype methods.
    try {
      var origAssign = Location.prototype.assign;
      var origReplace = Location.prototype.replace;
      Location.prototype.assign = function (url) {
        console.log(PREFIX + new URL(url, location.href).href);
      };
      Location.prototype.replace = function (url) {
        console.log(PREFIX + new URL(url, location.href).href);
      };
    } catch (_) {}
  })();
`;

class HtmlWebView extends FileView {
  private webview: ElectronWebView | null = null;
  private urlInput: HTMLInputElement | null = null;
  private backBtn: HTMLButtonElement | null = null;
  private forwardBtn: HTMLButtonElement | null = null;
  private pendingUrl: string | null = null;

  getViewType() {
    return VIEW_TYPE;
  }

  getIcon() {
    return "globe";
  }

  getDisplayText() {
    return this.file?.basename ?? "HTML";
  }

  async onOpen() {
    try {
      const root = this.contentEl;
      root.empty();
      root.addClass("html-webviewer-root");

      const bar = root.createDiv({ cls: "html-webviewer-bar" });
      this.backBtn = bar.createEl("button", {
        text: "←",
        cls: "html-webviewer-btn",
      });
      this.forwardBtn = bar.createEl("button", {
        text: "→",
        cls: "html-webviewer-btn",
      });
      const reloadBtn = bar.createEl("button", {
        text: "↻",
        cls: "html-webviewer-btn",
      });
      this.urlInput = bar.createEl("input", {
        type: "text",
        cls: "html-webviewer-omnibox",
        attr: {
          placeholder: "file://… or ./relative/path.html or https://…",
          spellcheck: "false",
        },
      });

      const wrap = root.createDiv({ cls: "html-webviewer-wrap" });
      // <webview> is an Electron-only tag and unknown to HTMLElementTagNameMap,
      // so use document.createElement directly. Keep attributes minimal —
      // an unparseable `webpreferences` string can prevent attach.
      const wv = document.createElement("webview");
      wv.setAttribute("allowpopups", "");
      // disablewebsecurity lets file:// loads pull cross-directory subresources
      // and removes some same-origin restrictions Chromium would otherwise apply.
      wv.setAttribute("disablewebsecurity", "");
      wrap.appendChild(wv);
      this.webview = wv as unknown as ElectronWebView;

      this.urlInput.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const resolved = this.resolveAddress(this.urlInput!.value.trim());
        if (resolved) this.navigate(resolved);
      });

      this.backBtn.addEventListener("click", () => this.webview?.goBack?.());
      this.forwardBtn.addEventListener("click", () => this.webview?.goForward?.());
      reloadBtn.addEventListener("click", () => this.webview?.reload?.());

      const syncUrl = (e: Event) => {
        const url = (e as CustomEvent & { url?: string }).url;
        if (url && this.urlInput) this.urlInput.value = url;
        this.refreshNavButtons();
      };
      wv.addEventListener("did-navigate", syncUrl);
      wv.addEventListener("did-navigate-in-page", syncUrl);

      // If a link click would normally open a new window (target=_blank or
      // host-process new-window), navigate in-place instead.
      wv.addEventListener("new-window", (e: Event) => {
        const ev = e as Event & { url?: string };
        console.log("[hawv] new-window", ev.url);
        if (ev.url) {
          e.preventDefault();
          this.navigate(ev.url);
        }
      });

      // If a navigation starts (e.g. user clicks an in-frame link) and the
      // host process is blocking it, we still see the will-navigate fire —
      // re-issue it through our own navigate() so the page actually changes.
      wv.addEventListener("will-navigate", (e: Event) => {
        const ev = e as Event & { url?: string };
        console.log("[hawv] will-navigate", ev.url, "current:", this.webview?.src);
        if (ev.url && this.webview && ev.url !== this.webview.src) {
          // Avoid recursion: if we're navigating to a URL we initiated, let it through.
          // The recursion guard is "URL matches current src" above.
        }
      });

      wv.addEventListener("did-start-navigation", (e: Event) => {
        const ev = e as Event & { url?: string; isInPlace?: boolean; isMainFrame?: boolean };
        console.log("[hawv] did-start-navigation", ev.url, "main:", ev.isMainFrame);
      });

      wv.addEventListener("did-finish-load", () => {
        console.log("[hawv] did-finish-load src=", this.webview?.src);
      });

      wv.addEventListener("dom-ready", () => {
        console.log("[hawv] dom-ready src=", this.webview?.src);
        this.webview?.executeJavaScript?.(CLICK_INTERCEPTOR).catch((err) => {
          console.error("[hawv] click interceptor injection failed", err);
        });
      });

      // Mirror page console messages into Obsidian's DevTools console and pick
      // up navigation signals from our injected click interceptor.
      wv.addEventListener("console-message", (e: Event) => {
        const ev = e as Event & { level?: number; message?: string; line?: number; sourceId?: string };
        if (typeof ev.message === "string" && ev.message.startsWith(NAV_PREFIX)) {
          const url = ev.message.slice(NAV_PREFIX.length);
          console.log("[hawv] intercepted in-page nav →", url);
          this.navigate(url);
          return;
        }
        console.log(`[hawv:page] ${ev.message} (${ev.sourceId}:${ev.line})`);
      });

      // Diagnostics: surface failed loads so we can see why navigation aborts.
      wv.addEventListener("did-fail-load", (e: Event) => {
        const ev = e as Event & {
          errorCode?: number;
          errorDescription?: string;
          validatedURL?: string;
          isMainFrame?: boolean;
        };
        console.error("[hawv] did-fail-load", ev);
        // ERR_ABORTED (-3) is expected when a new navigation supersedes a
        // pending one — log but don't toast.
        if (ev.errorCode === -3) return;
        new Notice(
          `webview load failed: ${ev.errorDescription} (${ev.errorCode}) — ${ev.validatedURL}`,
        );
      });

      // If a file loaded before onOpen ran, navigate now.
      if (this.pendingUrl) {
        const url = this.pendingUrl;
        this.pendingUrl = null;
        // Defer one tick so the <webview> has attached.
        window.setTimeout(() => this.navigate(url), 0);
      }
    } catch (e) {
      console.error("[html-auto-webviewer] onOpen failed", e);
      new Notice(
        "html-auto-webviewer: onOpen failed — " + (e as Error).message,
      );
      throw e;
    }
  }

  async onLoadFile(file: TFile) {
    try {
      const adapter = this.app.vault.adapter;
      if (!(adapter instanceof FileSystemAdapter)) {
        new Notice("html-auto-webviewer: vault is not a local folder");
        return;
      }
      const url = "file://" + adapter.getFullPath(file.path);
      if (this.webview) {
        this.navigate(url);
      } else {
        this.pendingUrl = url;
      }
    } catch (e) {
      console.error("[html-auto-webviewer] onLoadFile failed", e);
      new Notice(
        "html-auto-webviewer: onLoadFile failed — " + (e as Error).message,
      );
      throw e;
    }
  }

  async onUnloadFile() {
    // Intentionally a no-op. Previously this set src="about:blank" to "clear"
    // the page, but when Obsidian reuses the leaf for a new HTML file the
    // unload/load sequence kicks off two navigations back-to-back, which
    // Chromium reports as ERR_ABORTED (-3) on the first one. onLoadFile's
    // new src= assignment is enough to replace the page.
  }

  private navigate(url: string) {
    if (this.urlInput) this.urlInput.value = url;
    if (!this.webview) {
      this.pendingUrl = url;
      return;
    }
    // `src` works regardless of attach state; loadURL throws synchronously
    // before the `dom-ready` event has fired on the <webview>. If the user
    // re-types the current URL we force a reload via reload() instead of
    // depending on src-change detection.
    if (this.webview.src === url) {
      this.webview.reload?.();
    } else {
      this.webview.src = url;
    }
  }

  private refreshNavButtons() {
    this.backBtn.disabled = !this.webview.canGoBack?.();
    this.forwardBtn.disabled = !this.webview.canGoForward?.();
  }

  private resolveAddress(input: string): string | null {
    if (!input) return null;

    // Already a full URL — pass through.
    if (/^[a-z][a-z0-9+.\-]*:\/\//i.test(input)) return input;

    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return null;

    // Resolve against current page if it's a file:// URL.
    const currentUrl = this.webview.src;
    if (currentUrl && currentUrl.startsWith("file://")) {
      try {
        return new URL(input, currentUrl).toString();
      } catch {
        /* fall through */
      }
    }

    // Otherwise resolve against the vault root.
    const base = "file://" + adapter.getBasePath() + "/";
    try {
      const stripped = input.replace(/^\/+/, "");
      return new URL(stripped, base).toString();
    } catch {
      return null;
    }
  }
}

export default class HtmlAutoWebViewerPlugin extends Plugin {
  async onload() {
    this.registerView(VIEW_TYPE, (leaf) => new HtmlWebView(leaf));
    this.registerExtensions(HTML_EXTENSIONS, VIEW_TYPE);
  }

  async onunload() {
    // Detach any open instances of our view so they don't linger as ghost leaves.
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }
}
