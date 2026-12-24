# Privacy Policy — OpenCode Inspector

**Last updated:** 24 December 2026

OpenCode Inspector is a Chrome extension that provides a sidebar workspace for talking to OpenCode, a local AI coding assistant that you run on your own computer.

## What the extension handles

To provide its features, the extension processes the following information **on your device**:

- **Settings and session metadata** you create in the sidebar (session titles, timestamps, selected model, detected project folder path, bridge connection URL and token). These are stored locally in Chrome extension storage (`chrome.storage.local`).
- **Conversation history and execution logs** (your instructions, assistant replies, tool calls, token usage, and change summaries). These are cached locally in the browser's IndexedDB.
- **Information about an element you choose to inspect** on a web page: its HTML tag, id, classes, CSS selector, a short visible text snippet, its page URL and title, and — only when you attach it — a small screenshot of that element. This information is collected only when you click "Pilih elemen" and select an element.
- **Project location information**: the extension reads the active page URL and sends it to the Local Bridge on your computer so the bridge can locate the matching local project folder and detect its framework and development server URL. The resulting project path and metadata are cached locally. The bridge reads files such as `package.json`, `composer.json`, and framework marker files inside that folder for detection only.

## Where information goes

- The extension sends your instructions, optionally attached page-element context, and settings **only to the Local Bridge** process running on your own computer (`127.0.0.1`), which you start yourself. The bridge token and configuration are stored on your computer at `~/.opencode-inspector/bridge.json`.
- The Local Bridge forwards your instructions to the OpenCode service running on your own computer. OpenCode may in turn send prompts to the AI model provider that **you** configured in OpenCode. That processing is governed by your own OpenCode configuration and the terms of the provider you chose.
- The extension does **not** send any information to the extension's developer, and does **not** include analytics, telemetry, advertising, or tracking.
- No data is sold or shared with third parties by the extension.

## Visual element highlight

While OpenCode is working on a selected element, the extension displays a highlight overlay over that element on the target page and keeps it active across page reloads until the run finishes, fails, or is stopped. The overlay is positioned using the CSS selector of the element you selected and is removed automatically when processing ends.

## Data retention and deletion

All session data is stored locally on your device. You can delete individual sidebar sessions using the delete action (which removes the local copy). Removing the extension from Chrome deletes its local storage. Conversations that exist inside OpenCode remain in your OpenCode installation until you delete them there. Bridge configuration, project detection cache, and preferences can be removed by deleting the `~/.opencode-inspector` folder on your computer.

## Permissions explained

- **sidePanel**: shows the extension's main workspace in Chrome's side panel.
- **storage**: keeps your settings, sessions, and cached conversation history on your device.
- **tabs**: identifies the active tab so the sidebar can offer element selection, follow the active page for project detection, and open detected development URLs.
- **scripting**: injects the element picker when you click to pick an element, and injects the processing highlight overlay on the target page while OpenCode works on your selected element.
- **Access to `http://localhost/*` and `http://127.0.0.1/*`**: required for local development pages and the Local Bridge connection.
- **Optional access to other websites**: requested at the moment you pick an element on a non-local website; you may decline.

## Security

The Local Bridge listens only on the loopback interface (`127.0.0.1`) and requires a random token that is generated locally and stored on your machine. Your OpenCode credentials and AI provider API keys are never given to the extension. The extension does not execute remote code and renders assistant markdown without raw HTML.

## Contact

Questions about this policy can be raised in the project's issue tracker: https://github.com/mahdikur/opencode-web-inspector/issues
