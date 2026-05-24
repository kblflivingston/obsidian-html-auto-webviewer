# Obsidian HTML Auto Web Viewer

Open `.html` / `.htm` files in your Obsidian vault inside a real Electron `<webview>` instead of having Obsidian punt them to the OS browser. Relative CSS / JS / images load. In-page link clicks navigate inside the view. The address bar accepts `file://` URLs and vault-relative paths.

## Why

Obsidian's built-in **Web Viewer** can browse arbitrary URLs but can't open a `.html` file from your vault. Existing community "HTML view" plugins render via `<iframe srcdoc>` or DOM injection, which means relative `./assets/style.css` and `./app.js` don't resolve. This plugin wraps each HTML file in a real `<webview>` with a `file://` URL, so subresources load the way they would in a normal browser.

## Install

### One-line install (recommended)

```sh
curl -fsSL https://raw.githubusercontent.com/kblflivingston/obsidian-html-auto-webviewer/main/install.sh | bash -s -- /path/to/your/vault
```

This downloads the latest release into `<vault>/.obsidian/plugins/html-auto-webviewer/` and enables it in `community-plugins.json`. Reload Obsidian afterwards.

### Manual

Download `manifest.json`, `main.js`, and `styles.css` from the [latest release](https://github.com/kblflivingston/obsidian-html-auto-webviewer/releases/latest) into `<vault>/.obsidian/plugins/html-auto-webviewer/`. Then enable in Settings → Community plugins.

### BRAT (beta channel)

Add `kblflivingston/obsidian-html-auto-webviewer` in the BRAT plugin's "Add beta plugin" dialog.

## What it does

1. Claims the `.html` / `.htm` extensions via `registerExtensions`, so Obsidian opens those files internally instead of via `shell.openExternal`.
2. Renders each file in a custom `FileView` that owns a `<webview>` pointed at `file:///<absolute-vault-path>/<file>`. Relative subresources resolve from there.
3. Injects a click interceptor into each loaded page that catches `<a href>` clicks (Obsidian blocks normal in-frame navigation on guest webContents) and re-issues them through the host so navigation actually happens.
4. Provides a minimal omnibox with back / forward / reload buttons. The omnibox accepts `https://…`, `file://…`, and vault-relative paths (`./samples/index.html`).

## Limitations

- `<form>` submissions are not intercepted — they're navigations and will be blocked.
- `location.href = '…'` assignment isn't observable; `location.assign(…)` and `location.replace(…)` are.
- Click interceptor is injected into the top-level document only — clicks inside nested `<iframe>`s won't be caught.
- Service workers don't register on `file://` (Chromium limitation, not specific to this plugin).
- Desktop-only — `<webview>` is an Electron tag, not available on mobile.

## Develop

```sh
git clone https://github.com/kblflivingston/obsidian-html-auto-webviewer
cd obsidian-html-auto-webviewer
npm install
npm run dev   # watch + rebuild on save
```

Then symlink (or copy) the directory into a test vault at `.obsidian/plugins/html-auto-webviewer/` and reload Obsidian after each rebuild.

## License

MIT
