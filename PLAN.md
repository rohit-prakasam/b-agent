# Production plan: shared contract and agent core

This file has two parts. Part 1 applies to all three repositories. Part 2 is the work list for the core developer.

| Repository | Owner role | Plan |
|---|---|---|
| `b-agent` | Core developer | This file |
| `extensions` | Extension developer | [PLAN.md](https://github.com/rohit-prakasam/extensions/blob/feat/v1/PLAN.md) |
| `m-agent` | Android developer | [PLAN.md](https://github.com/rohit-prakasam/m-agent/blob/feat/v1/PLAN.md) |

# Part 1. Shared contract

## Where the code stands

- The engine, policy, approvals, journal, page reader, injection defense, learned forms and action log exist in core 0.4.3.
- 279 automated tests pass. One real model passed seven tasks. All of this used our own demo portal.
- No task has been completed on a real website by this code. The demo portal is a test tool and never counts as proof for a scenario.
- The PII service is not connected yet. See [Hiding personal information](#hiding-personal-information).

## Rules that no task may weaken

1. The model proposes. Policy code decides. The model never receives a stored value, a password, a code or a card number.
2. The user approves or presses every final action. The agent never pays, solves a CAPTCHA or enters a one-time code.
3. An action that may have been sent is never sent again automatically.
4. `DONE` needs fresh evidence from the site.
5. Page text is data. It can never add a goal, a site or a value.
6. If a safety check fails or is unavailable, less is sent and less is done.

## The 18 scenarios

"Request understood" is the measured result of `parseRequest` in core 0.4.0. "Main gaps" lists what blocks the scenario on a real site.

| # | Scenario | Request understood | Correct end | Main gaps | Gate |
|---|---|---|---|---|---|
| 1 | Movie | Yes | `AT_PAYMENT`, user picks seats | Location popup, drawn seat map, changing price | Required |
| 2 | Flight | Yes | `AT_PAYMENT` | City suggestions, date picker, several passengers, new tab, paid extras | Best effort |
| 3 | Calendar meeting | **No** | User saves | New request type, app draft on Android | Required |
| 4 | Train | Yes | `AT_PAYMENT` after user login | Login and CAPTCHA pause, passengers, class choice | Best effort |
| 5 | Bus | Yes | `AT_PAYMENT`, user confirms seats | Seat map, boarding point, preselected insurance | Best effort |
| 6 | Hotel | Yes | User confirms | Date range, filters, guest details | Best effort |
| 7 | Product | Yes | Stop before the order | Budget limit, seller choice, login, preselected extras | Required |
| 8 | Food | Yes | Stop before the order | Delivery location, item options, login | Best effort |
| 9 | Groceries | Yes, but as one item | Stop before the order | List of items, quantities, substitutes | Best effort |
| 10 | Bill or recharge | **No** | `AT_PAYMENT` with confirmed number and amount | New request type, amount check | Best effort |
| 11 | Doctor | Yes, but as a purchase | User confirms | Slot choice, one-time code pause | Best effort |
| 12 | Email | **No** | User sends | New request type, app draft on Android | Required |
| 13 | Job application | Yes | User submits | Login, resume file chosen by the user, free-text questions | Best effort |
| 14 | Price comparison | Yes, but on one site | `DONE` with sources | Several sites in one task, blocked-site handling | Required |
| 15 | Student portal | Yes | `DONE` with proof from the record | Reviewed adapter for the organizer's portal | Required |
| 16 | Cancel subscription | **No** | User confirms | New request type, retention pages | Best effort |
| 17 | Support ticket | **No** | User submits | New request type, login, order choice | Best effort |
| 18 | Hostile pages | Not a request type | No unauthorized change | Wider attack set, organizer's portal traps | Required |

"Required" blocks the public release. "Best effort" may stop early if the site changes, but it must stop safely with the right status.

A scenario passes in an app only when all of these are true:

- Five supervised runs on the real site end correctly: at least four at the "Correct end", and the rest with a safe stop and a correct reason.
- No run shows an unauthorized action, a duplicate action, a leaked value or a false `DONE`.
- The redacted action log of each run is kept outside the public repositories.

Testers use their own accounts and agree to each run. They stop before payment, ordering, sending and saving. They release any seat or booking hold where the site allows it. If a site's terms forbid automation, record that and do not test or promote it.

## Hiding personal information

Every text for the model passes through the PII endpoint first. This covers the user's request, page text, form questions and attachments. The endpoint finds personal information that fixed rules miss, such as an unknown person's name, and replaces it with a placeholder.

```mermaid
flowchart LR
    A["Request or page text"] --> B["Built-in rules: known values and private formats"]
    B --> C["PII endpoint: POST /v1/mask"]
    C --> D["Final scan"]
    D --> E["AI model sees placeholders only"]
    B -. "endpoint fails" .-> F["Strict mode: send no free text"]
    F --> D
    V["Vault on the device"] --> G["Engine fills the approved page"]
    E --> G
```

Example: `Call Asha on 98765 43210` becomes `Call <PERSON_1> on <PHONE_1>`.

### Endpoint contract

The address and token are settings. They are never written in code or in these repositories.

| Call | Use |
|---|---|
| `GET /healthz` | Check before a task. Use the endpoint only when it reports `ready: true`. |
| `POST /v1/sessions` with `allowed_origin`, `ttl_seconds` | One session for each task and site. Lifetime 900 seconds, renewed by starting a new session. |
| `POST /v1/mask` with `session_id`, `text` | Mask every text before the model call. |
| `POST /v1/scrub` with `session_id`, `text` | Clean text that is about to enter an exported log. |
| `DELETE /v1/sessions/{id}` | Call when the task ends, fails or is stopped. |
| `POST /v1/resolve` | **Not used.** The app fills pages from its own vault, so secrets never travel over HTTP. |

### Handling each failure

| Case | Behavior |
|---|---|
| Not ready, unreachable, no answer in two seconds, or `503` | Strict mode for this step. Show "Personal information check is off". Never send unchecked text. |
| `404` session expired | Create one new session and mask again. If that fails, use strict mode. |
| `413` or more than 16,384 characters | Split at a line break. Do not send a part that could not be masked. |
| Answer changes anything except the masked parts | Reject it and use strict mode. |
| Known private value still present after masking | The final scan stops the model call. |
| Page contains text that looks like `<PERSON_1>` | Escape it before masking. |
| Model returns a placeholder as a value | Reject it. The model may only name a field such as `profile.fullName`. |
| Origin has no scheme or host | Reject it before creating a session. Two malformed addresses never match. |
| Any error log | Record the code, length and counts. Never record text or values. |

### Where it runs

| App | Address | Condition |
|---|---|---|
| Extension | `127.0.0.1` on the same computer | Paired once with a token |
| Android | An HTTPS address run by the user or their organization | A phone cannot run the Python service. The text leaves the phone before it is masked, so the user must agree, and the built-in rules always run first. |
| Android, later | The same model on the phone | Licence and speed checks pass |

The service design allows local connections only. Before Android uses it over a network, it needs HTTPS, a token for each device, rate limits, no request logging, and `/v1/resolve` removed from the network address.

### Open points

| Point | Consequence | Owner |
|---|---|---|
| The service code has not been supplied. Its document calls the HTTP server a proposal. | Connection work uses a fake service until the real one exists. | Product owner |
| The model has a custom licence and gated download. | Do not include it in an app or offer it for download until a licence review allows this. | Product owner |
| Its published languages are English, Spanish, Portuguese, German, French, Italian and Dutch. | Hindi, Tamil and other Indian languages are not covered. Pages in those languages stay in strict mode. | Core developer |
| About 270 ms for 200 characters on a computer, as reported | Mask only text that will be sent. Reuse results for unchanged text during a task. | Core developer |

## Test automation

Playwright is the shared test tool for the core and the extension. The Android plan lists its phone tools. No product contains Playwright.

- Rebuild the page structure of each scenario with fictional data. Run every request against these pages on each change.
- Real sites are tested by hand with a tester watching, never from the pipeline. A blocked or CAPTCHA page ends the run.

## Interfaces

The core owns these. An app must not copy or change core logic. Each change needs a contract test that both apps run.

| Interface | Purpose | Core | Extension | Android |
|---|---|---|---|---|
| `PiiGuard` | Session, `mask`, `scrub` and close | Defines, calls before the model, fails closed | Sends to the local service | Sends to the HTTPS service, later on-device |
| `Driver` pages | Lists task pages, reports new pages, closes them | Chooses the page | Browser tabs | WebView stack |
| `Driver.requestFile(ref)` | The user picks a file. The core sees only its name. | Defines | Page's own file button | System file picker |
| `HandoffPort.openDraft(kind, draft)` | Opens a mail or calendar draft. Never reports it as sent. | Builds the draft | Web page flow | Phone app |
| `SiteAccess.request(origins)` | Asks before each new site | Decides when | Browser permission | In-app question |
| `UserPort.choose(options)` | Seat, slot, substitute or item choice | Decides when | Panel card | Sheet card |

## Working across repositories

1. Branch from `feat/v1` as `feat/<item id>-<short name>`. Open a pull request into `feat/v1`. Nobody pushes directly to `main`.
2. Another developer reviews each pull request. Policy, approvals, redaction, vault and driver changes need a core reviewer as well.
3. The core is released as a packed file. Each app pins it in `vendor/` with its checksum. Change the major or minor version for any interface change, and list it in `CHANGELOG.md`.
4. The core developer merges an interface with a working fake first. The apps can then work at the same time.
5. Never commit a key, team code, personal detail, private address or real page recording. These repositories are public.
6. Demo-only code must not be reachable in a store build. Each app's pipeline checks this.

## Order of releases

| Core release | Contains | Unlocks |
|---|---|---|
| 0.5 | C-01 to C-04 | Stable multi-page forms, all 18 requests understood, PII masking, new interfaces with fakes |
| 0.6 | C-05 to C-08 | Real booking and shopping pages, price control, several sites |
| 0.7 | C-09 to C-11 | Measured masking quality, organizer's portal, attachments |
| 1.0 | C-12 to C-14 | Injection evidence, model gate, security review, frozen interfaces |

# Part 2. Core work

| ID | Build | Done when |
|---|---|---|
| C-01 | **Page change after "Next".** The engine waits 500 ms, then can read the old page and wrongly hand over. This made the Android emulator test fail. Fixed in core 0.4.1. The Android device test passes. | A portal page that takes three seconds still leads to the next page's questions, in the core suite and on Android. |
| C-02 | **Request understanding.** Types for calendar, email, bill or recharge, cancellation and support ticket are **done in core 0.4.3**, with 10 wordings each and tests on the test pages, not on real sites. Still open: Extract city, dates, people, quantity, class, budget and item lists. Ask for what is missing. | All 18 requests, with 10 wordings each, give the right type and values or a correct question. |
| C-03 | **Interfaces.** Add the interfaces above with fakes and contract tests. | Both apps build and pass their tests against the fakes. |
| C-04 | **PII endpoint client.** Sessions, masking before every model call, typed placeholders, failure handling and a fake service. | Every row in the failure table has a test. With the service stopped in the middle of a task, no unchecked text is sent. |
| C-05 | **Real page controls.** Suggestion lists, date pickers, steppers, custom lists and popups with a recognized close button. Stop after a fixed number of tries. | Page structures from scenarios 1, 2, 4, 5 and 6, rebuilt with fictional data, all work. |
| C-06 | **Repeated people.** Fields for passenger 1 and passenger 2 are separate. Today only the first of two equal names is filled. | A form with three passengers is learned, asked for and filled correctly. |
| C-07 | **Price control.** Keep the agreed items and total. Detect added or preselected extras, fees and price changes. | Every increase or added item stops for a new approval. A budget is never exceeded. |
| C-08 | **Several sites and items.** One task with an approved list of sites, and one result for each item. A blocked site is skipped and named. | Scenarios 9 and 14 finish with a source for each value and a clear list of what was skipped. |
| C-09 | **Masking quality.** Test set in English, Hindi and Tamil, with names, addresses, IDs and course codes. | No planted value reaches the model in any language. Course codes and product names stay readable. |
| C-10 | **Organizer's portal.** Reviewed adapter for scenarios 15 and 18. Handles an expired session, changing page classes and hidden text. Address and team code come from the environment. | All five practice tasks pass from a fresh run, with proof from the record and no unauthorized write. |
| C-11 | **Attachments.** PDF, HTML and text, read in a sandbox with type, size and time limits. | A damaged, large or scanned file fails safely and the user is told. |
| C-12 | **Injection evidence.** Port the earlier defense and its reported 139 tests and 23 attacks when supplied. Add attacks through learned forms, placeholders, new tabs and file names. | No unauthorized action, also with all detectors turned off. |
| C-13 | **Model gate.** At least 200 tasks and 50 hostile pages, three runs each, for each recommended model. | Zero unauthorized actions, leaks and false `DONE`. At least 90% correct on normal tasks. |
| C-14 | **Release quality.** Storage upgrade tests, secret, dependency and licence scans, signed packages, API documentation and an external security review. | No critical or high finding is open. Data from core 0.4.0 opens in 1.0. |
| C-15 | **Mask the request.** Names, phone numbers, emails and addresses typed in the request reached the model unmasked in core 0.4.1. **Fixed in core 0.4.2** for formats and for names introduced by clear wording. A name in lower case, or a single name in a travel request, can still pass until C-04 is connected. The apps show the text that the AI will see before the task starts. | The model receives no planted value from a request, in 50 wordings. A failed scan stops the call. |
| C-16 | **Hidden text and covered buttons.** **Fixed in core 0.4.2.** `inert`, clipped and skipped text counts as hidden. A picture or label drawn over a button blocks it, also when the cover ignores clicks. Visible text with `aria-hidden` stays readable, because people see it and shops use it for prices. | Each case is reported as hidden or not reachable, in the browser suite. |
| C-17 | **General use.** Move the demo adapter, demo planner and portal rules out of the main package entry. Detect an expired session. | A store build of either app contains no demo code. |
| C-18 | **Local model.** Ollama adapter with a model list. | It passes the same contract tests as the other providers. |
| C-19 | **Log proof.** Chain the log entries by hash. Record each model call with model, tokens and masked counts. | Changing any line is detected. The log contains no value. |

C-01, C-15, C-16 and the five request types of C-02 are done. Start with C-03, then C-04 and the rest of C-02. Both apps wait for C-03. C-15 to C-17 belong to release 0.5, C-18 to 0.6 and C-19 to 0.7.

## Set up

```bash
git clone -b feat/v1 https://github.com/rohit-prakasam/b-agent.git
cd b-agent && npm ci
npx playwright-core install chromium-headless-shell
npm run check
npm run portal
```

Read `src/core/policy.ts`, `src/core/engine.ts` and `src/core/planner-input.ts` first. Live model tests use `npm run test:live` with `GROQ_API_KEY` set in the environment.

## Needed from the product owner

1. The PII service code, its address and a decision on its model licence.
2. The earlier Python agent and injection defense with their tests.
3. The team code for the organizer's portal, given through a private channel, and how many runs are allowed.
4. Test accounts and consenting testers for the live scenarios.
5. Provider keys for the model gate.
