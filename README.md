# b-agent

Shared core for a web agent. The model proposes a step, policy code decides, the user approves or presses, and the result is checked on the site.

Used by [extensions](https://github.com/rohit-prakasam/extensions) and [m-agent](https://github.com/rohit-prakasam/m-agent). They install a packed release of this repository and never edit it.

| Folder | Contents |
|---|---|
| `src/core` | Policy, evidence, approvals, journal, injection defense, redaction, engine |
| `src/page-reader` | Reads and operates a page. Runs in an isolated script world. |
| `src/llm` | Anthropic, OpenAI, Gemini, OpenAI-compatible and demo planners |
| `src/storage` | Memory, IndexedDB and SQLite storage |
| `demo-portal` | Local site with fictional data and deliberate traps |

## Commands

```bash
npm ci
npm run check      # types, tests, build
npm run portal     # http://127.0.0.1:4173
npm pack           # release file for the apps
```

Browser tests need Playwright's headless browser: `npx playwright-core install chromium-headless-shell`.

## Limits

- Injection detection can miss an attack. Permission never depends on it.
- The page reader cannot see script-only submit handlers, closed shadow roots or the content of embedded frames.
- PDF reading is not implemented.
