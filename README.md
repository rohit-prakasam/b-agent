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

## Learned forms

After a verified task, the core saves a catalog entry for that site and task type. It is a graph: pages are nodes and navigation steps are edges. It has seven parts: form, navigation, workflow, extraction, action, verification and endpoint.

- **First task.** The agent asks for the fields of each page when it reaches that page. The user presses Next.
- **Later tasks.** The agent asks for every field before the first page. After the user confirms, it presses Next only if the page, label, address and fields equal the learned ones. Otherwise the user presses it. The final button always needs the user.
- **Privacy.** The catalog holds field names, never values. Values stay in the app's encrypted storage. The model sees names such as `profile.fullName`.

`toJsonl(run, events)` returns the action log with one JSON object per line. Filled values are always `null`.

The production plan and open work are in [PLAN.md](PLAN.md). The full technical document for all three projects is [word_for_presention.md](word_for_presention.md).
