![Pit Wall: who is waiting on you, who is working, every worktree](assets/cover.png)

<p align="center">
  <a href="#installation"><img src="https://img.shields.io/badge/Orca-1.4.259%2B-222222" alt="Orca 1.4.259+"></a>
  <a href="#installation"><img src="https://img.shields.io/badge/Orca_plugin-panel-4BC51D" alt="Orca plugin panel"></a>
  <a href="#contributing"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT license"></a>
</p>

# Pit Wall

**Who is waiting on you. Who is working. Every worktree.**

Run a few coding agents at once and the hard part stops being the code. One
asked a question ten minutes ago, another needs permission, a third finished
and is sitting idle, and you only notice when you go looking.

Pit Wall is a read-only side panel for Orca that answers that at a glance.
It draws every open agent session as an org chart (you → projects →
sessions), each state with its own icon, and tells you what to do next. Built around
"one task = one worktree = one session".

Let's get back to work 🙂

<p align="center">
  <a href="#features">🌟 Features</a> ·
  <a href="#installation">📲 Installation</a> ·
  <a href="#usage">🐒 Usage</a> ·
  <a href="#how-it-works">🔍 How it works</a> ·
  <a href="#permissions">🔒 Permissions</a> ·
  <a href="#contributing">❤️ Contributing</a>
</p>

<p align="center">
  <img src="assets/pit-wall-overview.png" alt="Pit Wall's overview: counters for sessions waiting, working and idle, an org chart of four projects with an icon per session state, and a What to do now list led by a permission request." width="420">
</p>

<a name="features"></a>

## 🌟 Features

- 🚦 **See every session's state:** permission, question, idle, done or working, each with its own icon and color. Only what needs you moves.
- 🗺 **Org chart:** you → projects → open sessions, with the projects that need you first.
- 🎯 **What to do now:** the sessions that have waited on you the longest, with their last message.
- 👀 **Put seen sessions aside:** finished ones you already opened (here or in Orca) stop counting as pending, until the agent moves again.
- 😴 **Catch stuck agents:** sessions Orca still calls "working" but that were cut off show up as idle, waiting on you.
- 🌳 **Every worktree, by project:** branch, PR state, checks and how many agents wait or work there.
- 🔀 **PRs that need you:** failing checks first, then running, ready for review and drafts.
- 🤖 **Orca Bots too:** a bot with an item in *Needs you* or a chat asking you something goes first under *What to do now*; one with a turn or a worker running shows as working. A click opens its chat.
- 🖥 **Paired servers too:** sessions and worktrees on the Orca servers you paired (`orca environment add`) show up next to this Mac's, as `repo @ server`.
- ⚡️ **Live:** refreshes every 5 s and instantly when an agent changes state.
- 🎨 **Native look:** uses Orca's theme, light and dark.

<a name="installation"></a>

## 📲 Installation

Needs **Orca 1.4.259** or later.

```sh
orca plugin install Juanpe/orca-pit-wall
```

Orca shows what the plugin can do and asks you to re-run the command with
`--approve <fingerprint>`. [What it asks for and why →](#permissions)

Then open the panel:

```sh
orca plugin open juanpe.pit-wall --panel pit-wall
```

Releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html);
Orca installs the newest `vX.Y.Z` tag. Update with `orca plugin update juanpe.pit-wall`.

<a name="usage"></a>

## 🐒 Usage

There are four tabs:

| Tab | What you get |
| --- | --- |
| 🗺 **Overview** | Six counters, the org chart and **What to do now** |
| 💬 **Sessions** | Everything waiting on you, everything working and, collapsed, the ones you already saw |
| 🌳 **Worktrees** | Every worktree grouped by project, most recent first, with branch, PR (`draft`, `open`, `merged`) and checks |
| 🔀 **PRs** | Every PR in your worktrees by what it needs: checks failing, checks running, ready for review, drafts and, collapsed, merged or closed |

Each session's state reads from its icon:

| Icon | State |
| --- | --- |
| 🔒 shakes | Needs permission |
| **?** tilts | Asked a question |
| ● still | Idle at the prompt |
| ✓ + `NEW` | Done, until you open it |
| ••• bounce | Working |

With *Reduce motion* turned on in macOS, nothing moves.

- **Click a session** → focuses its terminal. Headless workers (marked
  `WORKER`) have none, so it opens their worktree. Sessions and worktrees
  on a paired server are marked with its name and can't be opened from
  here yet (Orca has no call to show a paired server's worktree in this
  window): open them from Orca's sidebar.
- **Click a bot** (marked `BOT`) → opens its home and the chat of the item
  that needs you (or the chat that is asking, or running).
- **Click a session's `#123`** → opens its PR on GitHub. Only sessions whose
  worktree has a PR show it.
- **Click a worktree or a PR** → opens the worktree.
- **The worktree open in Orca** is marked with ▸ and a light fill, in the org
  chart and in Worktrees.
- **The header** says `● live · time`, and switches to `no data` if refreshing stops.

> 💡 Questions and permission prompts are never put aside as seen: they wait
> until you answer them.

<a name="how-it-works"></a>

## 🔍 How it works

- The plugin API (`workspace.list` with status and `agents.list` per
  workspace) is the source of truth: which worktrees and agents exist, and
  their state.
- What the API doesn't provide (PR and checks, session title, last message,
  tool in progress) the worker adds by running `orca worktree ps --json`
  (read-only, cached for 4 s). If that fails, the panel keeps working and
  warns that those details are missing.
- **Paired servers:** the API only lists this machine, so the worker also
  runs `orca environment list --json` and, for each paired server,
  `orca worktree ps --environment <id> --json`, and builds those
  worktrees from its answer, in projects named `repo @ server`. A server
  that fails or takes more than 3 s is left out of that round, with a line
  in the panel saying why, and after
  the first read the snapshot never waits for them: it uses the last
  answer while a new one is read.
- **Orca Bots:** every 10 s, in the background, the worker runs
  `orca bot list --json` and, per bot,
  `orca bot item list --bot <name> --status needs_you,in_progress --json`.
  A bot needs you when an item is in *Needs you* (and not snoozed) or one
  of its chats waits on a question or a permission; it is working when a
  chat is answering or a worker it dispatched runs. Its chats are the
  `orca_session_id:…` sessions of its home folder in `orca worktree ps`
  (a chat's id is its session's). One row per bot: a permission first,
  then the oldest item that needs you. A click runs
  `orca bot chats open <id> --bot <name> --focus` after opening the bot's
  home. Headless workers a bot dispatched still show as their own sessions.
- Agents without an open terminal (closed sessions) are left out, except
  headless workers Orca still runs (such as the ones a bot dispatches): their
  address is `orca_session_id:…` instead of a terminal, and they count like
  any other session, marked `WORKER`.
- **Idle:** the API sometimes still says "working" after a session was cut
  off without telling Orca (Esc, Ctrl-C, a half-finished exit). If
  `orca worktree ps` doesn't see that agent working, Pit Wall shows it as
  idle and waiting on you, which is where it really is.
- **Background tasks:** Orca also keeps a session "working" while it watches
  a background task, even one that never ends, such as Claude Code's watch on
  an artifact it published. When the agent's own turn is over, Pit Wall shows
  what that turn says: done, a question or a permission. While a subagent
  it launched is still working, the session stays in Working and shows
  what that subagent is doing.

<a name="permissions"></a>

## 🔒 Permissions

| Access | Why |
| --- | --- |
| `trusted-worker` | Its own Node process, to read Orca and run `orca worktree ps`, `orca environment list`, `orca bot list` and `orca bot item list` |
| `workspace:read` | List your worktrees and the agents in them |
| `agent:read` | Refresh the moment an agent changes state |
| `workspace:write` | Only `terminal.focus` and `workspace.open` (and `orca bot chats open` for a bot), when you click |
| `storage:own` | Only the list of sessions you already saw, in the plugin's own folder |

Pit Wall persists seen state and can focus terminals, open workspaces and bot chats, and open external URLs when clicked. The trusted worker has your account’s machine access; declared capabilities do not sandbox Node code. Disable it with
`orca plugin disable juanpe.pit-wall`, or remove it with
`orca plugin uninstall juanpe.pit-wall`, which also deletes its folder.

<a name="contributing"></a>

## ❤️ Contributing

Found a bug? Want another view? I'd love to hear about it.

- [Open an issue](https://github.com/Juanpe/orca-pit-wall/issues) with a screenshot.
- Suggest an improvement or send a pull request.

To work on it, load this folder as a development plugin:

```sh
orca plugin dev watch . --check --shot .orca/shots   # load and reload on save
orca plugin test . --json                             # src/*.test.ts
orca plugin shot local.pit-wall --width 320 --json    # screenshot of the panel
orca plugin dev request . snapshot --json             # what the worker sends the panel
npm ci --ignore-scripts && npm run typecheck                            # types (after `orca plugin types .`)
```

| File | What it does |
| --- | --- |
| `src/model.ts` | Joins API and CLI data and sorts the sections (pure, tested in `model.test.ts`) |
| `src/view.ts` | Groups by project, separates new from seen and sorts PRs (pure, tested in `view.test.ts`) |
| `src/worker.ts` | Reads Orca and answers `snapshot` and `open` |
| `panel/index.html`, `panel/app.ts` | The panel: HTML, CSS and the SVG org chart |

When you're done, `orca plugin dev unload .` removes the development copy.

## 👨🏻‍💻 Author

Made by [Juanpe Catalán](https://github.com/Juanpe).

<a name="license"></a>

## 👮🏻 License

Pit Wall is available under the [MIT license](LICENSE).

### Execution and review boundaries
The macOS packaged launcher is preferred over PATH. `PIT_WALL_ORCA_BIN` is a trusted operator/test override, never a setting to accept from a repository or remote server; it must point to a trusted executable. PATH fallback remains for non-macOS installations. `PIT_WALL_REMOTE_TIMEOUT_MS` accepts only 100–8000 ms, otherwise 3000 ms. CLI responses are limited to 2 MiB and CLI fan-out to four total calls across sources and navigation. Workspace write access remains necessary for navigation and is broader than the operations used here.

Seen storage version 2 resets old ambiguous keys instead of assigning them to a potentially wrong host. Finished sessions will appear new once after upgrade. Source warnings indicate partial results; bot items follow up to ten cursor pages (1000 items per bot), with an explicit incomplete warning at the bound. Install development tools using `npm ci --ignore-scripts`; TypeScript is pinned in the lockfile.

Validation: `npm run test:browser` uses an existing local Playwright Chromium installation and a synthetic Orca bridge; it never contacts the app. `npm run test:runtime` exercises the installed macOS Orca worker entry with synthetic parent IPC and fake CLI data, without starting a server. These are complementary checks, not a desktop-profile integration test. Source health includes last-success timestamps and stale indicators, and failed reads retain the last successful data.
