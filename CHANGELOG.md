# Changelog

All notable changes to Capka are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

> **⚠ Breaking — stop the old platform container before starting this release (no rolling or side-by-side deploy): after migrations `0083`–`0085` an old container on the same database can rename or delete a main conversation.**

### Added
- The conversation header names what a waiting card asks for (the ask card's question, or what an approval would do and in which app), cut to one line.
- A file tile for a path an earlier reply already showed reads "Updated · HH:MM" ("updated" in a multi-file card), derived from the transcript.
- System prompt: work-done replies end with one sentence on what was not done or touched; "what do you remember about me" lists memory by topic with a link to `/settings/memory`, which opens in place; quick replies may offer "Not now" / "Now" / "Later".
- Each person and each project now gets one main conversation, created by migration `0083_main_conversation` at boot; existing chats become branches, except a Telegram-linked user's active private chat, which becomes their main and loses its pin (an archived, shared or project one stays a branch and Telegram moves to a new empty main). A main can't be renamed, shared, archived, moved or deleted (409 `main_conversation_locked`).
- The agent in a main conversation can start a branch that works on its own and reports back into the main when it finishes (`start_branch`); migration `0084_branch_parent` adds `chats.parent_chat_id` at boot. `BRANCH_MAX_OPEN` (default 3) caps the branches one main may have working at once.
- Memory keeps the person's standing instructions as rules, sent every turn (up to 25 per person and per project) and editable on the memory page; a correction in the person's own words replaces the old fact even after the conversation read a file. Migration `0085_vault_claim_rule` adds a `vault_claims.kind` CHECK at boot.
- The memory page marks an inferred fact unused for 90 days, which the assistant no longer relies on; "Still true" keeps it for good.
- Settings › Notifications has a per-person switch to stop copying web questions and approvals to Telegram.
- Adding a connector offers one-click Notion, Atlassian and Linear, each signed in with the person's own account; any other server still takes a pasted address.
- Settings › General has a per-person accent colour (six presets); migration `0086_user_accent` adds `users.accent` at boot. The dark theme is lighter.
- Open tabs reconnect at once after sleep or network loss, show a quiet no-connection line, and offer a reload when the server runs a new build; `/api/events` now sends a `ping` event every 15s.
- A conversation reopens where the person was reading and marks replies that arrived while they were away; Copy on a reply keeps its formatting; a link whose text is not its address asks before opening.
- Delivery ticks on a person's messages with a calm retry for failed sends, and "Reply" on any message, which quotes it for the model.
- Migration `0087_user_show_reasoning` adds `user.show_reasoning` (null follows the admin default); it applies at boot.
- Approval cards can remember "don't ask again" for one read-only connector tool (user-scope `connector_tool` allow, audited as `policy.set`); people revoke it in Settings → Connectors, and a connector deny still wins.
- Pin messages in a conversation; a bar under the header jumps to them (up to 20 per chat). Migration 0088 adds `messages.pinned_at` and applies at boot.
- Optional desktop notification and soft chime when a reply is ready, fails, or needs an answer or approval while Capka is in a background tab (Settings → Notifications; per browser, off by default).
- A reply that ends with a simple question can offer two or three quick-reply buttons (the model writes a trailing `<replies>` line, never shown; Telegram shows them as buttons under the reply, `qr:` callbacks); the conversation header names the conversation and says when it is working or waiting on the person; a branch card shows the step a running branch is on.
- The navigation shows a status line under each project and the main conversation (waiting for approval or an answer, working, failed, or the start of the last reply); `GET /api/chats?attention=true&mains=all` returns every main conversation with a `lastReply` excerpt.
- The branches page shows each finished branch's outcome (start of its last reply, or a failed one's reason; `GET /api/chats` now returns `lastReply` on branch rows) and a "Mark all as reviewed" action with Undo (`POST /api/chats/read`); archiving a branch offers Undo; an unsent reply-to quote is kept with the draft, and drafts on a device are capped at the 30 most recent (200k characters).
- The branches page and panel group branches by what they need from the person, with counts: waiting for an answer, ready to review (not opened yet), working, failed, stopped, seen.
- Asking in a conversation for something on a schedule shows a card (what, when, where, first run) the person must confirm; it settles to a "Scheduled · View" line, and a scheduled run's chat opens with "<name> · on schedule · time" instead of the instruction as the person's message. Same per-person cap and minimum interval as the editor.
- An approval card for a connector call that sends content (email, post, invite) shows the recipients, subject, text and attachment names instead of raw arguments, offers Send / Change / Don't send, and settles to a "Sent · to · subject" line that keeps its place.
- Settings › Connectors lists, per connected app, what the agent may do in plain verbs (read, draft, send, change, delete, other) — allowed, asks every time, or turned off by the admin — read from the existing policies (`GET /api/me/abilities`); a person can only take back their own "don't ask again".
- An automation run delivered to Telegram opens with the same "<name> · on schedule" line as its web chat.
- Reply to a message by swiping its bubble left on a phone, or by double-clicking its empty space with a mouse (a double-click on a word still selects it).
- A reply can link one of the conversation's own branches inline (`/chat/<branchId>`), with the branch mark and a "needs you" dot; a link to an unknown id stays plain text.
- The typing line shows "step 2 of 5" when the agent has a plan, otherwise the elapsed time after 10 seconds.

### Changed
- A conversation opened while no reply is running ends its last messages at the composer, filling the screen with its history, instead of keeping empty room under the last question; Capka's reply bubble has a faint edge in the light theme.
- An empty conversation offers three office tasks (summarise a document, a table from notes, a draft reply) as quiet chips just above the composer; a tap fills the composer without sending.
- Quick-reply buttons are offered only when the reply ends in a question.
- Telegram replies, desktop notification text and pinned-message snippets carry only the reply's words after its last step, as the web draws it; Telegram approvals use the web card's sentence and buttons (Send / Don't send, Allow / Don't allow) instead of the raw tool name.
- Calmer look: replies capped at about 60 characters a line (`--container-measure` in `globals.css`) in a borderless grey bubble, four text sizes and four corner radii, dialog titles at 20px, a started branch shown as one light line, and the conversation and `/branches` no longer jump while loading.
- A reply's text appears whole when the turn ends; while it runs, the words show in the one-line status above the composer, and the sentences a model writes between tool calls are no longer kept in the reply.
- File names a reply mentions become clickable file chips when they match a file that turn created or changed.
- The jump-to-end button sits beside the transcript instead of over it and counts messages that arrived meanwhile; the composer lines up with the transcript column; delivery ticks sit inside the bubble.
- A branch the person stopped reads "Stopped" (its own group in the branch list) instead of "Done"; a running branch has a Stop button in its header.
- A finished plan stays in the reply as one line ("Plan · N steps") that expands to the checklist.
- Interface rebuilt throughout: new palette in both themes, floating glass sidebar and composer, message bubbles, and the same shapes on every screen including sign-in, setup, settings and the public share page. No action needed.
- Settings are split into personal `/settings` and administration `/admin`; old `/settings/*`, `/projects`, `/chat` and `/chat/archived` URLs redirect to their new homes.
- Model choice moved out of the composer into its "+" menu, for admins only; a member whose model was removed continues on the default model.
- Viewers (read-only role) can no longer create, edit or run automations, or add, edit or remove MCP connectors.
- `sandbox-controller` dependencies updated within their existing semver ranges.
- Telegram messages now go to each person's main conversation (shown at `/`), which can also be answered from the web. `/new` returns to it instead of opening a new chat.
- `/` opens the main conversation; `/branches` lists branches by state; the sidebar no longer lists chats.
- A conversation opens on its latest 40 messages, with "Show earlier messages" above them; `GET /api/chat` takes `before=` and `around=<messageId>`.
- An approval or question raised by a web turn in a main conversation is also sent to the person's linked Telegram chat and can be answered from either side; finished web replies are not sent to Telegram.
- `GET /api/chat` answers 200 `[]` for a chat that does not exist or is not the caller's (was 404); `GET /api/folders` answers `{"folders":[]}` likewise. `GET /api/search` message hits carry `projectId`.
- A person who never picked a language has their browser's language saved to `users.locale` on their first web message, so approval cards, manage replies and automations use it instead of English.
- Converted document previews (docx/pptx/odt) are kept in `/workspace/.capka/previews/` (50 MB cap, counts toward the workspace quota) and open after the sandbox idles out.
- A turn reads the conversation only from its newest compaction checkpoint on; the transcript divider for it reads "Earlier, in brief" and shows the date it covers.
- A main conversation no longer shows the context-window meter; admins still see the numbers in a reply's info popover.
- A file opened beside the conversation reads as a document: contents chips for Markdown, PDF and converted documents, a reading width of its own, and the branches panel steps aside while it is open; HTML previews lose their Source toggle (Download still has the file).
- The composer stays usable while a question or approval waits: sending past a question skips it, sending past an approval leaves it not approved.
- The spreadsheet viewer shows a number it cannot read unambiguously as written, and totals only amount and count columns.
- Files shared to Capka from another app ("Share" / "Open with") land in the main conversation.
- Deleting a project moves its own conversation to the branch archive; its branches stay.
- A provider's 5xx error now reads as a problem on the AI service's side instead of a generic failure.
- Approval cards show the old and new value in full; a Telegram approval message shows a long new value once, in full, below a shortened change line.
- Main conversations compact once the last prompt reaches 64k tokens instead of near the model's window, keeping the latest ~12k tokens of turns verbatim; an explicit `max_context_tokens` replaces the 64k cap.
- Compaction sends the turn's own tools and reasoning settings, so on Anthropic it reads the cached prefix instead of paying full input price.
- With `aux_model` empty, chat titles and memory extraction run on a light model (Haiku/mini/nano/lite) from the conversation's own connection when one exists; set `aux_model` to pin a model.
- OpenRouter requests carry `session_id` (the chat id) for sticky provider routing and prompt-cache hits.
- The Branches side panel and the left navigation are closed by default and remember the person's choice (cookies `branches_state`, `sidebar_state`, `sidebar_width`); a previously saved sidebar width is not carried over.
- Branch reports passed to the main conversation are up to 4000 characters, cut at a sentence boundary; memory extraction sends only the first and last 6000 characters of a very long message.
- Enter always sends: a message sent while a reply runs is taken into that reply at its next step or becomes the next turn; the send queue and `POST /api/tasks/[id]/steer` are gone.
- The model's thinking is hidden in chat and Telegram by default and a typing line says what the assistant is doing; the admin default `reasoning_visible_default` is under Admin → Rules and each person can override it in Settings → General.
- A person's "show thinking" switch set to the same value as the admin default follows that default again (`user.show_reasoning` returns to null).

### Fixed
- Back to a main or project conversation, or reloading it, returns to the message being read instead of the end.
- Opening a file beside the conversation keeps the conversation at least 560px wide (narrower windows open the file full-window), and browser Back closes the file instead of leaving the conversation.
- A failed branch's outcome on `/branches` is the transcript's own localized, role-aware sentence (by error category), wrapping in full, instead of the stored English error cut off.
- The nav's channel lines and the branch outcomes show a reply as the web draws it: the words after its last step, without tables, code or the quick-replies line.
- A conversation header waiting on a settings-change approval names the setting ("Permission to change …") instead of only "Waiting for your approval".
- On a phone, `/branches` labels its channel pill "All channels"; the mark-all-reviewed toast fits one line.
- A question card that ends a long turn scrolls its buttons into view instead of leaving them under the composer.
- Settings › Automations shows an automation's run condition ("only when: …") and today's daily-limit skips again.
- Telegram's plain-text fallback splits a long reply at paragraph breaks instead of every 4000 characters mid-word.
- Back, reload and the jump button land at the very end of a conversation instead of a short way above it.
- Deleting a connector also removes its access rules and people's remembered "don't ask again" allows, so a connector re-added under the same name starts clean.
- Stop ends a running reply within a fraction of a second (Postgres `NOTIFY task_cancel`) instead of on the 5 s heartbeat; the stopped reply no longer keeps growing or shows Stop again.
- A malformed JSON request body is answered with 400 instead of a logged 500.
- Two messages sent to one conversation at the same moment (web and Telegram, or two tabs) are chained instead of one being hidden as a second version.
- A message sent just as a reply started could get a second, duplicate reply (web and Telegram).
- The projects list counted 0 chats for every project.
- Last-activity times (users table and detail, usage People tab, project lists) were shifted by the viewer's UTC offset, e.g. "2 hours ago" for a user who just signed in.
- A Telegram question answered on the web loses its buttons instead of answering "expired" when tapped.
- `PUT /api/admin/billing` rejects a negative or non-numeric spend cap with 400.
- Deleting a marketplace uninstalls the plugins it provided; deleting a project or a user also drops their connectors' cached tool schemas.
- "Forget everything" in memory settings also removes saved notes.
- Changing a connector's URL signs it out, so stored OAuth tokens are never sent to the new host.
- A provider connection that is switched off is no longer used for new turns.
- The Telegram bot retries a failed start instead of staying down until restart.
- Spend recorded by a task that lost its lease is no longer dropped.
- Orphaned sandbox containers and workspaces are collected after a controller restart.
- Dates render in the viewer's time zone on first paint (no hydration flicker).
- A branch started from the main conversation sends its approvals and questions to the linked Telegram chat, headed by the branch's name; its result returns to the channel the branch was asked from.
- A branch whose turn could not start (model removed) or was lost with its worker now reports the failure to its main conversation.
- Admins on Telegram see the admin wording of a model failure (e.g. invalid key), as on the web.
- A follow-up turn on a finished background job in a Telegram-linked main conversation is no longer counted as a Telegram turn in usage reports.
- Capka's own `.capka/` folder copied under a subfolder (a chat moved into a project) no longer shows up as a reply's file or in the agent's workspace listing.
- On a phone, Back closes an open file (and a table row's sheet above it) instead of leaving the conversation.
- Stop ends a reply at once: nothing streamed after the click is kept, and a stopped reply no longer grows when the turn settles.
- A stopped turn whose provider stream never closes no longer stays `running` forever; a Stop not honoured within 30 s is finalized as cancelled by the reaper.
- Rows, chips and toast buttons show a pressed state on touch screens; a cancelled touch no longer opens the message menu by itself.
- A stopped reply is stored exactly as far as the person's screen had drawn it, so a reload no longer shows text that arrived after Stop; messages sent to a turn stopped before it started are kept.
- "Remember this" in a chat that earlier read outside content now saves the person's own words to personal memory instead of saying it cannot be saved.
- A client disconnecting mid-request no longer logs `uncaughtException: Error: aborted`; such requests answer 499.
- File chips in replies no longer show the internal `/workspace/…` path.
- A turn stopped mid-reply now records its spend in the usage ledger and budgets (estimated for the cut-off step, real input tokens on direct Anthropic); a Stop finished by the reaper keeps its reserved estimate as spend.
- A message sent as a background branch report arrives is what the turn answers; the report goes first as background.
- Keyboard focus no longer enters the closed navigation; a second tab shows a message sent from the first as the reply starts; Back after a full page load returns to the reading position.
- Admin spending page: clearer cached-token and failed-turn wording; a branch stopped by the person reads as stopped, not done, in the main conversation and the digest.
- A modal dialog now covers the whole window: the navigation can no longer be resized or toggled behind Settings, and is never half-dimmed.
- Back after typing another conversation's address returns to where the person was reading instead of the end.
- Admin spending: reply counts on the shared and own-key views now count only replies billed to that key, like the money; sums under a cent read "< $0.01", not $0.00, and the overview tiles say they show the shared key.
- A branch the person stopped and then continued now reports its result to the main conversation (takes effect after a platform restart).
- A streaming reply no longer takes back words when a mid-turn reload returns an older snapshot, and text the agent writes before a tool call stays in the reply; a turn's files are one list.
- A branch is named once per moment in a main conversation: its report adds no second line when it directly follows the reply that started it, and the "while you were away" digest skips branches already shown and sits after the last message there was on arrival.
- The reply that started a branch no longer collapses for a frame when the branch's report arrives.
- Failure messages for regular users no longer ask them to pick another model (`content_blocked`, `model_unavailable`, `provider_unresponsive`, `no_reply`); admins still get that advice via `errors.llmAdmin`.
- The header fade no longer greys the message a conversation reopens on; the phone channel pill names the main conversation; a reader tab names the section at the top of a short document; a table with columns past the edge shows a visible edge shade.

### Security
- "Don't ask me again" is no longer offered for a connector call that sends content or whose name says it writes or deletes, even when the connector marks the tool read-only.
- HTML file previews can no longer open network connections, submit forms, frame other pages or open popups.
- A background-job or branch result delivered into a running turn now marks that turn as having read untrusted content, as a delivered notice already did.
- Shared chats and chat exports no longer include admin-only message metadata (upstream provider, generation id, provider error detail) for non-admin viewers.
- Changes to instance settings are written to the audit log (`settings.update`).
- Price-per-token meters in the model picker are shown to admins only.
- Text in an automation run (including a webhook body) and forwarded Telegram messages no longer count as the person's own words for memory, so they cannot set a rule or replace a fact.
- A saved fact or rule containing a Unicode line separator or a guillemet can no longer break out of its quotes in the prompt.
- Dependency security updates: `next` 16.5.1, `undici` 6.29.2, `zod` 4.6.7, `@modelcontextprotocol/sdk` 1.32.2 (with patched `hono`, `@hono/node-server`, `express`, `body-parser`, `proxy-addr`, `qs`, `cross-spawn`, `fast-uri`, `ip-address`), `dompurify` 3.5.1.

### Removed
- The bundled Lora font is no longer shipped.
- The project hub page, the conversation minimap and manual "new branch" (sidebar, ⌘N, command palette); branches are started by the agent.
- `GET /api/auth/registration-status`, which nothing called.
- `POST /api/extensions`, `/api/extensions/install` and `/api/admin/marketplaces/install` are removed (405/404); installs go through the review flow only.
- The sandbox-controller `/health` response no longer includes `sessions`.
- Moving a conversation between projects from the UI.
- The greeting landing page; `/` opens the main conversation.

## [0.47.1] - 2026-11-10

### Fixed
- Images for 0.47.0 were never published (its sandbox-image smoke test called a duckdb API that duckdb 2.0 removed); this release is 0.47.0 plus the corrected test. In the sandbox, `duckdb.sql(...).fetchone()` no longer exists under duckdb 2.0; use `.fetchall()`.

## [0.47.0] - 2026-11-10

### Added
- The agent is notified when an `execute_bash` background job ends (folded into the running reply, or as one follow-up turn under the usual budget gates, at most `JOB_FOLLOWUP_CHAIN_MAX`, default 3, in a row); jobs are watched for `JOB_WATCH_MAX_HOURS` (default 6). A migration adds `background_jobs` and applies at boot.

- `str_replace` takes `replace_all`, refuses an ambiguous match instead of editing the first one, and tolerates typographic-quote and trailing-whitespace differences.
- The turn context now carries the current date and time, so a chat left open overnight no longer answers with the day it started.

### Changed
- `execute_bash`/`execute_python`/`execute_node` take an optional `summary` the model writes in the user's language; the step list shows it in place of "Ran Python code" and of the raw command.
- Sandbox tool calls the model sends in one step run in the order written (commands and file edits one at a time, reads after the writes before them), so converting a document and viewing the result can share a step.
- The agent is reminded to update its checklist when a step has stayed "in progress" for four tool steps, and the system prompt asks for a `summary` on every code call.
- A new chat's placeholder title is the first line of the opening message (was its first 100 characters, line breaks included) until the generated title lands.
- Admin-only reasoning in a finished reply's step list is clamped to two lines (press to expand).
- Claude 4.6 and later (including the Claude 5 family) are sent adaptive thinking with an effort level instead of a token budget, which those models reject. A migration clears the stale "cannot reason" flag on such models and applies at boot.
- Prompt-cache breakpoints on Claude use a 1-hour TTL (the moving step tail stays at 5 minutes); 1-hour cache writes are priced at 2x input in cost accounting.
- Auto-compaction triggers at the context window minus a 15% reserve (at least 16k tokens) instead of at 75%, and its summary follows a fixed structure.
- Sandbox commands default to a 120 s timeout (was 30 s) and return about 2 s sooner each; the command is delivered over stdin, so one longer than 128 KiB no longer fails. Redeploy `sandbox-controller` together with the platform.
- Regular users no longer see the model's reasoning text between tool calls; admins still do.
- `scripts/install-gvisor.sh` installs from the release archive (`runsc`, `containerd-shim-runsc-v1`, `gvisor-bin`) with a sha512 check; gVisor releases from 2026-11 no longer publish the single binary it downloaded.
- `MAX_AGENT_STEPS` now defaults to 100, up from 25; `FORCE_TEXT_AFTER_STEPS` still defaults to five below it and is now clamped to one below it (a value at the cap never fired).
- A turn that runs out of steps, run time (`WRAP_UP_AFTER_FRACTION`) or tool output (`MAX_TURN_TOOL_OUTPUT_CHARS`) is now told to say what is done and what is left, and the reply offers Continue; admins see which limit fired under its technical details.

### Fixed
- File links in a reply's step list open again for files in a subfolder (the download route answered 404 for the `/workspace/…` form), and a file the agent has since deleted is no longer shown as a link or as a card under the reply.
- The chat shows "Working for …" while a turn runs (was the past tense), the header picks up the chat title when the sidebar does, a step whose command exited non-zero is marked as failed, and attachment tiles fall back to a file-type icon instead of a blank thumbnail before the sandbox exists.
- `delete_path` accepts the `/workspace/…` form (it failed as "Path traversal blocked", leaving the agent's temporary files behind), and the `execute_python`/`execute_node` descriptions state that each call is a fresh process.
- A command printing more than `MAX_EXEC_OUTPUT_BYTES` no longer reports its output as discarded when the full log was saved in the workspace.
- The `MAX_TURN_TOOL_OUTPUT_CHARS` brake no longer fires a step late.
- Tool arguments of the wrong type (a number or boolean sent as a string, stringified JSON, a bare value where a list is expected) are coerced to the tool's schema instead of failing the call.
- Uploaded file names are normalized to NFC, so a file named on macOS can be opened by the name the user typed.
- A model without reasoning is no longer recorded after a thinking-block history error (`Invalid signature in thinking block`, "thinking blocks cannot be modified"), which had switched thinking off for a model that supports it.

## [0.46.2] - 2026-10-08

### Changed
- The Anthropic workspace ID for user-scoped keys (`sk-ant-usr-…`) is now a field on the connection (Settings > Connections) instead of an env var; `ANTHROPIC_WORKSPACE_ID` from 0.46.1 is removed. A migration adds `provider_configs.workspace_id` and applies at boot.

## [0.46.1] - 2026-10-08

### Added
- `ANTHROPIC_WORKSPACE_ID` env var: sent as `anthropic-workspace-id` on the default Anthropic host, so user-scoped keys (`sk-ant-usr-…`, rejected with HTTP 400 otherwise) can list and run models. The failed-catalog log line now carries `status` and `name`.

## [0.46.0] - 2026-10-02

### Changed
- The composer's right-hand button is one slot: a microphone (with the dictation language beside it) while the box is empty, Send once there is text or a file; Stop and the dictation stop are unchanged.
- The strip under the composer is gone: the "+" menu now also holds Move to project and a Capabilities row (Skills, Connectors, Plugins). The chat header's "…" button is removed; the chat's name opens the one chat menu.

## [0.45.0] - 2026-10-02

### Added
- Settings > Connections: an existing provider can be edited (Edit in the expanded row: base URL, API key, model, name; blank key keeps the stored one, changes are tested first) and any connection can be renamed, not only LiteLLM/Ollama. `GET /api/settings/providers` now returns `hasKey`/`keyHint` (last four); no schema change.
- Quick Look previews Word, PowerPoint, OpenDocument and RTF files (converted to PDF in the chat's running sandbox, reusing the tile renderer's cache) and spreadsheets (xlsx, xls, ods, csv, tsv) as a table; PDFs now render in-app with pdf.js, so they also open on phones. Restart the platform so the new `/api/sandbox/files/pdf` route is served.

### Changed
- The model list is kept for 5 minutes across chat navigation (refreshed in the background once stale or on window focus) instead of being re-fetched on every chat; editing a connection or the model filters clears it. A connection's name is edited only in its Edit dialog, no longer inline in the row.
- Files staged in the composer (and in the message editors) are one row of compact chips (picture, name, kind and size) instead of large stacked cards, so the box no longer scrolls inside itself on a phone; × shows on hover with a mouse, always on touch.
- Opening a chat renders its messages with the page instead of after a second request (`GET /api/chat` still runs in the background to refresh them).
- A long paste that became a text file shows an "As text" button on its chip that puts the text back into the box, editable.
- On desktop the answer sits closer under the user's message: copy/edit/fork appear on hover or keyboard focus without reserving a row. Phones keep them in place.
- The dictation language beside the microphone reads as a quiet three-letter code (УКР, ENG, POL) instead of a bare chevron; tapping it opens the same language and level popover.
- The chat header shows the chat's name (it opens the chat menu), a files button with a count, and Share; on phones it is a frosted bar that clears the notch. Rename is one dialog everywhere, with "Suggest a name" in place of the separate "Regenerate title" item.
- Skills, Connectors and Plugins are reached from the composer tray's "Capabilities" only; the "+" menu is just what you bring in (files, a folder, secrets).
- The composer shows the model and answer depth as quiet text ("Model · Depth"; context-size and shared-key badges are admin-only), keeps the send button visible beside the microphone, and has a tray underneath: Project, Capabilities (Files lives in the chat header; the tray shows it only on a new chat inside a project).
- The transcript fades out above the composer, and the scroll-to-bottom button rests on that fade.
- Double-clicking a chat in the sidebar (or F2 on a focused one) renames it in place; Enter saves, Esc cancels. The menu's Rename still opens the dialog.
- A long message from the user (or an automation's prompt) folds to six lines with "Show all" / "Show less", re-measured when the window or sidebar width changes.
- The (i) popover writes long work times the same way as the "Worked for …" header ("12 min", "1 h 5 min").
- A quiet centred timestamp ("today 12:16", "yesterday 09:40", or the date) sits above a conversation's first message and the first message of each new day.
- The browser tab title carries only a count ("(2) …"; the ●/⟳/✓ glyphs are gone, the state stays on the favicon dot), and it counts replies that finished during this visit, not every never-opened chat the sidebar marks unread.

### Fixed
- A connector step that failed because the service needs signing in again shows that sentence in the reader's language (and to non-admins too) instead of the English tool error.

## [0.44.0] - 2026-10-02

### Added
- The browser tab shows what the chats need: the title is prefixed ● (waiting on you), ⟳ (working) or ✓ (unread reply) with a count, the favicon gets a matching dot, and an installed app shows the count as its badge where the platform supports it.
- An installed Capka app (Chromium/Android) appears in the system share sheet and in "Open with" for office files, PDFs, CSV and text: the files land staged in a new chat's composer, not sent. Reinstalling is not needed; browsers pick up the new `manifest.json` on their own.
- File tiles for Word, Excel, PowerPoint, OpenDocument and PDF files show the first page, rendered in the chat's sandbox when one is already running (cached in its `/tmp`, never in the workspace); otherwise the typed icon stays.
- When the agent edits a user's .docx it now also hands back `<name> (with tracked changes).docx` (suffix in the user's language), built by the new `docx-redline` sandbox tool, so each edit can be accepted or rejected in Word. Needs a sandbox image from this release (or `npm run sandbox:build` for a local build).
- For multi-step work the agent shows a live checklist above the answer (done / in progress / next) that folds into the "Worked for …" header when the turn ends, and heads the Telegram draft while it runs. Restart the platform so the worker picks up the new `update_plan` tool.

### Changed
- One type scale (12/14/16/18px with paired line heights) and whole-pixel corner radii (6/8/12/16px) across the UI; transitions default to 140ms on the app's own easing.
- The user's message bubble is a tinted surface, the composer has a stronger edge, the bubble and composer use the answer's 16px text, and the answer column now lines up with the composer.
- The step timeline moves as one: disclosures open on one 300ms grid-rows reveal, a finished step crossfades its spinner into its icon, the running step's label shimmers, and turns reloaded from history render without entrance animations.
- While a turn runs, the model's reasoning shows as a three-line window onto its newest text (top edge faded) instead of growing in full; a press opens the full text, and finished turns show it in full as before.
- File tiles are landscape cards (page peeking out of a well, type glyph, middle-truncated name, size or type) everywhere, document thumbnails render at 2× resolution, and the turn's file list is headed "Files · N".

### Fixed
- The sidebar logo is visible in dark mode, and small captions no longer use faded text below WCAG AA contrast.
- A turn whose model ran tools and then ended without writing a reply (seen with Gemini) is continued once and, if still empty, ends as failed with a `no_reply`/`no_reply_partial` message instead of looking finished.
- A connector whose tool calls fail on the service's own sign-in (e.g. Tavily's "Upstream refresh failed") now shows "Token rejected" with a Sign in button in Connectors, and the step says to sign in again instead of showing the raw provider error.
- The tool-search step is labeled "Looked for a suitable tool" (localized) instead of an untranslated "Find tool".
- Older turns that ended with steps but no reply now show the `no_reply` notice with Continue instead of a bare "Worked for …" header.
- Non-admin users no longer see raw tool errors or connector parameters in a step's details; a failed step says "This step couldn't be completed" and only opens itself for admins.
- A web search run through an MCP connector (e.g. SearXNG) reads "Searched the web for …"; an `_mcp`/`-mcp` suffix is dropped from connector names, and unknown tools read "Used a tool" (the tool id is shown to admins).
- Settings row labels are 14px medium again (not 16px); deleting a file and an automation's "nothing new" exit have their own localized step labels; durations keep number and unit together in Ukrainian and drop seconds past ten minutes.
- A tool call the model wrote out as text (Gemini's `call:default_api:<tool>{…}`) is hidden from the reply and reasoning, and logged as a warning ("model wrote a tool call as text") with the tool name.
- A page load makes one `GET /api/models` per model source instead of one per mounted model picker (previously ~8 requests, each a provider catalog load).
- Opening a brand-new chat no longer logs a 404 from `POST /api/chats/<id>/read`; the route answers 204 whether or not the chat row exists yet.
- Citation numbers in a reply and its sources footer now count from 1 per reply instead of showing branch-wide numbers, and `[[2]]`/`\[[2]\]` markers no longer leave stray brackets.
- Reasoning on the step rail is set smaller and muted so it no longer reads as the answer, and the run header always says "Worked for …".

## [0.43.0] - 2026-10-01

### Added
- Production boot logs a `[config] PUBLIC_URL` warning when `PUBLIC_URL` is unset or not https (session cookies lose the Secure flag and origins follow request headers); `BETTER_AUTH_URL` alone is only a partial fallback.
- `docs/DEPLOY.md` has a Backup & restore section: a complete backup is `.env` (with `CAPKA_MASTER_KEY`), a database dump and all of `./data` except `./data/backups`. On a new host copy `./data` only after `restore.sh`, and after any restore reset the workspace idle clocks (one `UPDATE` in that section) before the first start, or the controller deletes long-idle workspaces a minute after boot.

### Changed
- `POST /api/chat` no longer takes the client's `messages` array (context is built from the stored conversation) and refuses a `userMessage` over 100,000 characters (`MESSAGE_TOO_LONG`). Browser tabs left open across the upgrade need a reload before Regenerate works.
- `GET /api/chat` accepts `messageId` and returns only that turn onward; a finished turn now fetches its own rows instead of the whole conversation.
- Mid-stream reply snapshots are written every 1–5 s depending on reply size (5 s from about 320 KB) and no longer rewrite `messages.content`, which is written once when the reply finishes (full-text search sees a streaming reply's text only then; a Markdown export taken mid-stream still includes it); tool events now share at most one snapshot a second, identical snapshots are skipped, and the `task finished` log line reports `snapshotWrites`/`snapshotBytes`. Migration 0079 drops the redundant `idx_messages_chat_id` index; it applies automatically at boot.
- Changing workspace files, memories or attachments between turns no longer invalidates the prompt cache for the conversation history, and Anthropic chats keep the history cached after a long tool-using turn and after an approved tool call.
- The platform's V8 heap is now 75% of `PLATFORM_MEM_LIMIT` (3 GB at the default 4g) instead of a fixed 3 GB, so lowering the limit on a small box needs no `NODE_OPTIONS` override. Building the image locally needs `node:22-alpine` ≥ 22.21 (`docker pull node:22-alpine`).
- A browser tab reconnecting mid-stream backs its full-chat reloads off from 250 ms to 2 s instead of re-fetching every 250 ms.
- Forking a chat reads only the copied path instead of every message in the chat.
- The KaTeX stylesheet (24 KB, 4 KB gzipped) now loads only when a reply contains a formula instead of on every chat page.
- Tool approvals and answers to agent questions now count against the per-user chat rate limit (429 `RATE_LIMITED`), and the card says when the rate or spending limit refused it.
- When a chat that was emergency-trimmed fails to compact, the platform log has a `warn` line "compaction failed after an emergency trim" with `taskId`, `chatId` and `userId`; the other compaction failure lines carry `emergencyTrimmed`.
- `README.md` and `docs/DEPLOY.md` now state that the platform port binds `0.0.0.0` unless `PLATFORM_BIND=127.0.0.1` is set, and that `SANDBOX_PIDS_LIMIT` defaults to 1024.

- Release images are published only for a commit whose CI passed (the publish gate starts CI on the tag when none finished; CI can also be run by hand) and gain `vX.Y` and, from 1.0, `vX` tags; `latest`, `stable`, `vX`, `vX.Y` and the latest GitHub Release move only for the newest plain release of their line, and a prerelease publishes only its own tag. After 1.0, pull-only deployments can set `CAPKA_VERSION=v1` (with compose from a v1.x tag) to follow 1.x without taking 2.0.
- `scripts/update.sh` and a re-run of `install.sh` stay on the installed major and skip prereleases unless run with `CAPKA_ALLOW_MAJOR=1` (or, for update.sh, `sudo CAPKA_ALLOW_PRERELEASE=1 CAPKA_BRANCH=<tag> ./scripts/update.sh`); an install on a prerelease of a major with no release yet stays where it is, even with `CAPKA_ALLOW_MAJOR=1`, and when the release list cannot be fetched update.sh and a fresh `install.sh` stop with "Could not list the releases" instead of moving to or building `master`.
- `scripts/restore.sh` refuses a cut-short dump, stops `platform`, `sandbox-controller` and `pg-backup`, replaces the database in one transaction and leaves the stack stopped; `backup.sh` and the backup sidecar write 0600 dumps through a temp file and prune only after a good dump (never with `RETENTION_DAYS` 0 or empty). To roll back an upgrade run `restore.sh`, then `CAPKA_BRANCH=v<previous> ./scripts/update.sh`; a host still on the v0.42.0 checkout must copy the new `scripts/restore.sh` in first.
- sandbox-controller's built-in defaults now match compose (`SANDBOX_MEMORY_MB` 1024, `MAX_SESSIONS_PER_USER` 2, `GC_GRACE_MS` 7 days); a controller run without compose was on 512 / 5 / 1 hour, and `.env.example` now shows these values.
- Cleared tool calls in long chats replay shorter placeholders, so every later turn sends fewer tokens.
- Next.js 16.3.8 and in-range dependency bumps clear every critical and high `npm audit` advisory; the unused `/_next/image` optimizer is off (`images.unoptimized`). Pull or rebuild the images.
- `SECURITY.md` now says production starts without `CAPKA_MASTER_KEY` (sign-in and stored keys fail), lists the socket-proxy's full image-API access, the private-range SSRF default and that dumps carry a DB-stored master key, and names the current Settings pages.

### Fixed
- Dictation no longer stops when the speaker pauses to think: Chrome reports a few seconds of silence as an error, and one of those (or a single `network` blip, which Chrome also emits on silence) no longer ends the session.
- A dictation session that does close itself — a long silence, or a speech service that stays unreachable — now says which of the two it was instead of the microphone going dark.
- Dictation no longer erases a character typed while it is listening, and no longer restarts recognition on every keystroke.
- Dictation keeps a word the speaker said twice ("very very"), while still collapsing the run Chrome for Android restates in its newest final.
- `sandbox-controller` now deletes a removed workspace's whole session directory, so the orphan sweep no longer logs a `gc` line for the same emptied directories every minute.
- Compaction keeps the reply that triggered it in the summary and no longer overflows the window after a long tool-calling turn, on small-window models, or in Anthropic chats full of file reads; it also recovers on backends that reject echoed `reasoning_content`.
- On providers without server-side tool clearing, a long tool loop keeps seeing its earlier tool calls (as placeholders) once the mid-turn context brake engages, so it no longer repeats writes it already made.
- Gemini, Bedrock and Ollama chats deep enough for old tool calls to be cleared no longer send the cleared arguments as a string.
- Approving a tool call after the agent already used another tool in that turn now runs the approved call.
- Approving a tool call or answering an agent question now checks the user's spending limit like a normal send; in Telegram an over-limit answer gets the limit notice and the question stays open.
- Telegram sends no longer leak a pending budget hold when saving the message fails, and a turn whose finalize fails no longer bills its spend twice.
- Chats whose active path exceeds about 65,000 messages, forking or importing a very long chat, the memory page of a very large memory space, and memory, automation and plugin lists for a user with very many of them no longer fail on Postgres' bind-parameter limit.
- `POST /api/chat` refuses an empty send to a new chat (400); clearing the text of a files-only edit no longer turns it into a regenerate, and a reply in an imported chat that answers another reply no longer offers a Regenerate that can only fail.
- Send refusals for an empty send, a reused message id or the flood guard (`NOTHING_TO_SEND`, `MESSAGE_ID_IN_USE`, `RATE_LIMITED`), a deleted chat or project, a Telegram-only chat, an out-of-date page, an unusable model, an ended session, a pending, suspended or view-only account, or a server error now show in the user's language; an admin whose model can't be used is pointed at Settings → Providers, a refused edit no longer reads "Couldn't start a new reply", and a refused first send no longer leaves an empty chat behind.
- The agent's folder-picker card shows its errors (folder too large, attach failed) in the user's language instead of the raw error text.
- A tool approved in chat no longer fails the turn after it ran when the continuation is retried (context-overflow trim, capability retry, stall or provider-error resume), and the stored reply keeps the approval card, earlier steps and approved result without sending the pre-approval part twice; the live view no longer blanks them until a reload, and an empty continuation reply is retried once.
- An approval or question left pending after an admin removes the chat's provider connection now settles as a failed turn with a "model unavailable" message instead of a card that spins forever and breaks later sends; Telegram chats get the notice too, and web and Telegram say the answer was saved but the assistant couldn't continue instead of "Done".
- Chats with a declined approval, or with an approved tool call that failed, never ran or whose continuation was cancelled, are no longer rejected by Anthropic and OpenAI on every later message; existing chats recover on their next message.
- An approval card no longer spins on "Applying…", nor a question card stays waiting, when its step can't run (connector unavailable, approval rule changed, the chat's project deleted, or its continuation stopped while queued); the step is recorded as not run, and a continuation that fails or is cancelled keeps the first half's steers, files and usage on the reply, and one that finishes keeps the first half's changed files under "Also changed".
- An approved step cut off by Stop, the turn deadline or a lost worker is no longer reported as not run, and an approved settings change cut off mid-run asks the user to check before retrying.
- A send whose provider connection URL is now refused (private provider URLs were blocked after it was saved) is refused as `MODEL_UNAVAILABLE` instead of a 500; a provider host that fails to resolve (e.g. a DNS blip) is treated as transient, so an answered question or approval can be retried instead of failing for good.
- After a context-overflow restart or a rejected-attachment retry, files a user attached are re-sent with (or stripped from) the user's own message instead of the platform's recovery note.
- Compaction after an emergency trim summarizes the untrimmed history instead of dropping the trimmed turns, retries once with tool outputs cleared when the summary request itself overflows, and a pruned long tool loop no longer makes the next turn re-send every cleared tool output.
- Self-hosted OpenAI-compatible backends that require strictly alternating roles (e.g. vLLM with Gemma or Mistral) no longer reject sandbox turns with a 400, and Ollama and strict OpenAI-compatible backends (e.g. Groq) get the turn context as one string, apart from the user's words.
- A shared-key budget hold stranded by a crash before its turn was queued is released after an hour instead of reducing the user's budget for the rest of the window; a Telegram attachment whose download never finishes is dropped after 10 minutes so the message still goes through.
- In a very large workspace the agent's workspace overview keeps the shallowest files instead of whatever the walk reached first, and one unreadable subfolder no longer fails the whole listing. Redeploy `sandbox-controller`.
- Folder sync no longer deletes local copies of files when the workspace listing hits a read error (e.g. `EACCES`, `EIO`) on a directory or file (the sync stops with an error instead), or when the workspace copy is missing (e.g. reaped after `WORKSPACE_TTL_MS`), which now re-uploads the folder without deleting anything even if that re-upload is cut short. Redeploy both `sandbox-controller` and `platform`.
- Realtime (LISTEN/NOTIFY) connections probe an idle socket after 10 s and the LISTEN connection is pinged every 30 s, so live chat updates recover within about a minute of a silently dropped database connection instead of about 2 hours; a reply that finishes no longer cancels the catch-up reload another reply's oversized update asked for.
- A deleted workspace file no longer stays clickable for the rest of the session (its existence check expires after 30 s, and chips on screen recheck after a turn that ran a command or a delete), and a chip greyed out as missing turns clickable again once a later turn writes the file; the in-memory list of pending Telegram usernames is now bounded.
- The memory page shows a topic's newest 200 facts when it has more than 200, instead of an arbitrary 200.

- `MAX_WORKSPACE_MB`, `MAX_FILE_MB`, `MAX_SHARED_MB`, `MAX_UPLOAD_MB`, `SANDBOX_TMP_MB`, `SANDBOX_EXEC_TIMEOUT_MS` and `HOST_DATA_ROOT` set in `.env` now reach the sandbox-controller, which refuses to boot on a non-numeric value; check `.env` before upgrading. `MAX_WORKSPACE_MB=0` turns the workspace quota off.
- A chat whose approval or question card was left unanswered while the conversation went on (e.g. a Telegram message typed instead of a tap, or a queued follow-up) no longer fails every later turn or blocks the web composer: the card settles as "Not decided" or skipped and open tabs reload into it; stored chats heal on their next read.
- A message queued in the web composer while a reply runs now waits until that reply's approval or question card is answered instead of going out past it and leaving the card undecided.
- Approving or answering a card on a reply the chat has moved past (a stale tab or an old Telegram button) is refused as expired instead of resuming that turn mid-history, even over the spending or rate limit; the web card says the request is no longer current and reloads.
- An approved step that runs longer than `STREAM_IDLE_SECONDS` is no longer taken for a stalled model and run twice, and an approved call that never runs no longer leaves the stall watchdog paused until the task deadline.
- A long chat still compacts when the user replies or steers before the summary is ready, and an edit from a tab that missed that compaction lands under the summary instead of beside it; a chat whose history the emergency trim cut now compacts (in split passes if the summary request is itself too long) instead of overflowing every turn, and a retried reply that hits a second limit recovers instead of failing.
- A resumed reply lists files its approved step wrote under "Also changed" (twelve at most for the turn); a failed one no longer shows only the first half's cost and reasoning time, a stopped one shows both halves, and an approval card whose continuation's worker crashed reads as interrupted instead of waiting forever.
- An approval card says why an approved step did not run (the reply was stopped first, the tool was unavailable, or it no longer needs permission) and shows a step that threw as failed rather than interrupted; an answered question whose reply could not continue still says so after a reload.
- A turn or approval whose chat's project was deleted now ends with its own `project_deleted` message (the step did not run; the chat can go on without the project's files once the deletion finishes) instead of "try again", shown as a calm notice without Regenerate.
- A folder that could not be created (or a failed one-shot import) says it couldn't be added instead of "will retry", one that attached but failed its first sync still says it will retry, and a folder picked from the assistant's card joins the chat's sync without a reload.
- Running an automation over its owner's spending limit returns 429 `BUDGET_EXCEEDED` instead of "the previous run is still going" and no longer counts toward auto-disable; an unattended firing refused for budget reports reason `budget`, webhook included.
- Telegram replies when a chat's model no longer resolves (pick another with `/model`) instead of staying silent, no longer shows raw error text, and tells a Telegram user whose reserved address belongs to another account to ask the administrator instead of "isn't set up yet".
- Boot and settings messages about `CAPKA_MASTER_KEY` now say whether a missing key falls back to a DB-stored one or makes sign-in and stored keys fail, and where a mismatched key's original can be restored from.
- A SKILL.md saved with Windows (CRLF) line endings or a byte-order mark gets the same unquoted-colon recovery (`description: Use when: ...`) as an LF file, and a skill whose `name` is not plain text is refused with the normal parse error instead of failing a zip upload with a server error.

### Security
- A skill's SKILL.md frontmatter can no longer run code in the platform process: frontmatter in a language other than YAML, YAML anchors and aliases, and frontmatter over 8 KB are refused. Instances on v0.42.0 or earlier should upgrade.
- MCP connector health checks are cached per user, so one user's OAuth "ok" or "unauthorized" is no longer shown to others.
- A stored user role other than `admin`, `user` or `viewer` now gets read-only `viewer` access instead of `user`.
- `POST /api/chat` refuses a `userMessageId` that belongs to another chat's message (409), and client-supplied conversation text can no longer stand in for what the user typed.
- Attached file names, workspace paths and memory facts can no longer close the turn-context wrapper or add their own lines to the agent's instructions, and a tool argument quoted in the platform's restart recovery note can no longer pose as the turn context.
- `tg<id>@telegram.local` addresses are now reserved on every sign-up path, and the Telegram bot no longer attaches a Telegram user to an existing account on that address that has its own sign-in. Releases up to v0.42.0 reserved them only partly: run the read-only check under Operator checks in `SECURITY.md`.
- Suspended and pending accounts can no longer resume a turn from Telegram approval or question buttons or a typed answer, and viewers can no longer start turns from Telegram; viewers can still answer the cards their own automations stop on.
- Approving a pending account or reactivating a suspended one now signs it out everywhere (a newly approved signup signs in once more), suspending, approving or reactivating drops its pending Telegram link codes, and the bot's `/link` refuses an account that is not active, including one suspended while the link is made.

### Removed
- The Telegram link button in Settings, which could never succeed for an email/password account; link with the bot's `/link` code instead.

## [0.42.0] - 2026-09-11

### Changed
- Browser tabs are named per page instead of all reading "Capka": a chat shows its own title (updating live as soon as one is generated or the chat is renamed), and projects, the project hub, archived chats, every settings page, sign-in, registration and first-run setup show theirs; a shared conversation's tab and link preview carry its title only when the share is actually viewable.
- Automation editor: the schedule is one row (frequency, time, day) and a weekly schedule can pick several weekdays, the time zone defaults to the browser's with a one-click reset and a picker behind "Change", and when editing the enabled switch sits in the dialog header.
- Chat UI polish: sidebar rows carry hierarchy in tone rather than one flat size, composer and message-action buttons have a rest state and the app's own press curve, a code block's copy/download sit on a header bar inside the block (and are now localized), text-file tiles show their type instead of a 4px content peek, and the composer draws a line around itself while a turn runs.

### Fixed
- Memory no longer stores the assistant's own self-description (name, abilities, promises) as facts about the user: the background fact sweep and `memory_fact_write` both keep a fact's subject to the person or the project.
- Inline math written as `$…$` now typesets instead of showing raw LaTeX; a price like `$5 and $10` is still read as text.
- A reply whose first formula, code fence or diagram appears while it is still being written now gets the matching renderer even when an earlier reply in the same page already downloaded it — before, such a reply kept showing raw LaTeX or unhighlighted code until the page was reloaded.
- Dictation no longer repeats phrases (Chrome for Android reported each one twice; Safari re-lists what it heard after a pause), and editing the composer while dictating no longer re-inserts what was already heard.
- Streamed replies arrive word by word at an even cadence instead of in clumps of two or three: at an ordinary model's pace the client pacer released a whole server batch per tick, so the cadence on screen was the 100 ms publish interval, and an uneven publish (the periodic snapshot write) passed straight through to the reader.

## [0.41.0] - 2026-09-07

### Added
- Dictation: a language picker beside the microphone, remembered per browser (defaults to the UI locale).
- Chat: the sidebar and the files panel resize by dragging the edge they share with the conversation (arrow keys, Home/End; double-click resets); widths are remembered per browser, and the conversation never drops below 28rem. Shoving a handle well past its minimum closes that column, and re-opening it restores the width it had; a collapsed sidebar pulls back open with the same drag (click or Enter on its edge works too).
- Chat: highlight a passage of an open text or Markdown file to quote it, explain it, or ask about it in the composer; the prompt names the file.
- Chat: a file shown in the files panel can be taken full-window from its header and put back; Escape steps back to the panel. Opening a file anew always lands in the panel.
- Chat: whether the files panel was open, and which file was shown in it, is remembered per chat in the browser (50 most recent chats) and restored on the next desktop visit; a file that is gone since is forgotten quietly.
- Chat: a "⋯" menu in the chat header with the same actions as the sidebar row (rename, regenerate title, pin, archive, move, export, share, delete). `GET /api/chats/[id]` returns the row to its owner.
- Steer a running reply: Alt+Enter in the composer (or the new action on a queued message) folds your text into the turn already in progress at its next step, without stopping it. Capped at 10 steers of 4000 characters per turn; a turn that finishes first falls back to sending the message normally.
- Chats waiting on the user (approval card, agent question, failed reply) are grouped at the top of the sidebar with their own marker and a count in the tab title. Derived from each chat's last message: answering clears an approval or question, opening the chat clears a failure.
- Telegram: messages sent in quick succession (2.5 s of quiet, 12 s at most, 20 messages or 100 KB) are grouped into one turn instead of a reply to the first fragment followed by a follow-up. Requires a platform restart to take effect.
- Search (Cmd+K) now also finds text inside messages, yours and the assistant's, with a highlighted snippet; opening a hit scrolls to that message. Tab starts a new chat with the typed text.
- Automations can be triggered by a webhook: a private URL per automation (`POST /api/hooks/automations/<token>`, the URL is the credential; `Idempotency-Key` de-duplicates for 24 h; the body is quoted into the run as untrusted data). Rotate the address from Settings → Automations.
- Automations: optional daily run limit — runs past it are skipped and counted visibly in Settings and in the webhook's 202, never silently. "Run now" is not limited.
- Automations: "one ongoing chat" mode appends every run to the same conversation instead of opening a new chat per run.
- Automations: optional "only run when…" condition (`run_when`, one sentence), checked by a small model call before each firing; an unmet condition skips the run visibly with its reason (`last_skip`), never as a failure. "Run now" ignores it.
- The chat says when a message from Telegram, another device, or an automation is waiting behind the current reply, with "Send now" and "Don't send".
- Telegram: a message that lands behind a streaming reply gets a short notice with a "Don't send" button. Requires a platform restart.
- `POST /api/chat` responses carry `deduped: true` when the message folded into a turn that was already queued.
- Automations: "Notify: only when there is something to report" (`notify_mode: when_needed`) gives the run a `nothing_to_report` tool; a run that calls it ends without a Telegram message, a notification or an unread mark, and shows as one muted row in the chat that unfolds into the full turn (steps and reply). Quiet runs are counted per day in Settings.
- Automations: per-automation "Also send to Telegram" switch (`deliver_telegram`, default on); off keeps results in the web chat only.
- Chat: dictation — the microphone takes the send button's place while the message is empty and dictates with the browser's own speech engine (Chrome/Edge send the audio to Google, Safari to Apple; nothing reaches Capka's server; Firefox has no engine and shows no button). Ten-minute cap, one-step undo, a placeholder that says whether the microphone is heard, plain-language messages for a missing permission, no microphone, no network or a non-HTTPS page, and a level meter showing which microphone the browser uses.
- Chat: "Regenerate title" in a chat's menu re-derives the name from the active branch (first question, latest reply) with the background model; a hand-typed rename still sticks until asked.
- Chat: stored secrets per chat ("+" menu in the composer). A value is encrypted at rest, set as an environment variable on every sandbox command of that chat, named but never shown to the model, and redacted out of command output as `[secret:NAME]`. Injection needs the controller image from this release; an older controller runs commands without the variables.

### Changed
- Chat secrets: a value must be at least 6 characters (was 4); shorter existing values are no longer injected or redacted. A project's chats may hold at most 512 secrets together (`TOO_MANY_IN_PROJECT`).
- Message search (`GET /api/search`) is served by a GIN index on `messages.content`; the migration builds it on first boot after upgrade.
- Chat menu: actions are grouped (share, rename, regenerate title | pin, archive | move to project, export | delete) in the sidebar row, the header "⋯" and the touch sheet alike.
- One control/row/surface scale across the app, written down in `globals.css`: controls 36px (inputs, selects and buttons alike), list rows 40px with 15px text and 20px icons, floating surfaces (menus, popovers, select lists, dialogs) 16px radius with rules inset to the padding.
- Chat, desktop: opening a file shows it inside the files panel beside the conversation instead of a dialog over it; Escape returns to the file list, closing the panel puts the file away. Phones keep the viewer, always full-screen and without the size toggle.
- Chat: the jump rail at the right edge is quieter (hairline marks, dimmer at rest, full weight on keyboard focus) and its list aligns every row's text on one edge with the full message on hover.
- Chat: thinking levels are named Off / Low / Medium / High (Вимкнено / Низький / Середній / Високий); the explanations under the slider are unchanged.
- Chat, phone: the model overlay no longer opens the keyboard by itself, and the thinking slider steps aside while a search is being typed.
- Chat: the paperclip became a "+" menu (files, folder, secrets, and shortcuts to skills, connectors and plugins); connected folders show as chips on the rail above the composer card with their sync state and a reconnect action, and the model and thinking controls moved to the right of the footer beside the send button.
- Chat: a new chat opened inside a project says so under the greeting (a pill with the project name), instead of looking like a loose chat until the first reply.
- Chat: a user's own messages render as Markdown (lists, bold, links, code fences) the same way replies do; a single Enter still reads as a line break.

### Fixed
- Chat secrets: a sandbox command is refused (and can be retried) when the workspace's secret list cannot be loaded, instead of running with only this chat's values redacted. Line-wrapped base64 output (76 and 64 columns) is redacted too.
- Folder sync: `POST /api/folders/upload` refuses to write into a folder another window is syncing, whether or not the request names a lease, and answers only after every file write has finished.
- Chat: messages queued behind a running reply are held, not sent, while the chat's model is unavailable.
- Chat: when a chat's model is no longer available, the composer stays with a notice above its footer and the model picker in place, instead of a banner that offered no way to pick another model.
- Chat secrets: a short value's unpadded base64 form is now redacted; an older secret from a sibling chat in the same project is never dropped from redaction.
- Steer: text left over after a turn no longer overrides a message sent at the same moment; it lands on a side branch instead.
- Folder sync: an upload chunk cannot leave after the sync lease is lost, and `POST /api/folders/upload` rejects a stale lease (`LEASE_GONE`) when the bridge passes one. A rejected state write now fails the sync instead of reporting success.
- Telegram: shutdown gives an album or burst still downloading the time left in the 35 s grace period instead of cutting it at 3 s.
- Chat: the cited-sources list under a reply keeps its outline on all four sides, and the stacked source marks no longer cover each other's letters.
- Automations: the daily run limit and the "one ongoing chat" thread are decided under a row lock, so two webhook calls arriving together can no longer both run and both open a chat.
- Automations: a webhook automation with no `max_runs_per_day` of its own now runs under a platform ceiling of 100 per day (`DEFAULT_WEBHOOK_RUNS_PER_DAY`); set a limit on the automation to override it.
- Search: results come only from the visible conversation, never from a branch abandoned by an edit or regenerate; the substring pass is skipped when whole-word matches already fill the answer.
- Folder sync: two conflicts on the same file within a minute no longer overwrite each other's kept copy; conflict names carry seconds and a counter, and are checked against both sides before writing.
- Folder sync: a long sync renews its lease while it runs and stops the moment another window takes the folder over; the shared merge base is written with an atomic compare-and-swap, so two tabs can no longer both "win".
- Moving a chat into a project now says which connected folders could not come along (a folder with the same name was already there) instead of a plain "moved".
- Chat: a `~~~` code fence in a user message is left exactly as typed, like a ``` fence; the microphone detaches every listener when dictation stops.
- Chat secrets: values shorter than 4 characters are refused (the redactor never hid them), encoded forms of a value (base64, hex, URL-encoding) are redacted from command output too, and a chat holds at most 32 secrets (the sandbox limit) instead of breaking every command at the 33rd.
- Chat secrets: in a project, a secret stored in one chat is redacted from command output in every chat sharing that workspace (a background job's log could reveal it to a sibling chat).
- "Regenerate title" and storing or deleting secrets require a writing role; a viewer can no longer do either. Regenerating a title also passes the same budget and rate limits as sending a message.
- Chat: a steer that arrived while the last step was being written is kept as a message even when that turn then fails or is stopped; it is auto-answered only after a clean finish, and that follow-up passes the budget and rate limits.
- Chat: a queued follow-up is removed from the browser's storage only after the server took it, so closing the tab mid-send no longer loses the text; two tabs no longer overwrite each other's queue.
- Telegram: in a group, messages from two linked people no longer merge into one turn credited to whoever sent last.
- Telegram: stopping or redeploying the platform flushes a half-collected message burst into the queue instead of dropping it.
- Automations: a "tell me only when there is something to say" run shows no live draft in Telegram while it works; it either sends one final message or nothing.
- Chat: the "scroll down" pill no longer lands on top of the composer when the on-screen keyboard closes.
- Chat: clicking a picture in the viewer zooms in where the pointer is, as its cursor has been promising, and clicking again zooms back out; a large capture goes straight to 1:1. Double-tap still zooms on touch.
- Folder sync: an edit that kept a file's byte length is now detected (`GET /api/sandbox/files` forwards `hash=1` to the controller, so the planner compares content hashes instead of sizes).
- Folder sync: a folder named in Cyrillic keeps a readable, distinct name in the workspace (`Звіти` → `zvity`) instead of collapsing to `folder` and merging with every other Cyrillic folder. Latin names keep their separators as `-` (`My Reports` → `my-reports`).
- Moving a chat into a project carries its connected folders along; a folder whose name is already taken in the project stays behind and is named in the response (`foldersNotCarried`).
- Folder sync: when a file was edited on both sides, the losing version is kept beside the winner as `<name>.conflict-<date>.<ext>` on both the computer and the workspace instead of being overwritten.
- Folder sync: a directory holding a file this run writes (an agent's new file inside a folder deleted on the computer) is no longer deleted in the same run.
- Folder sync: a run that stood aside for another window's lease shows "another window is syncing" instead of "synced just now"; a failed lease request stops the sync rather than running it unprotected; folders waiting to be reconnected are named in the status instead of being hidden behind the last-synced time.
- Folder sync: "Reconnect" distinguishes a lapsed permission (one click) from a folder this browser has never linked ("Choose the folder again"), and refuses a different folder picked by mistake; a same-named folder attached from another chat is recognised by its handle, a genuinely different one takes a `-2` suffix.
- Folder sync: the first sync after connecting a folder shows progress in the "+" menu.
- Files: "open in a new tab" shows text and Markdown files (served as `text/plain`) instead of downloading them; the link is offered only for what a browser will display.
- Chat: the microphone button did nothing in development builds (React strict mode disposed the dictation engine on mount); production was unaffected.
- `GET /api/tasks?chatId=` reports the chat's running turn instead of the newest row, so Stop cancels the streaming reply and steering works while a follow-up is queued behind it.
- Cancelling a queued turn removes it and releases its budget hold immediately instead of leaving it waiting until the current reply ends.

### Security

- The automation scheduler re-checks the owner on every run: automations of suspended accounts, deleted projects, or users out of budget are switched off with a visible reason instead of spending the shared key. `automations_enabled` now also stops the scheduler tick, not only new automations.

## [0.40.0] - 2026-09-06

### Added

- Highlight a passage of a reply and a small bar offers Explain / Simpler / Shorter / Ask; each puts the passage, quoted, into the composer for you to send. Pointer devices only.
- File tiles under a reply show `+added −removed` lines for files the turn wrote. `write_file`/`str_replace` now report sizes, so it appears for turns run after this deploy.

### Changed

- Model picker: a brand's models are ordered newest version first, flagship tier first (Gemini 2.5 Pro, 2.5 Flash, 2.5 Flash Lite, 2.0 Flash…), and dated snapshots of one model fold into a single row with a «N versions» chip; search shows every snapshot with its own tail (`2024-08-06`, `thinking`).
- Model picker: speech, transcription, embedding, image and other non-chat models sit behind one «N more auxiliary models» row at the foot of a brand's list; search still finds them.
- Model names derived from ids keep acronyms (`GPT 4.1`, `ChatGPT 4o`, `TTS 1 HD`) and re-join dashed versions (`Claude Opus 4.8`, `Claude 3.5 Haiku`); a trailing `*` some aggregators append is dropped.
- Model picker: the brand rail names each company next to its glyph instead of showing glyphs alone.
- Model picker rows show context size and capability marks at rest (dimmed, full on hover) instead of only on hover; an unknown price is a dash with a «Price unknown» hint rather than three dots, and the price tooltip leads with a word (Budget / Moderate / Premium / Very expensive).
- Failure notices in the chat are calmer: the «could not load messages» banner is a raised pill with a «Try again» button instead of a red plate across the column, a failed tool's output keeps its own text colour on a lightly tinted surface, and the model picker's error keeps its sentence in ink.
- The (i) popover on a reply opens on the plain facts (model, time, work time, steps); token counts, request breakdown and the admin's cost/routing rows sit behind one «Details» disclosure.
- A code block that is still streaming is not syntax-highlighted until its fence closes; finished blocks are unaffected.
- The sources under a reply are a stack of source marks and a count that opens the list, instead of a grid of tiles.
- Switching theme freezes transitions for the flip, so it lands as one repaint instead of hundreds of colour fades.
- Reply paragraphs use `text-wrap: pretty`.
- Each streamed word fades in on its own on top of the client-side pacing, so the leading edge of a reply reads as a soft gradient rather than a hard front; code blocks are not animated.
- While a reply is inside a code block the client releases it in fewer, larger pieces (tick ≥150 ms), so the syntax highlighter re-runs a third as often on a growing block.
- Files staged in the composer enter with the same staggered pop as a finished turn's file tiles.
- Markdown downloads syntax highlighting, maths and diagram support only when a message actually contains code, a formula or a mermaid fence, instead of all three on the first message rendered.
- Brand glyphs are drawn from path data in the repo and `@lobehub/icons` is gone: the chat's largest chunk drops from 836 KB, and the lockfile loses 243 packages (antd, @lobehub/ui, emoji-mart and their trees) with no other version changed.
- The dashboard validates the session once per request instead of once in the layout and again in the page, and `setup_complete` is read until it is true rather than on every render.
- Each route group serializes only the message namespaces it renders: a signed-out page now ships 6% of the catalog and a chat page 51%, while settings pages ship ~14% more because they nest inside the dashboard scope.
- A tab holds one `/api/events` stream instead of two: the sidebar and the chat panel share it, halving the Postgres `LISTEN` subscriptions and heartbeat timers an open tab costs, and moving between chats no longer reconnects.

### Fixed

- MCP tool schemas that carry `propertyNames` (Zod 4 emits it for `z.record`) no longer make Gemini reject the whole request through LiteLLM/OpenRouter; the keyword is stripped where MCP schemas enter the model call.
- A client that disconnects while `/api/events` is still subscribing no longer leaks its Postgres LISTEN callback and heartbeat timer; each such disconnect left a dead callback that every later NOTIFY for that user fanned out to.
- A failed status poll is no longer read as a finished turn: a 500 or 429 from `/api/tasks` dropped a streaming reply to idle and removed the stop button.
- One markdown plugin chunk failing to download no longer leaves the whole transcript unhighlighted, with no retry until a reload.

## [0.39.0] - 2026-09-05

### Added

- Models added to the catalog in the last 14 days carry a «New» badge in the picker, with a «New» tab that appears only while there are any. Adds `models.first_seen_at`; the migration leaves pre-existing rows unmarked, so nothing on an existing instance reads as new.
- The model picker has a «Recent» tab: the models you last ran turns on, newest first, read from the spend ledger (settled turns only, 30-day window). It is not rendered at all until there is history to show.
- The (i) popover on a reply lists every request the message caused, grouped by what each bought (reply, chat title, remembering); admins also see the tokens and cost of each background pass.
- Auto-titling, per-turn memory extraction and compaction are three switches under Agent mode; a raw profile now does no background work at all.
- `aux_model` (Settings → Connections) runs chat titles and memory extraction on a cheaper model than the conversation; empty keeps today's behaviour. It is declined when it sits on a different key pool than the turn (shared vs own), and compaction ignores it by design — it reuses the turn's cached prefix.

### Changed

- Streamed replies are paced on the client: words appear at a steady, readable cadence instead of ~250 ms slabs, and the per-word fade-in and the blinking caret are gone.
- Usage rows record what the spend bought (`usage.purpose`), and the admin usage API returns a `byPurpose` breakdown. Existing rows stay unattributed; no back-fill.

- A model the catalog does not know is assumed to have a 128k context window (was 32k), and the first `context_too_long` rejection that names the real window records it per model, so later turns compact against that figure. The learned value survives catalog re-syncs.

### Fixed

- One unreachable connection no longer empties the model picker or reports its models as removed: the other connections still load, and the chat says the connection is not responding and offers a retry instead of «this model is no longer available».
- Regenerating a reply after switching models now persists that model (and thinking depth) on the chat, so the picker, the model a new chat opens with, and the sidebar order all reflect the re-run.
- A Gemini context overflow («exceeds the maximum number of tokens allowed») is now recognised as one, so it gets the emergency trim and retry instead of a generic error.
- An empty reply between two tool calls no longer draws a blank ruled block in the transcript, and the steps around it stay on one activity rail instead of splitting in two.

- The live «Thinking…» row under the activity rail uses the rail's own row anatomy (20px glyph, 15px muted label, same inset), so it no longer sits offset and bold below the steps.
- A turn that has streamed text and then goes silent (a provider that does not stream tool-call arguments, e.g. Gemini generating a file) shows the «Thinking…» row after 2 s instead of nothing.

## [0.38.0] - 2026-09-03

### Added

- `scripts/release-gate.sh` checks a tree before `npm run release` (migrations generated, journal timestamps increasing, locale parity, typecheck, lint); run it by hand, it is not wired into the release script.
- The worker reports any `note_claims` / `vault_edges` divergence every six hours as a `vault contains parity diverged` warning per space; it never repairs.
- The assistant edits a memory file in place (replace a passage, insert a paragraph, rename it) instead of rewriting the whole file.
- Topic sections (You / Topics / Areas / People); the assistant records what it learns as short topic files during the chat.
- A turn that wrote memory lists each saved item on its activity rail with one-click undo, and the rail header shows the count.
- When a fact the assistant saved contradicts one already stored, the memory page shows both side by side and one click keeps either or both.
- The assistant can write and update project notes, and link them to each other; links are stored as ids, so renaming a note updates every reference.
- The assistant can file a saved fact or note under a topic.
- `memory_open` lets the assistant read one saved item in full by its handle.
- The assistant now saves facts to memory immediately, with no confirmation step; everything it saves appears on the memory page with one-click undo.
- Vault tool results are capped per call and per turn (50,000 bytes across all memory and document tools), so prompt cost stays flat as the vault grows.
- Topic membership is now written to `vault_edges` alongside `note_claims`; existing memberships are back-filled at boot, a parity check runs on every write outside production, and `POST /api/admin/vault/reindex` reports it as `containsParity`.
- Notes are searchable by the assistant: `memory_search` now returns note rows beside facts, filtered by the note's own trust class.
- Notes now store their body in immutable revisions (`vault_note_versions`); the backfill runs at boot and needs no operator action.
- New admin-only `POST /api/admin/vault/reindex` (body `{"spaceId": "..."}`) rebuilds one space's memory search index.
- The memory search index is now written with every fact and topic it projects; the boot migration back-fills every existing space.
- Memory search is now full-text plus trigram. The boot migration runs `CREATE EXTENSION pg_trgm`; the database role must be allowed to create extensions or the migration fails.
- New `vault_nodes` / `vault_edges` tables; applied automatically at boot, no operator action.
- Every vault claim, note and document now has a `vault_nodes` row; the backfill runs in the boot migration.
- Vault claims carry a server-assigned trust class and a generated `prompt_access` channel; existing claims are mapped from `review_status` by the boot migration.
- Vault data foundation (content-addressed blob store; sources/versions/fragments/citations schema) — groundwork for project knowledge.
- Facts can now be deleted from the memory page, including sensitive ones the assistant is not allowed to read.
- The memory page now says how a fact gets saved — by telling the assistant in a chat — and why the set-aside list is waiting.
- A "forget everything" control on the memory page removes every recorded fact and every set-aside candidate across the user's own memory and all their projects; the audit trail of the reset is kept.
- Facts the assistant recorded but could not activate can now be kept or discarded on the memory page, with the wording editable first.

### Changed

- Similar topics are not merged automatically yet; the assistant edits the existing file instead of opening a second one.
- Opening an existing chat shows a quiet transcript skeleton until its history arrives, instead of an empty pane.
- Images in replies load into a reserved box and fade in; a broken image shows a labelled chip instead of disappearing.
- Markdown tables in replies drop the grey header band, take their content width, use tabular digits, and show their copy/download controls on hover.
- On wide screens the first column of a wide markdown table stays pinned while the rest scrolls sideways, with a seam that appears only once scrolled; phones pan the whole table.
- On wide screens a markdown table fills the text column, and one wider than the column grows into both margins before it has to scroll.
- A markdown table's fullscreen view uses the same styling as the transcript instead of a boxed default, with an opaque sticky header.
- The reasoning spoiler's label fades when it changes from the live stopwatch to the final duration instead of snapping.
- The memory page is a list of topic files grouped by section, each opening to its text, its trust tag and the facts filed under it; a file can be deleted with one click and put back from the toast.
- Streamed replies fade in word by word and no longer re-render the whole message when the turn ends; the caret blinks only while the model pauses.
- Chats longer than twenty messages fold the older ones out of layout once the transcript settles; scrolling back renders them in place at their measured size.
- The chat navigator highlights the hovered or active turn with one pill that glides between rows, and a single-choice question marks the chosen option the same way.
- Activity-rail rows and the controls under a finished reply rise in with a short cascade, and the line between steps is drawn in rather than present from the start.
- The memory page lists everything the assistant saved, each row tagged with where it came from; the old review queue becomes a read-only "Earlier suggestions" archive that expires 30 days after this release.
- Facts found by post-turn extraction are saved directly instead of waiting in a review queue; legacy memory documents migrate as assistant conclusions, not as confirmed facts.
- The person card and the capability rule dialog use hairline rows instead of boxed items; the Allow / Ask / Deny switch is the shared segmented control and no longer stretches across the dialog.
- Text fields carry the same edge weight as buttons, and every grey well in Settings (segmented switches, code and command boxes, category chips) is recessed again instead of rendering as a white pill on the page.
- Settings: every page is built from one set of blocks (page title, section with its one action on the title line, rows divided by hairlines straight on the page instead of cards, radio choice, note), with three type sizes for page, section and row; the tab/filter switcher is the same control on every page.
- Settings: the sidebar search field is gone; the app sidebar's search button (⌘K) already finds every setting. The people, analytics and activity switchers, the key-mode picker and the sign-in page now use the shared controls.
- Settings → Providers: the model-filter limits are rows with the value read back in words; "Add provider" sits on the section title. Settings → Security: the encryption-key section now shows its status as a row instead of a heading over nothing.
- Settings → Agent and Keys & limits: Save appears only once something differs from what is stored, instead of a permanently greyed-out button. The empty "User tiers" section was removed from Keys & limits.
- The assistant can undo a memory write it made in the same turn; anything older is still removable only by the owner on the memory page.
- Chat UI: one accent colour (ink-blue) for the focus ring and the unread dot only; hover/active surfaces and hairlines are a full step stronger, so the current chat and the hovered row are visible at a glance.
- The model and thinking controls now live in the composer footer on every screen; the floating pill under the greeting and the copy in the chat header are gone.
- The new-chat screen drops the "Recent" list (it duplicated the sidebar) and the drag-a-file hint; the greeting and mark are smaller.
- Tool steps render as a single bordered list — one row per step, details behind the chevron — instead of a timeline with ringed nodes and a "Done" cap.
- Sidebar rows are 15px; the chat search is a quiet borderless field; settings section labels are sentence-case.
- The interface palette is now graphite: a warm near-achromatic ramp with no accent hue, so colour is reserved for error, warning and success. Links are ink and permanently underlined; audit-log category badges are no longer colour-coded.
- Input fields are a white raised well with a mid-grey border instead of a sunken grey fill, so a field no longer looks like a disabled control. `--popover` again shares `--card`'s value.
- A correction the assistant cannot prove came from the user is stored beside the existing fact as a conflict rather than replacing it.
- `memory_search` now takes several query wordings per call and returns short run-local handles instead of `[id@revision]` addresses.
- Memory topics now fold by normalized title inside a space, enforced by `uniq_vnotes_topic_title`; naming an existing subject reuses it instead of creating a second topic.
- Two pre-existing memory topics in one space whose titles differ only in case or spacing block that migration: it retries and the schema stays at `0065` until they are merged, while the app keeps serving without the constraint. The first `[db] auto-migration failed` log line names the space and the title; later retries name only the index.
- Claim trust classes are now minted by one module (`src/lib/vault/grounding.ts`); no other code path can state a `source_class`.
- Memory search now matches by full text and trigram similarity instead of substring, so a misspelling or a different word order still finds the fact.
- The `withheld` count `memory_search` returns now includes sensitive facts still awaiting confirmation, not only kept ones.
- A proposed fact that duplicates one `memory_search` can already find — including a fact still awaiting confirmation — is answered "already known" and writes nothing, so the review queue no longer fills with duplicates.
- Agent memory is now a structured vault: facts with provenance, quarantine for web/tool-derived facts, full audit trail; existing memory documents migrate automatically at boot. The old memory editor is read-only until the new memory page ships.
- The memory page now shows topics, each fact's source conversation and what it replaced, and the facts set aside awaiting the user's confirmation (migration 0057).
- The memory page's topic rail is replaced by one searchable list of every approved fact, newest first (server-side search on `GET /api/memory?q=`, 200 rows per scope). No database change: topic rows stay as they are and the prompt manifest still lists topics.
- Settings search keywords moved into the message catalogs (`settings.search.*`), so each locale ships its own synonym list instead of one hardcoded bilingual string.
- Files carried into a project when a chat is moved land in an English subdir (`From chat "…"`), which stays stable across an interface-language change so a retry replaces rather than duplicates the copy.
- Web citations redesigned: [N] markers render as raised number pills with a hover card (title, domain, date), and the "Sources" footer is a grid of source tiles with domain monograms, one tile per URL, collapsing beyond six.
- The memory page shows a sensitive fact's text to its owner, blurred behind a per-row reveal control, instead of withholding it; the manifest and `memory_search` still withhold it from the model.
- A memory row's source line links to the conversation it came from, and a conflicting one names the fact it would replace.
- Conflicts raised by the assistant's own `memory_update` now name the fact they contest, like extraction-raised ones already did.
- The assistant can no longer save, correct or delete a memory fact on its own: every fact it records waits on the memory page until the user keeps it, and `memory_forget` refuses outright.
- Memory documents from the old system now migrate into the review queue instead of straight into memory, so the user keeps their carried-over facts once.
- A memory step in the chat timeline is labelled by what was attempted ("Memory proposal") rather than by a success that may not have happened.
- Facts no longer merge automatically: two facts about the same thing accumulate as duplicates and the user resolves them on the memory page (`vault_claims.slot_key` is a display hint; `uniq_vclaims_active_slot` dropped in migration 0058).

### Fixed

- Reverting or editing a memory file the owner already deleted is refused instead of writing a hidden new revision onto it.
- A `str_replace` whose text overlaps itself in the file is refused as ambiguous instead of editing the leftmost occurrence.
- `memory_note_write` rejects `topic` on a `str_replace`, `insert` or `rename` instead of silently ignoring it.
- Reading memory no longer counts as reading outside content: the assistant can edit an existing memory file in a chat that searched memory first.
- An in-place edit of a memory file can no longer cut a link in half or duplicate one, and a rename onto a topic title that already exists is refused instead of failing the write.
- Undo in the chat's "saved to memory" notice now reverts an edit the turn made to an existing topic file, instead of deleting the file and its whole history; the notice says how many files were updated apart from what was saved.
- A fact deleted on the memory page can be put back from the toast, and the per-fact delete no longer asks for confirmation first.
- A topic file linking a sensitive fact no longer prints that fact's words on the memory page, and a link to a fact that has since been replaced no longer shows the old wording.
- A topic file that links to a sensitive file no longer shows that file's title on the memory page.
- Undoing an edit from the chat's "saved to memory" notice refuses with a clear message if the file changed in the meantime, instead of dropping that later change.
- Empty topic containers no longer appear on the memory page as rows with a title and a date and nothing else.
- The unfiled list on the memory page now says how many facts it is showing of how many.
- A topic file the owner deleted and the assistant then re-used keeps the facts filed under it visible to the parity check, instead of reading as a divergence that blocks the next write into that topic.
- A topic file's row preview no longer skips a paragraph that merely starts with a hash ("#1 priority is …").
- Updating a note without naming a topic no longer re-files it under General.
- The "jump to end" pill no longer flickers while a reply streams.
- The greeting's composer and starter hints stagger in as designed; the delay never applied before.
- A fact the assistant saves with `memory_fact_write` now names the conversation it came from on the memory page, instead of reading "the conversation is no longer available".
- Keeping a correction on the memory page now actually replaces the fact it names, instead of leaving both facts live and asserting each to the assistant; if that fact was already replaced by something else in the meantime, the correction is saved beside it and nothing is superseded.
- Keeping a correction whose wording the memory already holds no longer records that wording a second time: the fact it contests is removed and the existing one is kept.
- Memory topics are identified by a stable key instead of their displayed title, so renaming one no longer forks it into two the assistant counts twice.
- Deleting a project now closes its memory for good: a post-turn fact extraction still running when the project is deleted no longer writes into the deleted project's memory (`spaces.retired_at`, migration 0056).
- Memory tool calls read as memory in the chat timeline instead of "Searched the web" with a globe — `memory_search` was matching the web-search name heuristic.
- A forked or cloned chat is named in the interface language — the "(copy)" suffix was hardcoded Ukrainian for everyone.
- Inline citation pills actually render in the web chat — the markdown sanitizer strips the attribute the previous CSS styling targeted, so markers showed as plain blue numbers and a `[1, 9]` group read as "19".
- A reply's [N] markers no longer resolve against a different message's sources (markdown processor cache collision on anonymous plugins).
- A chat whose first turn goes through an approval or "Ask" prompt is now auto-titled instead of keeping the placeholder name for good.
- The step timeline no longer opens an empty thought row for a reasoning part carrying only a line break, which some models emit between tool calls.
- A fact stated while answering an assistant question is now attributed to the user instead of waiting for confirmation.
- Keeping a set-aside fact whose slot a sensitive fact holds now works instead of failing with "try again" on every attempt.
- A sensitive fact quoted in a conflict line, or opened for editing, is blurred like every other sensitive statement on the memory page.
- The memory page no longer quotes an unverified claim as the fact a conflict would replace.
- The memory page's search no longer lets a slower, older request overwrite a faster, newer one's results, and a stale request failing after a newer one succeeded no longer blanks the whole page with a load-error panel.

### Security

- The assistant cannot create a new memory topic in a turn that read a document, a web page or a connector result; the item is filed under General and the assistant is told. Existing topics still take filings.
- A turn that has read untrusted content (a tool result, a provider-side search, an attachment, or a compaction summary of any of those) can no longer replace a fact the user stated; the correction is recorded as a conflict instead. The mark is stored on `messages.untrusted_ingress` and survives compaction and approval continuations.
- Forking or cloning a chat now carries each message's untrusted-content mark, and an imported conversation's messages are marked untrusted, so a copied history no longer reads as if the user authored it.
- A memory fact that looks like a credential is stored sensitive whatever wrote it, so it is never re-injected into a prompt and never returned by memory search.
- The boot-time memory migration logs only the error message on failure, so a failing statement's bound parameters no longer reach the log.
- Memory audit events (`audit_events`) no longer carry a fact's slot key or a forget reason, so no memory text survives a project delete; `memory_forget` accordingly no longer takes a `reason`.
- An unmigrated memory document is no longer sent to the model: the prompt's raw legacy fallback is removed, so an old document holding a credential cannot be disclosed on every turn while its migration fails.
- Lexical overlap with the user's own message no longer authorizes a memory write, so a fetched web page cannot rewrite or erase a fact the user merely mentioned.
- A credential straddling the 500/120-character truncation boundary is now flagged: the screen classifies the text as given as well as the text as stored.
- The boot migration's audit event no longer carries a document hash or character count, which together allowed a deleted document's text to be recovered by dictionary attack.
- The credential screen is now shape-based only (a long opaque run) and is documented as an advisory flag rather than a boundary; its English-only word list is removed, since it flagged `password: …` and missed the same sentence in every other language.
- A memory confirmation can no longer land on a fact that was superseded while the user was deciding; `vault_claims.approved_at`/`approved_by_user_id` record who approved each fact (migration 0058).

### Removed

- The unused `chats.kind` column and its `uniq_chats_memory` index are dropped (migration 0070); they shipped for a memory-page composer that was cancelled and nothing read them.
- Removed `memory_propose` and `memory_update`; the assistant writes facts directly and records corrections as conflicts.

## [0.37.0] - 2026-08-29

### Added

- The Telegram marker next to a message's timestamp now explains itself on hover ("Sent via Telegram"), like the other icon-only controls.

### Changed

- Telegram citations now ride native Bot API footnotes: [N] markers render as superscript references with a footnote section, instead of a quoted "Sources:" list (kept as the fallback when a marker only appears inside code).

### Fixed

- Web citation chips render as styled pills again; the transcript's link renderer dropped their attributes, so a `[1, 9]` group read as a bare blue "19".
- Citation chips no longer stay inert until a page reload on a freshly finished message that cites a previous turn's sources.
- The live "Thinking…" row now continues the activity rail as its next step, instead of floating a message-gap below the last one.

## [0.36.0] - 2026-08-28

### Added

- The "Ask" permission effect is now a real approval gate: a connector or skill set to "Ask" stays available to the agent, but every call suspends the turn with an Allow/Don't-allow card (web and Telegram) showing what would run and with what arguments; the decision resumes the turn. "Ask" previously behaved as a block.
- Web search through MCP connectors now yields citations: a search-shaped tool result (Tavily, Brave, Exa, Firecrawl, SearXNG, …) is recognized by shape, numbered, and rendered as a source list, and the reply's inline [N] references become clickable chips with a "Sources" footer. A number the model invents stays plain text, never a link.
- Telegram replies that cite search results end with a "Sources:" block resolving the [N] markers; six or more sources collapse behind an expandable quote.
- Streaming Telegram replies carry a native Stop button (Bot API 10.3): it cancels the turn the same way the web stop does, and the partial answer is kept as a real message instead of vanishing with the draft.
- Icon-only buttons across the web UI (composer, message actions, file panel, model picker, sidebar, settings) show a styled localized tooltip on hover/focus; keyboard shortcuts (e.g. ⌘B) render inside it. Desktop-only — touch is unaffected.

### Changed

- grammy bumped to 1.46.0 (Bot API 10.3).
- Citation numbers are now unique across a whole conversation branch (not per turn), and a reply citing a previous turn's search source still renders a working chip and footer entry.
- Search-result normalization keeps the publication date when the connector provides one (shown in the source panel and to the model).

### Fixed

- A skill set to "Deny" is now refused when the agent calls it by name; previously the policy only hid it from the skills list in the prompt.
- Telegram approval buttons now pin the exact suspended tool call via a digest (the raw id rarely fits Telegram's 64-byte callback limit); a stale unpinned card could previously approve a different, later call sight unseen.
- The Telegram Stop button now cancels exactly the draft it sits under; it could previously cancel a queued follow-up or, after `/new`, a turn in a different chat.
- Large JSON search responses (past the 30k output clamp) no longer lose their citations — sources are extracted before the result is bounded.
- A connector can no longer forge extra `[N] Title — URL` source lines through newlines embedded in titles or snippets.
- A stopped (partial) Telegram reply keeps its "Sources:" block, so its [N] markers stay resolvable.

## [0.35.0] - 2026-08-28

> **⚠ Breaking — a deploy reachable beyond loopback now refuses the first-run admin claim unless `SETUP_TOKEN` is set.** `scripts/up.sh` generates one there and prints a `#token=…` setup link, so the turnkey path is unchanged; a hand-rolled `docker compose up` on a public address must set `SETUP_TOKEN` and restart before finishing setup.

### Added

- The per-user shared folder (`/shared`) is browsable from the chat file panel — list, preview, download, delete. It was previously reachable only by the agent, which its own prompt invites to store reusable files there.

### Changed

- A tool result that carries one JSON value as text now goes through the same shape-driven rendering as typed output (record lists, tables, field grids), descending through metadata wrappers like `{success, data: {…}}`; JSON that matches no shape at least renders re-indented in monospace instead of as a single line.
- `SANDBOX_PIDS_LIMIT` now defaults to 1024 (was 256): under gVisor the budget is a high-water mark that is never reclaimed, so a working session exhausted it and the sandbox was killed outright. Deployments that pinned 256 should raise it.
- Provider model-listing failures no longer put the upstream response body in the error message.

### Fixed

- A sandbox command that exits non-zero now says so in the step panel ("Command exited with code N") — it previously rendered indistinguishably from a successful one.
- A sandbox killed under a running command no longer returns the container runtime's internals as that command's output: the session is invalidated and rebuilt, and the agent is told the sandbox restarted and that `/workspace` survived.
- Deleting a chat now tears down the sandbox session and folder attachments it owned; `attached_folders` rows carry a plain session key with no foreign key, so nothing ever reclaimed them. A chat inside a project shares the project's workspace and is left untouched.
- The provider model-listing cache is bounded at 100 entries: expired entries were only skipped on read, never evicted, so listing distinct `baseUrl` values grew platform memory for the life of the process.

### Security

- The first-run admin claim is fail-closed on a networked deploy (see the breaking note above). Exposure is decided from `PLATFORM_BIND` and `PUBLIC_URL`, never from a request header — a `Host: localhost` header cannot unlock it.

## [0.34.0] - 2026-08-23

### Changed

- A generic (MCP/plugin) tool step now shows its arguments as a readable label–value list instead of a highlighted JSON block; the verbatim JSON moved behind a folded "Technical details" link.
- Copy/download controls over code blocks and tables lost the floating white card look — they sit quietly on the content and firm up on hover.
- A tool result that is a list of records — typed `structuredContent` per the MCP spec, or repeated "Key: value" text blocks — now renders as a readable list with clickable links; markdown-shaped results (scraped pages) render as markdown. Anything else falls back to plain text unchanged.
- Tool results also render the MCP envelope's other block types: images inline, `resource_link`/`resource` as chips, a single typed object as a label–value grid, and homogeneous short record lists as a table.

### Fixed

- A platform that starts before its database no longer runs on a frozen schema until the next restart: a boot migration that fails is retried in the background until it lands.
- Hovering an expandable tool step no longer paints the highlight over the step's icon and timeline rail.
- Capka's own scratch files under `.capka/` (capture logs, background-job dirs, rendered previews) no longer appear as a turn's artifacts: a command whose output overran the inline cap surfaced its recovery log as the reply's only file tile. They remain readable and downloadable by path.

## [0.33.0] - 2026-08-23

> **⚠ Breaking — the first controller start after upgrading recreates every sandbox container.** Workspaces (users' files) survive the rebuild; a background job running inside a sandbox does not, so let long-running jobs finish before upgrading. The new HOME tmpfs is charged against `SANDBOX_MEMORY_MB`, leaving 64 MB less for processes unless you raise it.

> **⚠ Breaking — the sandbox image no longer renders LaTeX or CJK text.** TeX Live and the JRE are gone, so `pdflatex`/`xelatex` and `.tex` input fail; `fonts-noto-cjk` is replaced by `fonts-noto-core`, so Chinese, Japanese and Korean glyphs render as blank boxes.

### Added

- Pinch-to-zoom in the image preview, on touchscreens and on the macOS Safari trackpad.
- Swiping sideways on a touchscreen pages between the files in an image preview, the way the arrow keys and the header arrows already do.
- A file a tool step created, edited or read opens from the step's chip in the reply, which now carries a thumbnail of it.
- Sandbox image: ghostscript, aria2, 7zip, Ukrainian OCR (`tesseract-ocr-ukr`), ocrmypdf and typst, plus the Python packages polars, duckdb, fastparquet, python-calamine, weasyprint, msoffcrypto-tool and extract-msg.
- `SANDBOX_HOME_MB` sets the size of the sandbox's writable HOME tmpfs (default 64); like the other tmpfs mounts it is charged against `SANDBOX_MEMORY_MB`.
- `npm run sandbox:smoke [image]` runs the sandbox image's capability suite — document conversion, HTML/Markdown to PDF, diagrams, Ukrainian OCR, parquet — in a container built by the real container spec rather than a hand-written `docker run`. The release workflow runs it on every sandbox image it builds and refuses to publish if it fails.
- The sandbox image carries `/opt/capka/TOOLS.md`, generated at build time with the versions that actually resolved, and the agent is told to read it before installing anything.

### Changed

- A tool step now shows what the model sent — the command, the code, the file's new contents, or a before/after for an edit — above its result, with both labelled.
- The live status names a wait ("Setting up the workspace…") only once it has lasted about a second and a half, instead of flashing it for every short one.
- The sandbox image no longer ships TeX Live or a JRE (~500 MB): pandoc produces PDFs through weasyprint, and camelot/pdfplumber cover what tabula-py did. Workflows that invoke `pdflatex`/`xelatex` or feed a `.tex` file no longer work.
- Building the sandbox image now fails if a tool or Python module it is supposed to contain is missing, instead of shipping and failing at runtime.
- The controller refuses to boot when its deployment knobs and `DEPLOYMENT_KNOBS` disagree: an unforwarded knob ran containers on defaults while marking them stale, which rebuilt every sandbox on every boot.
- The sandbox image renders mermaid with a small built-in renderer instead of `@mermaid-js/mermaid-cli` (−460 MB, pinned via the `MERMAID_VERSION` build arg): `mmdc -i x.mmd -o x.svg|png|pdf` and the `-t/-b/-w/-H/-s` flags still work, while flags it does not implement are refused rather than silently ignored.
- The sandbox image ships `fonts-noto-core` instead of `fonts-noto-cjk`: better Latin and Cyrillic defaults, at the cost of CJK text rendering as blank boxes.

### Fixed

- Document conversion in the sandbox works again: the agent's `$HOME` is now a writable tmpfs, which the read-only rootfs had left immutable — `soffice --convert-to pdf` and the `html2pdf` shim were producing no file at all.
- Mermaid rendering (`mmdc`) and a plain `chromium` call work again: the image's `chromium` entry point passes `--no-sandbox`, without which Chrome cannot start under the container's dropped capabilities.
- `.parquet` files can be read in the sandbox; the image shipped pandas with no parquet engine installed.
- `markitdown` can convert office formats again: the image installed it without its optional extras, so every `.docx`/`.xlsx`/`.pptx`/`.pdf` conversion failed with a missing-dependency error.
- Tool output too long to show now states how much of it is displayed and offers the rest, instead of ending in an ellipsis that looked like the end of the output.
- A failed tool step now opens itself instead of staying collapsed, and its error is shown monospaced, scrollable and copyable rather than as a single unwrapped line.
- A tool still running when a turn hits its time limit or loses its worker is now recorded before it starts, so a restarted or continued turn is told the call may have taken effect instead of being told nothing ran. Migration applies at boot; no action required.
- "Continue" after a part-way failure now carries the previous reply's executed tool calls into the new turn, so continuing no longer repeats writes that turn had already made.
- The "Continue" button no longer stays disabled for good when the send behind it does not go through.
- A crashed turn whose tools already ran is now reported as partial rather than a total loss: the zombie reconciler reads the executed-call ledger, not only the reply's saved parts, so the user is offered "Continue" instead of a retry that repeats those writes.
- Image preview zoom now follows how far the wheel or trackpad moved rather than how many events the device sent, so a light two-finger swipe no longer jumps straight to maximum zoom.
- The image preview no longer lets a picture be dragged out of the window, and its zoom buttons no longer reset the zoom when clicked twice quickly.
- Background calls (a chat title, a memory doc, a summary) no longer pay a rejected request each for a model that cannot reason: the refusal is remembered once and shared with the main turn.
- The mid-turn context brake now re-engages on the first step after a turn restarts, instead of sending one unbraked request — on providers without a server-side context edit.
- The prompt-size estimate that arms that brake no longer under-counts tool traffic by up to a third: it divided bytes by 4, a prose ratio, for content that is almost entirely JSON.
- `message_effects.input` no longer stores a tool call's whole payload; rows are bounded to roughly what the recovery note can read. Existing rows are left as they are.
- A recovery note now names the file or record a large tool call targeted, instead of showing a prefix of the payload that pushed the identifying argument off the line.

### Removed

- `pdfkit` is gone from the sandbox image: it wrapped `wkhtmltopdf`, which the image deliberately does not install, so every call failed.

## [0.32.0] - 2026-08-23

### Changed

- The live status row on a running turn now names which wait it is (in queue, connecting to the model, setting up the workspace) instead of always saying "Thinking…", and its clock starts when the message is sent rather than when the model call begins.
- Durations in chat read in the interface language (`8 с`, `1 хв 32 с`) instead of latin `8s` and the ambiguous `1:32`.
- `MAX_STREAM_RECOVERIES`, `JOBS_KEEP_DIRS`, `OUTPUT_KEEP_FILES`, `VIEW_KEEP_DIRS` and `MAX_MCP_MEDIA_BYTES` now accept `0` as the policy it reads as — no re-streaming, keep nothing, always spill connector media to a file — where zero was previously replaced by the default.

### Fixed

- A turn whose model emits no reasoning no longer looks dead between a finished tool call and the next step: the status row returns for that gap instead of leaving the Stop button as the only sign of life.
- A negative, fractional or mistyped value for thirteen numeric knobs now falls back to the built-in default instead of being used as written: `TASK_TIMEOUT_MINUTES`, `STREAM_IDLE_SECONDS`, `MAX_STREAM_RECOVERIES`, `MAX_AGENT_STEPS`, `PG_POOL_MAX`, `WORKER_MAX_CONCURRENCY`, `JOBS_KEEP_DIRS`, `JOB_LOG_CAP_MB`, `OUTPUT_KEEP_FILES`, `OUTPUT_FILE_CAP_MB`, `VIEW_KEEP_DIRS`, `MAX_MCP_MEDIA_BYTES` and `MAX_MCP_TOOL_DESC_CHARS`. `TASK_TIMEOUT_MINUTES=-1` aborted every turn within milliseconds, and `WORKER_MAX_CONCURRENCY=10g` ran ten tasks at once.
- Boot config warnings name the value that will actually run for each knob rather than always claiming a fallback — `PG_POOL_MAX=10g` is reported as falling back to 20, and a value the reader genuinely honours is not reported at all.
- `MCP_DEFER_TOKEN_PCT` and `MCP_DEFER_TOKEN_MAX` no longer warn at boot for `0` or a fractional value; both are honoured, and only the warning said otherwise.
- `FORCE_TEXT_AFTER_STEPS` is validated against the ceiling `MAX_AGENT_STEPS` sets rather than as a standalone integer, so a value above that ceiling is reported instead of silently clamped.
- A model that rejects reasoning outright is remembered, so it stops paying a rejected provider request and a full stream restart on every turn.
- Reasoning clearing on Anthropic no longer switches on at 12% of a large context window: it has its own uncapped half-the-window threshold instead of sharing the tool-clearing trigger, which is capped at 120k and measured 15-58% more expensive than carrying reasoning on deep tool loops.

## [0.31.0] - 2026-08-22

### Added

- `WRAP_UP_AFTER_FRACTION` (default `0.8`): a turn stops calling tools once it has spent this much of its run-time budget and answers with what it has, instead of being cut off mid-tool when the deadline fires.
- `MAX_TURN_TOOL_OUTPUT_CHARS` (default `400000`) caps the total tool output one turn may produce. Past it the turn stops calling tools and answers with what it has, bounding both context growth and spend regardless of what the provider reports.

### Changed

- Workspace archives download as `.zip` instead of `.tar.gz`, named after the project or chat and dated (`Quarterly report — 2026-08-22.zip`) instead of a fixed `workspace.tar.gz`. Self-hosters who build images locally must rebuild `sandbox-controller`, which now installs `zip`.
- `TASK_TIMEOUT_MINUTES` now defaults to 20 minutes, up from 10 — the old ceiling was shorter than `MAX_AGENT_STEPS` tool calls at the controller's 30-second exec timeout, so heavy sandbox work timed out with step budget to spare. Both it and `WRAP_UP_AFTER_FRACTION` now reach the platform container in `docker-compose.yml`.

### Fixed

- Download filenames taken from a project name or chat title are now valid on every OS: `Q4: plan` was unsaveable on Windows, and a title ending in a dot saved under a different name than the one served.
- A turn that times out or loses its worker after producing work now offers "Continue" instead of advising a retry, matching what a stalled turn already did — retrying re-runs every tool and rewrites what the turn already wrote. Covers a turn reaped after a crash or restart, whose verdict comes from the zombie reconciler rather than the worker.
- A tool call that ran and then threw now counts as work worth keeping, so a turn cut short right after one is no longer reported as a total loss — a script can write three files before it fails.
- A malformed `WRAP_UP_AFTER_FRACTION` is reported at boot instead of being clamped in silence.
- A deep conversation on Anthropic now also sheds old thinking blocks server-side, not just old tool results. Only past the same depth threshold: the strategy has no trigger of its own, so applying it to every request would cost more cache than it saves.
- Nineteen tuning knobs the platform reads at runtime are now settable under Compose and documented in `.env.example` — `MAX_TOOL_OUTPUT_CHARS`, `MAX_TOOL_OUTPUT_LINES`, `STREAM_IDLE_SECONDS`, `MAX_STREAM_RECOVERIES`, `WORKER_MAX_CONCURRENCY`, `PG_POOL_MAX`, five workspace-retention caps, five MCP caps, `CAPKA_STREAM_USAGE`, `CAPKA_SHARE_IMPORT` and `OTEL_SERVICE_NAME`. None of them could be set before.
- `BETTER_AUTH_URL` reaches the platform container again; the documented `PUBLIC_URL` fallback had become a silent no-op under Compose.
- Twelve newly reachable numeric knobs are validated at boot, and for the three tool-output caps a negative or mistyped value now falls back to the built-in default instead of being used as written — `MAX_TURN_TOOL_OUTPUT_CHARS=-1` stopped every turn from using tools at all.
- `ALLOW_DB_MASTER_KEY` now reaches the platform container, so the documented escape hatch for accepting a DB-stored key in production actually works.
- The mid-turn tool-traffic trim now keeps the three most recent tool exchanges it promises, instead of roughly one and a half.
- The mid-turn trim now also engages on endpoints that report no token usage, using a local estimate of the prompt rather than staying disengaged for the whole turn.
- A turn no longer finishes as successful when its reply row was deleted while the turn sat queued; it stands down instead.
- The per-run log line now also carries the prompt size, message count, recovery count and total tool output, so an opaque provider error is diagnosable from the logs and not only from the stored message.
- Admins keep seeing the raw failure detail for a turn that ran on their own key after the chat history is reloaded.
- A tool call the model malformed no longer appears in a restarted turn's recovery note as work that already ran, which could make the model skip it entirely.
- A turn interrupted right after a malformed tool call no longer tells the user that work was kept and can be continued, when nothing had run.
- A tool call that already ran is now recorded in its own `message_effects` table, so a turn that restarts or resumes no longer repeats a non-idempotent write whose record an emergency context trim had erased from the reply row. Migration applies at boot; no action required.
- `MAX_AGENT_STEPS` now reaches the platform container in `docker-compose.yml` and is documented in `.env.example`; it has never been settable in a Compose deployment.
- The mid-turn tool-traffic cut no longer sheds one message more than intended on a turn where a `view_file` image bridge is injected.
- A workspace file the agent merely mentioned no longer shows up in the log as a `sandbox download failed` error; a missing file is logged as a warning, and every sandbox download failure now names the session, the path and the status. The same rule now covers file listings, archives and uploads: a 4xx is logged as a warning, a 5xx as an error, and each line carries the session and status.

### Security

- The workspace access token no longer reaches the platform log. Any failed file listing or delete recorded the raw controller URL, whose query string carries the HMAC that authorizes access to that workspace.

## [0.30.0] - 2026-08-22

### Added

- `FORCE_TEXT_AFTER_STEPS` pins the step at which a long tool loop is told to stop calling tools and answer, instead of it tracking five below the agent step cap. Clamped to the cap, and passed through to the platform container in `docker-compose.yml`.

### Fixed

- Clearing a stale tool call now drops its arguments as well as its result, on every provider. A turn that writes a hundred rows carries those rows in the arguments and gets an id back, so clearing results alone shed almost nothing and the window kept filling.
- Tool-result clearing now triggers at `min(50% of the context window, 120k input tokens)`. On a 1M-context model the prompt had to reach half a million tokens before anything was shed.
- A long tool-calling turn now sheds its own accumulated tool traffic mid-turn on providers without a server-side context edit, from the step where the prompt crosses that trigger until the turn ends. Needs per-step token usage from the provider, so an endpoint that rejects `stream_options` is not covered. Nothing trimmed inside a turn before: compaction is evaluated at a turn boundary, and only Anthropic served directly had an edit of its own.
- A turn that restarts mid-flight — a context overflow, or a provider rejecting an attachment type, a reasoning effort, or its own echoed reasoning — no longer starts over blind to the tool calls it already executed, so it is far less likely to repeat a non-idempotent write (an upload, a create). The restart carries a bounded list of what already ran, flagging any call that errored as needing verification. Advisory to the model, not an enforced guard.
- An approval or `ask` continuation now inherits the executed tool calls recorded in the reply row, instead of starting with an empty record of them. Calls dropped from the row by an earlier restart are not among them.

## [0.29.0] - 2026-08-21

> **⚠ Breaking — the first controller start after upgrading recreates every sandbox container.** Workspaces (users' files) survive the rebuild; a background job running inside a sandbox does not, so let long-running jobs finish before upgrading. A deployment that already set `SANDBOX_EGRESS_ALLOW` must also `docker compose down` before `up`, because the sandbox network now has a fixed subnet and Docker cannot change one in place.

> **⚠ Breaking — a container with IPv6 but no usable `ip6tables` now refuses to start.** Those rules were previously skipped in silence; if this bites, enable `ip6_tables` on the host kernel.

### Fixed

- `SANDBOX_EGRESS_ALLOW` now has any effect at all: the proxy endpoint never reached the container, so a gated sandbox came up with the open-egress firewall — which, on a network with no route off it, means no internet whatsoever — and was rebuilt on every controller start.
- A sandbox whose entrypoint refuses to start now fails immediately with that entrypoint's own message in the controller log, instead of being handed out as a working session and surfacing later as an unexplained failure on the first tool call.
- The egress proxy now holds a fixed address (`SANDBOX_EGRESS_SUBNET`, `SANDBOX_EGRESS_PROXY_IP`), so recreating it no longer leaves every already-running sandbox permitting the address it used to have — silently, with no egress and no error. A deployment that already set `SANDBOX_EGRESS_ALLOW` must `docker compose down` before `up`, because Docker cannot change a network's subnet in place.
- The sandbox execution image is now refreshed on controller start when it came from a registry, instead of only being pulled when absent — an upgraded controller no longer keeps applying the previous release's sandbox firewall rules. A locally built image (`CAPKA_BUILD=1`) is never pulled over.

### Security

- Sandbox egress now verifies that its default-deny rule is *enforced*, not merely present in the table, and refuses to run otherwise — under a partial netfilter (gVisor) a rule can be accepted and still not filter, and that rule is what separates one sandbox from its neighbours on the shared egress network.
- IPv6 egress rules in the default (open-egress) mode are now fail-closed like the IPv4 ones, instead of best-effort: a v6-capable container that cannot install and verify them refuses to run rather than keeping an unfiltered v6 path to the LAN and to link-local/ULA metadata addresses.
- The container posture fingerprint now covers the resolved execution-image id, so a moved `:latest` counts as a posture change and boot reconciliation stops adopting sandboxes built from the previous execution image.

## [0.28.0] - 2026-08-21

> **⚠ Breaking — a pull-only deployment must follow the new `stable` branch, not `master`.** Coolify: change the branch to `stable`. `CAPKA_BRANCH=master` now requires `CAPKA_BUILD=1`, because images are published for releases only.

### Added

- CI moves a `stable` branch to each release once its images are published, so a pull-only stack gets its compose from the same release as `:latest`, instead of from a commit no published image matches.

### Changed

- `install.sh` and `scripts/update.sh` refuse to pair a development branch with prebuilt images, instead of deploying compose that is newer than anything pullable.
- `install.sh` derives the image tag from the ref it installs (and installs the matching ref for a bare `CAPKA_VERSION=vX.Y.Z`), so code and images can no longer come from different releases.
- `scripts/up.sh` rewrites an existing `CAPKA_VERSION` pin when the caller names a version, instead of only adding a missing one — an upgrade no longer keeps deploying the previous release's images.
- An explicit `CAPKA_BRANCH=master` is no longer silently redirected to the newest release by `install.sh`.

### Fixed

- `scripts/update.sh` no longer leaves a previous release's `CAPKA_VERSION` pin in `.env` when switching refs, which pinned old images against newer compose permanently.
- `scripts/up.sh` no longer prints a successful install while a non-platform service is crash-looping; it checks every service, and forgives a clean exit only from a declared one-shot (`db-init`, `sandbox`).
- `SANDBOX_CPUS`, `SANDBOX_BUSY_LEASE_MS` and `SANDBOX_BUSY_MAX_MS` now reach the controller — they were documented in `.env.example` but never passed through, so setting them did nothing.
- Building from source no longer pulls released `platform`, `sandbox-controller` or `sandbox` images over the ones it just built.

### Security

- With `SANDBOX_EGRESS_ALLOW` set, `egress-proxy` now fails the deployment on a controller image that predates it, instead of idling — an operator can no longer believe sandbox egress is restricted when it is not.
- A manual (`workflow_dispatch`) image build no longer moves `:latest` or the `stable` branch, even when aimed at a tag; it publishes a `sha-<commit>` tag instead, so only a release tag push changes what unpinned deployments pull.

## [0.27.0] - 2026-08-21

> **⚠ Breaking — the first controller start after upgrading recreates every sandbox container.** Workspaces (users' files) survive the rebuild; a background job running inside a sandbox does not, so let long-running jobs finish before upgrading.

### Added

- `SANDBOX_EGRESS_ALLOW` restricts sandbox egress to named hosts (`example.com`, `*.example.com`, `example.com:8443`) instead of the whole public internet. Blank keeps current behaviour; setting it adds an `egress-proxy` service and rebuilds sandbox containers, and needs a current `capka-sandbox` image (the firewall lives in its entrypoint). See SECURITY.md for what it does not cover.

### Fixed

- The `egress-proxy` service no longer crash-loops on a controller image that predates it, which made a stack tracking `master` against the published `:latest` images look like a failed deploy; it logs the mismatch and idles instead.
- Building from source (`CAPKA_BUILD=1`, `npm run docker:dev`) now builds `egress-proxy` as well, instead of pulling a released controller image over the one it just built.
- Stopping a reply now also stops the command running in its sandbox, instead of leaving it to burn CPU and write files until the 300s exec cap. Background jobs (`execute_bash(background:true)`) are unaffected — they are meant to outlive the turn.
- CI now runs the sandbox-controller's two database-backed suites (session store, controller HTTP API); they were skipping silently because `TEST_DATABASE_URL` was set nowhere.
- Turning sandbox egress off now applies to sandboxes that are already running: a live container whose network no longer matches the request is rebuilt instead of reused. Files survive; processes inside it do not.
- Long-term memory no longer spends a full-context model call on a pleasantry ("thanks" → "you're welcome") in a long chat, and no longer skips a short prompt whose answer was substantial. Cuts per-turn aux spend on long chats; memory quality is unchanged or better.

### Security

- Sandbox containers are now rebuilt when the network they should be on changes, so boot reconciliation no longer keeps a container whose posture matches its own (old) network. The container posture fingerprint now covers environment and network too, so the first controller start after upgrading recreates every sandbox once: workspaces survive, background jobs running inside them do not.
- An MCP connector's `env` can no longer set `HOME`, `npm_config_*`, or the XDG/UV cache dirs. A spec pointing `HOME` at the agent-writable `/workspace` got its planted shell profile executed as the `mcp` uid, which holds every connector's secrets.

## [0.26.0] - 2026-08-21

> **⚠ Breaking — the first controller start after upgrading recreates every sandbox container.** Workspaces (users' files) survive the rebuild; a background job running inside a sandbox does not, so let long-running jobs finish before upgrading.
>
> **⚠ Breaking — a reply the model cuts off at its own output-length limit now finalizes as `failed`, not `completed`.** A deployment whose gateway or local model server has a small default `max_tokens` will see ordinary turns marked failed and automations auto-disable after three of them; raise that limit before upgrading.

### Added

- Settings → Usage breaks spend down by provider connection and can filter by one (`?configId=`), so two keys of the same provider are told apart. Spend recorded before this release, and spend whose connection was deleted, groups as "Unattributed".

### Changed

- The monthly spend cap (`tiers.limit_month`) is now the calendar month and resets on the 1st, instead of a rolling 30 days; the "near their monthly budget" alert counts the same window. Existing caps keep their value.
- The app's metadata `description` and the PWA manifest now read "Self-hosted AI coworker. Give it the work, get the finished files." instead of "Personal AI Platform", matching the website; search snippets and the install prompt change on the next deploy.
- `README.md` and `PRODUCT.md` lead with what comes out (finished files) and where the work runs (an isolated sandbox on your server) instead of "workspace, sandbox, file storage". `docs/POSITIONING.md` holds the canonical wording for all four surfaces, including the website in its own repo.
- `SECURITY.md` now states what gVisor costs — host install, syscall speed, a share of `SANDBOX_PIDS_LIMIT`, the `--net-raw=true` egress requirement — next to what it buys, so `runc` vs `runsc` is a decision an operator can make without reading the install script.
- Markdown tables in a reply scroll edge to edge on a phone instead of inside a narrow inset box, and carry a shadow on whichever side still has content off-screen; the frame around them is gone on every screen size.
- Model and icon pickers now sit on the app's field scale, so forms holding them (Add provider, connection rows, project defaults) line up with their own inputs.
- Builds no longer reach out to Google Fonts: Onest and Lora ship in the repo (OFL-1.1), so an air-gapped or slow-egress build box works unchanged.
- Upgraded to Next.js 16.3, which evicts Turbopack's in-memory cache during long `next dev` sessions instead of growing without bound.

### Fixed

- A reply the model cut short at its own output-length limit is now reported as cut off instead of being presented as a finished answer. The partial text is kept and the notice offers Continue; admins see the provider's `length` finish reason and the `max_tokens` lever behind it.
- Deep conversations on providers other than Anthropic (OpenAI, Google, local models) no longer replay the full bodies of old tool results on every turn. The clearing policy that Anthropic applies server-side now also runs when building the context for providers that lack one — same threshold (50% of the window), same keep count (3), and once it engages it stays on until the next compaction checkpoint.
- Long tool-calling turns on Anthropic no longer re-pay for the tool results accumulated during the turn: the cache breakpoint now follows the step tail instead of staying pinned to the last user message.
- Prompt-cache WRITE tokens are now billed instead of priced at zero, which under-reported the cost of every turn on a provider with Anthropic-style explicit caching. The exact rate syncs from the price books into `cache_write_price`; until the next catalog sync those writes are charged at the model's base input rate.
- Approving a tool call (or answering an `ask`) now records the decision and queues its continuation in one transaction, so neither a follow-up already queued in that chat nor a failure between the two steps can leave a decided call that never resumes. A refusal worth retrying keeps the card and its Telegram buttons live; one that isn't (already decided, expired) retires them.
- A worker whose lease already expired can no longer renew it, and now stops at the next step instead of streaming on beside the turn that replaced it in the same project workspace.
- A background job (`execute_bash` with `background: true`) no longer dies when the chat sits idle: the sandbox is leased while the job runs, and each `check_job` renews it. Tune with `SANDBOX_BUSY_LEASE_MS` (default 1h) and `SANDBOX_BUSY_MAX_MS` (default 6h ceiling per job).
- A session running a background job is now evicted last when a user hits `MAX_SESSIONS_PER_USER`, instead of by plain idle order.
- `.env.example` now states the sandbox defaults the code actually uses — `SANDBOX_MEMORY_MB` 512 (was documented as 1024), `MAX_SESSIONS_PER_USER` 5 (was 2), `GC_GRACE_MS` 1 hour (was 7 days) — and documents `SANDBOX_CPUS`, which was missing. Re-check host capacity planning done against the old figures.
- The automation editor's schedule row no longer puts the "Time" label beside its picker with the fields on mismatched baselines.

### Security

- The sandbox's `/opt/mcp` tmpfs (the MCP connectors' `HOME`) is mounted `0700` owned by `SANDBOX_MCP_UID` instead of world-writable, so agent code can no longer plant a shell profile there that the next connector start would source with that connector's secrets in its environment.
- Sandbox containers now carry a `capka.spec` label with their security posture, and the controller recreates any running container whose posture differs from the current build on start — without it a hardening fix like the one above would never reach sandboxes that were already up. On the first start after upgrading, every existing sandbox is torn down (files are kept; a background job running in one is lost).
- Dependency refresh closes three advisories reachable through transitive packages: `ip-address` (SSRF via octal/decimal octet confusion, via `@modelcontextprotocol/sdk`), `brace-expansion` (DoS), and `fast-uri` (host confusion).

## [0.25.0] - 2026-08-15

### Added

- The person card shows 30 days of spend as a sparkline and how many chats and projects the account has (counted, never named — chat titles stay private to their owner), plus a link through to that person's filtered usage: `/settings/usage?userId=<id>`.
- Charts in Settings answer to hover with a styled readout showing cost, calls and the date, replacing the browser's native `<title>` tooltip on the daily spend chart.
- Automations can be created from Settings → Automations (`POST /api/automations`), through the same limits the chat-driven path enforces — the platform switch, the minimum interval and the per-user cap.
- Automations can be edited in the UI — name, instruction and schedule (daily/weekly/monthly/once), via `PATCH /api/automations/<id>`. Schedules created in chat that the simple picker can't represent are shown as-is and left untouched until replaced.
- "Run now" on an automation runs it once off-schedule and opens the resulting chat: `POST /api/automations/<id>/run`. Works on paused automations, refuses (409) while a previous run is still live, and leaves `next_run_at` alone.
- Auto-paused automations now say why and what to do about it, instead of showing a grey badge over a dead switch.
- Settings → Usage → People: each member row carries a link to that person's card in Settings → People (admins only). `/settings/users?user=<id>` opens a card directly.

### Changed

- Pressing a row in a grouped list (recent chats, starter actions, projects, a project's chats) now darkens it instead of shrinking it, so the row no longer pulls clear of its frame and looks cropped.
- The new-chat screen drops the repeated chat glyph and the halo behind the logo, and dates recent chats as "today"/"yesterday" instead of four identical dates.
- Long member lists in Settings → People and Settings → Usage now render 25 at a time with a "Show more" step, and their search fields appear from the sixth member.
- Settings → Integrations is gone as a nav entry; the Telegram bot token moved to Settings → Agent and the old path redirects there.
- The person card's tier picker names the tier the instance default currently points at, so "Instance default" and a tier named "Default" stop reading as the same option.
- Person, capability and automation details open as a centred dialog instead of a right-hand panel. The person card is two columns, folds joined/last-seen/Telegram into one line under the name, collapses sessions and history, and pins Suspend/Remove to a footer.
- Settings → Skills → Permissions leads with the capabilities that carry a rule or an exception; everything on the default moves into a collapsed, searchable, paged list grouped into skills and connectors. Default rows drop the green "Allow" badge, and skills show their description beside the slug.

### Fixed

- Picking a starter action on the new-chat screen now moves the caret into the composer, instead of leaving keyboard focus nowhere when the starters collapse.
- The person card's spend trend and top models count shared-key spend only, matching the window totals beside them instead of exceeding them by the user's own-key usage.
- A chart's hover readout no longer widens the page near the right edge, which had been putting a horizontal scrollbar on the whole window.

## [0.24.0] - 2026-08-15

### Changed

- A message sent while a reply is still running now appears in the chat right away, translucent and where it will land, instead of as a one-line strip above the composer. Each can be edited or cancelled before it goes, and "Send now" stops the running reply and sends the queue immediately.
- Editing a message now edits its attachments too — remove one, add another, paste a file — in the composer, in a sent message and in one still queued, from the same editor.

### Fixed

- A file detached while it was still uploading no longer stays in the workspace, where the file browser and the model both still saw it.
- A message editor no longer clips its own last line when the width changes without typing (rotating a phone, opening the sidebar), and a long paste no longer grows the box past the screen with its buttons below the fold.
- A failed turn is no longer re-streamed three times because its payload happened to contain a number between 500 and 529 — retry now reads the response status, and falls back to the message text only when the provider sends none. Rate limits (429) are still retried.
- A tool call whose arguments arrive as several JSON objects run together is salvaged instead of failing the step; one the provider mangled beyond repair now fails immediately rather than retrying the whole prompt three times.
- `manage skill add {repo}` no longer publishes a catalog to the whole organization: the marketplace row it creates as plumbing is marked `synthetic` and left out of Browse. Adds `plugin_marketplaces.synthetic` (migration applies itself at boot).
- A marketplace apply now reports a genuine write failure as a failure instead of as a stale review, and a stale one carries the full review it was measured against.
- `skill add {repo}` survives a restart or a second replica between the review card and the apply — the reviewed commit is durable, not held in process memory.

### Security

- A hostname resolving into the second standard NAT64 prefix (`64:ff9b:1::/48`, RFC 8215) no longer bypasses the SSRF guard — an AAAA record in that range reached the cloud metadata service. Public IPv4 behind NAT64 still resolves.

## [0.23.0] - 2026-08-14

### Changed

- The model's thinking now renders as Markdown instead of raw text — `**bold**` pseudo-headings, lists and fenced code inside a thought are typeset, at the thinking row's own size.
- The update review dialog leads with what the update will be able to do; the author's file changes moved below it into an expander that now lists the actual filenames.
- A skills repo added as a marketplace no longer advertises a skill count in its description — the count omitted `commands/*.md` and read lower than what an install brings.

### Fixed

- The chat navigator down the right edge now marks the newest turn once the end of the transcript is on screen; at the bottom of a chat it highlighted an older turn, and the last mark could not be reached by scrolling at all.
- The Plugins tab showed `settings.skills.installed.state.on` instead of On / Off / Partly on.
- A connector or skill left behind by a removed plugin now says so, explains that nothing can use it, and offers only Delete. Such a skill was previously hidden from the Library, from every run, and from the Plugins tab at once — reachable from no screen.
- `npm test` no longer needs a local PostgreSQL: the plugin-permission suite's teardown ran outside its `RUN_INTEGRATION` gate and failed the whole file where no database was listening.

## [0.22.0] - 2026-08-14

> **⚠ Breaking — the plugin install/upgrade API moved.** `POST /api/extensions/install`, `POST /api/admin/marketplaces/install` and `POST /api/extensions` (upgrade) now return 410. Installs and upgrades go through `GET /api/extensions/review` followed by `POST` of the `reviewHash` it returns. Any script or integration calling the old endpoints must be updated.

### Security

- A member could delete an org-wide or project permission rule by installing a personal plugin whose resource name matched it — and a missing rule means allow, so this granted what an admin had forbidden. Deleting a rule now requires being an admin (or owning that rule), and only ever a rule that will apply to nothing; each deletion is recorded as `policy.clear`.
- The install review is now the only way to install or upgrade a plugin. Three older endpoints wrote skills, connectors and executable plugin files with no review at all, and the UI silently fell back to one of them whenever the review had not loaded.
- Installing and upgrading now require a writer role again, honour the "members can install plugins" switch, and are rate-limited on both the review and the apply. The new endpoint had briefly admitted viewers and ignored the switch.
- A plugin's bundled files and a skill's support files are no longer writable by an update that lost its lease — previously an interrupted update could overwrite the executable bytes of a completed one, leaving the recorded version and the running code disagreeing.
- A plugin changing an access token, a query value or URL credentials — without changing any header name — now requires consent; it previously showed as no change at all. Connectors that ask for an access key you fill in yourself no longer report a credential change on every update.
- A skill edited directly in the database is now reported as locally modified before an update overwrites it.
- An `https` redirect to `http` is refused instead of forwarding the Authorization header, secret headers, method and body in cleartext.
- A cross-origin redirect from a custom provider base URL no longer forwards the provider API key. Only `accept`, `accept-encoding`, `accept-language`, `content-type` and `user-agent` survive the hop; a redirected `POST` also becomes a `GET` without the body, except on 307/308.
- Host folder mounts now refuse a directory that *contains* a blocked system path, not just one inside it — mounting `/var` previously handed the sandbox `/var/run/docker.sock`. `/lib64`, `/lib32` and `/libx32` are blocked alongside `/lib`. Unrelated subtrees such as `/var/www` stay mountable.
- A suspended or not-yet-approved account kept read access to chats, chat history, workspace files and downloads, projects and the MCP OAuth flows: those endpoints checked for a session but never for account status. `requireSession` now refuses any non-active account, so suspending someone takes effect everywhere rather than only on writes.
- A redirect chain that leaves the original host no longer regains the API key by bouncing back to it, and a cross-origin `307`/`308` carrying a request body is refused outright — the body of an OAuth token request is itself a credential. A provider base URL that answers with a cross-origin `307` instead of proxying will now fail.
- `CAPKA_MASTER_KEY` is validated as 32 bytes of hex at startup; a malformed key previously failed deep inside encryption, or silently weakened the HMACs.
- IPv6 addresses in a connector URL are now evaluated against the network policy instead of being reported as unresolvable.
- An IPv4 address written inside an IPv6 one (`::ffff:a9fe:a9fe`, `::7f00:1`, the NAT64 prefix) is now blocked like the IPv4 address it is; previously only the dotted `::ffff:1.2.3.4` form was recognized, so a hostname resolving to the hex form reached cloud metadata and loopback. An address that parses as neither family is refused rather than allowed.
- Installing skills from a GitHub repo no longer also installs connectors and executable plugin files the approval card never mentioned; a repo declaring them installs its skills and says in the install notes that the connectors were skipped.
- `manage skill add {repo}` now goes through the same install review as every other install: its approval card lists the skills that will actually land (it previously listed only `skills/*/SKILL.md` and silently also installed `commands/*.md`), warns when hand-made edits would be overwritten, names permission rules left applying to nothing, and refuses if the card was not shown. The review is also recorded in the activity list.
- A legacy upgrade path that could erase a running update's claim is removed, and the remaining install path writes a plugin's pin, inventory and bundled files as one fenced unit. An install that fails part-way no longer leaves an empty plugin behind.
- The review no longer offers to delete a permission rule that another source's identically named connector or skill still answers to, and no longer offers a rule the person asking is not allowed to delete (which previously failed inside the apply and left the plugin needing attention).

### Added

- Updating a plugin now shows what it will reach — which addresses its connectors talk to, which program runs in the sandbox, which access details it asks for — with the exact detail behind an expander, and refuses to apply if any of it changed while you were reading. Permission rules left pointing at a removed resource are surfaced with a choice to keep or delete them.
- Plugin apply outcomes appear in the activity list as their own entries (`plugin.apply_accepted` / `_succeeded` / `_stale` / `_blocked` / `_failed`), so an install that did not finish is visible without expanding a row.

### Fixed

- Installing skills straight from a GitHub repo (a repo with no `marketplace.json`) now actually routes them; it previously reported success and installed nothing.
- Browse → Install works again for both admins and members: it now opens the same review screen an update does. It had been left calling the endpoints that moved behind the review, so every first install returned an error.
- A plugin update whose lease expires now records how it ended in the activity list instead of stopping at `plugin.apply_accepted`, and one operation can no longer produce two conflicting outcomes there.
- A connector or skill left behind by a plugin whose install record is gone is no longer offered to the agent, and now shows up under Connectors so it can be deleted — it was previously live, reachable, and invisible on every screen.

- A single dropped realtime event no longer freezes a reply on screen for the rest of the turn: the client holds what it cannot apply yet and replays it once the reply's snapshot catches up, instead of discarding it and waiting for the turn to end. Previously any interruption of the event stream — an SSE reconnect, a Postgres `LISTEN` blip, a payload over the `NOTIFY` size limit — left the user watching a stalled answer while the agent kept working.
- A turn that stalls *after* producing work now says the reply was cut off part-way and offers "Continue", instead of advising a retry — regenerating re-runs every tool and rewrites what the turn already wrote. Telegram gets the same wording, without the button.
- A stalled provider no longer looks like a frozen chat: the "model is not responding — retrying" row now shows even after part of the reply has streamed, where it was previously suppressed (which is every turn on a reasoning model).
- A retry after a stall now waits twice as long as the first attempt before giving up, so a model that is alive but thinking longer than `STREAM_IDLE_SECONDS` (default 60s) is no longer failed four times in a row. Raise `STREAM_IDLE_SECONDS` to scale both windows.
- A Telegram reply is no longer re-sent as plain text when the rich send's outcome is unknown (lost response, 5xx), which could deliver one turn twice; the fallback now runs only when Telegram itself refused the message.
- A worker that lost its lease no longer overwrites the outcome the zombie reconciler recorded: the task status, the assistant message, the realtime event and the Telegram push all hang off one compare-and-set, so a turn already shown as interrupted can no longer flip to an answer.
- The connector health and connect-error caches no longer keep an entry per connector revision for the life of the process; both now hold only what is still within their TTL.
- Upgrading or uninstalling a plugin now releases its connectors' cached tool schemas instead of leaving an entry behind per removed connector, on every upgrade.
- A turn resumed from an approval card now reports the whole turn's tokens, cost and time in its message details, not just the half after the click (the `usage` ledger and budgets were already correct).
- Turns on OpenAI-compatible connections (LiteLLM, vLLM, DeepSeek, Mistral, xAI, Groq, Z.ai) now record real token counts instead of zero — usage is requested per stream, so those turns reach `/settings/usage`, cost analytics and traces as actual spend. A gateway that rejects the request is detected, retried without it, and remembered; `CAPKA_STREAM_USAGE=false` stops asking entirely.
- `OTEL_RESOURCE_ATTRIBUTES` now applies (e.g. `deployment.environment=prod`) — it was read by nobody, because `defaultResource()` does not run the env detector.
- Failed spans carry `error.type` (the exception class, never its message), so an error in the tracing backend says what kind it was instead of arriving red and blank.
- `OTEL_RESOURCE_ATTRIBUTES`, the `OTEL_BSP_*` batch tuning, `OTEL_EXPORTER_OTLP_TIMEOUT` and `_COMPRESSION` are passed into the platform container; previously they were accepted and ignored.

## [0.21.1] - 2026-08-13

### Fixed

- Tracing now actually starts in a Docker/Coolify deployment: the `OTEL_*` and `CAPKA_TELEMETRY_*` variables were not passed into the platform container, so v0.21.0 exported nothing in production regardless of configuration. Redeploy to pick up the updated `docker-compose.yml`.

## [0.21.0] - 2026-08-13

### Added

- Optional agent tracing over standard OTLP: set `OTEL_EXPORTER_OTLP_ENDPOINT` to export a span tree per turn (turn → LLM calls → tool calls → sandbox/MCP work) to any OpenTelemetry backend (Langfuse, Phoenix, Tempo, Jaeger, an OTel Collector). Unset means off with zero overhead; no new services and no vendor SDK.
- Prompts, documents, tool payloads and sandbox commands stay out of exported traces unless `CAPKA_TELEMETRY_CONTENT=true`, plus `CAPKA_TELEMETRY_CONTENT_REMOTE=true` when the collector is not on this host — without the second flag content is force-disabled and the boot log says so. Cost in USD is likewise withheld by default (`CAPKA_TELEMETRY_COST=true`) so the Postgres usage ledger stays the single money truth. Tunable further with `CAPKA_TELEMETRY_SPAN_PREFIXES` and `CAPKA_TELEMETRY_EXTRA_ATTRIBUTES`.

### Changed

- A reply longer than the screen now follows its own tail: the question rises to the top as before, and once the answer fills the view the chat keeps the write head in sight instead of leaving the reader to chase it. Scrolling up stops it; returning to the bottom resumes it.
- Opening a chat lands at the end of the conversation rather than pinning its last question to the top.
- The "scroll to bottom" button appears only when the reader is actually away from the end — it used to sit on screen for most of every streaming turn. It reads as "new message" for a turn that arrived from Telegram or an automation, which no longer pulls the view away from what is being read.
- Reasoning collapses at the end of a turn without animating when it is off screen, and the copy/regenerate row appears just after the height settles instead of during it.

### Fixed

- Opening a spoiler no longer moves the chat. Whatever was driving the view — following a streamed reply, or holding a pinned question — hands over to the row you pressed for as long as its panel animates, so the panel grows out of a control that stays put.
- Thinking is not collapsed out from under you: a spoiler you have touched once is never closed by the app again, and neither is one holding the keyboard focus or a text selection.
- Following a streamed reply stops when the turn does, so a late image, a syntax-highlight pass or a diagram rendering no longer drags an idle chat to the bottom.
- Opening a chat with history stays at the end while it finishes assembling — images decoding and syntax highlighting arriving used to grow content above the landing point and leave a long chat sitting in its middle.
- The on-screen keyboard is one measurement app-wide: the transcript lifted by a different amount than the layout reserved on iOS, because a second copy of the formula omitted `visualViewport.offsetTop` and never listened for its `scroll` event.
- Nothing moves the transcript while a finger is on the screen — a resting thumb suspends following until it lifts, and touching the screen stops an eased scroll at once.
- The "scroll to bottom" pill now actually goes there, and stops showing once you arrive: an explicit jump was measured as drift and undone, so the pill could appear to do nothing.
- A keyboard appearing or dismissing mid-gesture no longer writes over an iOS touch or its momentum — the shift is held back and applied once the gesture ends.
- A reply finishing no longer announces itself as a new message: if you had scrolled up during your own turn, the jump pill flipped to "New message" (and a screen reader said so) when the stream merely ended.
- The chat navigator highlights the turn you are actually reading instead of lagging a message behind it.
- The chat exposes itself as a log region and marks a streaming turn busy, so a screen reader announces a reply once rather than a token at a time.
- Rendered pages in a tool's result reserve a fixed box, so a decoding image can neither push the transcript down nor rewrap the row it sits in.
- The chat no longer jumps when anything above the reader changes height — thinking auto-collapsing, a spoiler closing, a rendered page decoding, or syntax highlighting and diagrams arriving late and re-laying-out the whole history. Previously only Chrome and Firefox absorbed this via native scroll anchoring, which Safari does not implement, so iOS jumped where Android did not.
- Scrolling with the keyboard (PageUp/Home/arrows) releases the pinned turn like the wheel and touch already did, instead of being pulled back on the next streamed delta.
- Streaming is smoother on phones: scroll position is corrected once per height change instead of forcing a layout pass on every one, the reading-line and active-turn tracking no longer measures every message on every scroll event, and nothing writes to the scroll position mid-gesture or during iOS momentum.
- Automations fire at their scheduled time on hosts whose `TZ` isn't UTC — raw queries encoded dates in the process timezone against timezone-less columns, so a `TZ=Europe/Kyiv` box fired them three hours early.

## [0.20.1] - 2026-08-12

### Changed

- Streamed thinking text is no longer blurred at its tail: the effect made words unreadable, and it stayed frozen over finished text whenever the model paused before answering. The caret, the group's ticking duration and the step spinner remain as "still working" signals.

### Fixed

- Sending a message with attachments no longer drops the question down the page: the composer losing its preview tiles shifted the scroll position out from under the pinned turn. Most visible on mobile; plain one-line text was unaffected.
- `/projects` scrolls, so projects past the first screenful are reachable on a phone.
- Admin banners (provider health, updates, org changes) wrap their message on a narrow screen instead of squeezing it into a one-word-per-line column beside the action link.
- Overlays are sized in `dvh`: the file viewer, the settings search results, the add-provider dialog and the chat jump list no longer extend under mobile Safari's toolbar.

## [0.20.0] - 2026-08-12

### Added

- Files a turn changed but never named in its reply appear under the answer, folded behind "Also changed" — or as the main tiles when the reply named nothing at all.
- A question the agent asks with three or more fields is now paged one field at a time, with a pager showing how many are left.

### Changed

- Focus rings meet the 3:1 contrast floor (they measured 2.99:1 in the light theme) and form-field borders are stronger, so a field is findable now that it carries no inset shadow.
- Form fields are flat — tone plus a 1px border, no inset shadow — and multi-line fields now share the single-line surface instead of being transparent.
- Tool steps in the activity rail show the filename, search pattern or skill name as a code chip beside the action rather than spliced into the sentence, matching how the same token looks in an answer; Telegram step lines carry it too.
- Chats that belong to a project are grouped under a single project header in the sidebar instead of each row carrying a project badge, so chat titles are no longer truncated to make room for a repeated name.
- A project page shows its default model's readable name from the synced model catalog (`models.display_name`) instead of the raw model id. A custom model absent from every catalog still shows the id as entered.
- A project page scrolls as one page: the header and tabs used to be pinned with only the tab's content scrolling, which put a scrollbar in the middle of the page and sliced content along the pane's top edge. Every tab now shares one column width, where Overview was 896px and Settings 672px.
- A project page's tabs are a proper keyboard widget: arrow keys move between them, the strip is one stop in the tab order, and each tab points a screen reader at the panel it controls.
- Project rows in `/projects` are clickable across their full width, and the setup line under a project's name (instructions/model/internet) is plain status text rather than a hidden link to Settings.
- A project's memory box appears once the project has at least one chat, instead of asking for "what the assistant remembered" on a project that has never run.
- Deleting a project is available on its Settings tab to any owner, not just admins — it was already available to them on the `/projects` row, and `DELETE /api/projects/[id]` already allowed it.

### Fixed

- The model picker on a project's Settings tab opens fully instead of being clipped to an unusable sliver, which made picking a project's default model impossible. The same fix covers the picker in Connections, Add provider, and the setup wizard.
- Cards on a project page keep their left and right borders; the tab pane was clipping them off at both edges.
- The Files tab no longer runs past the bottom of the window when a provider-status, update, or org-change banner is on screen.
- Sandboxes with egress on can resolve DNS again on hosts whose resolver is a private address (Docker Desktop `192.168.65.x`, corporate DNS, a home router). The egress firewall was dropping the container's own resolver, which looked like "no internet, host DNS ignored". Existing deployments: rebuild the sandbox image (`npm run sandbox:build`) or pull the new one.

## [0.19.0] - 2026-08-11

### Added

- `MCP_ALWAYS_LOAD` (comma-separated connector names) keeps those connectors' tools in the prompt when progressive disclosure is deferring the rest, so a connector the team uses constantly costs no `find_tool` hop. Pinned connectors don't count toward the defer budget. Unset → nothing pinned.
- Remote MCP connectors can speak the legacy HTTP+SSE protocol, not just Streamable HTTP. The transport is inferred from the URL (`…/sse` → SSE); `POST /api/mcp` and `/api/admin/mcp` accept an explicit `transport: "http" | "sse"` for endpoints that don't follow the convention.

### Changed

- Remote (http/sse) MCP connectors no longer connect before the first token: their tools are declared from the schema cache and dialled on the first actual tool call, as stdio connectors already were. A measured handshake is ~0.9–1.7s per connector, previously paid on every turn even when no tool was called. A newly saved connector is warmed by the Connectors health probe, so its tools are available from the first message.
- MCP progressive disclosure caps the always-on connector block at `MCP_DEFER_TOKEN_MAX` tokens (default 8192) on top of `MCP_DEFER_TOKEN_PCT`, so deferral still engages on very large context windows. Set `MCP_DEFER_TOKEN_MAX=0` for the previous percentage-only behaviour.

### Fixed

- Settings → General shows the budget block to everyone the shared-key cap actually applies to. A user with a provider key of their own saw nothing, while their turns on the admin's shared models stayed capped and could still be refused.
- The budget block reports "0 exchanges" instead of rendering nothing for a user who hasn't run a turn in the last 30 days.
- A failed `/api/me/billing` request no longer hides the budget block until a full page reload.
- Editing or deleting an MCP connector now drops its cached tool schemas, instead of leaving the model with the tool list from before the change. Cached schemas are also refreshed in the background every 30 minutes for remote connectors.
- Sending the first message in a new project chat no longer fails with "Project not found".
- Workspace files named in any script (Chinese, Greek, Georgian, …) become file chips and artifact tiles, and can be included in "Download all" — the path charset was limited to Latin and Ukrainian.
- Copy buttons work on plain-HTTP deployments, where `navigator.clipboard` does not exist; they also no longer report "Copied" when the copy was refused.
- Provider content-safety refusals (DeepSeek "Content Exists Risk", Azure content-management policy, OpenAI `content_filter`, Gemini `PROHIBITED_CONTENT`) read as a calm `content_blocked` message instead of the raw provider string.
- A turn that failed because the model stopped responding is localized instead of falling back to English — `provider_unresponsive` had no translation.

## [0.18.0] - 2026-08-11

### Added

- Chats now print (and save to PDF) as a full document: the whole transcript flows instead of one screenful, the sidebar and composer are dropped, collapsed reasoning is expanded, and link targets are printed.
- Shared elevation tokens — `shadow-hairline`/`btn`/`panel`/`raised`/`overlay` and `inset-shadow-field`, plus `--field`, `--hover`, `--hover-strong` and `--border-strong` in both themes.

### Changed

- Streamed reasoning dissolves at its trailing edge while it arrives; the answer body carries a write-head caret instead. Both are static CSS, with no per-token animation.
- The running status line no longer sweeps a shimmer across its label — the spinner beside it already reports the same thing.
- A collapsed activity run reports how many actions it contains, not just how long it took.
- Reasoning text is no longer italic (Onest has no true italic, so Cyrillic was mechanically slanted).
- Text selection uses the palette's accent instead of the browser's default blue.
- The sidebar chat list fades at its bottom edge while more remains scrollable; it previously cut off mid-row with its scrollbar hidden.
- Buttons, menus, popovers, cards and inputs draw their edge from the elevation tokens rather than hand-rolled `ring`/`shadow` pairs, and share one 140ms micro-interaction curve.
- A question the agent is blocked on now sits on a raised panel headed "Waiting on your decision" until it's answered, then collapses to the previous quiet inline form. Its choices are solid when selected, are 40px tall on touch, and Enter submits from a text field.
- "Send" on a blocked question explains why it's unavailable instead of sitting dead.
- The right-edge turn minimap appears from five turns instead of two, and its inactive marks sit just above the 3:1 contrast floor for non-text UI — legible without reading as nine near-black dashes in an empty margin.
- Neutral hover and selected states across the app collapse onto `--hover` and `--hover-strong`, replacing eleven ad-hoc `bg-accent`/`bg-muted` alphas over ~60 call sites; four dilutions of `--border` collapse onto the token itself.
- Dialogs, sheets, menus, the model picker and the floating chat controls take their edge from the elevation tokens instead of a `border` plus a generic Tailwind shadow.
- The workspace panel reads as an overlay on phones and keeps a `--border-strong` seam when docked on desktop, where it previously drew no shadow or emphasis at all.
- `--field` is alpha-based in dark mode, so a sunken input is recessed against every surface — including the sidebar, where the old fixed value came out slightly raised.
- Loading placeholders in settings, the model picker, the sidebar, project hub and automations use the shared `Skeleton` instead of hand-rolled `animate-pulse` divs, which had opted back into Tailwind's slower default cadence.
- Success and warning states use `--success` and `--warning-surface`/`-border`/`-text` instead of raw `emerald`/`amber` palette values with hand-written dark-mode variants. Remaining palette colours are categorical (file type, price tier, audit groups), not states.
- A governance decision (allow / ask / deny) looks the same on every admin screen; in a person's drawer `allow` had been rendering as the least emphasized of the three.
- Expandable sections — activity runs, tool output, technical details, connection and skill rows — grow open and fold shut instead of snapping, in 200ms.
- Segmented controls (settings tabs, the plugins hub, agent mode, connector kind and auth method) are one component drawn as a sunken track with a raised knob. Four of the five were hand-rolled copies with no accessible role, so a screen reader met a row of unrelated buttons.
- Settings and project cards take their edge from `shadow-panel` like every other panel, instead of a hand-drawn border.
- A failed turn reads as a calm panel carrying one red mark, in chat and in settings alike, rather than a red-bordered tinted slab.

### Fixed

- "Reasoned for …" reports the turn's real duration. It was timed from the browser's first paint, so reopening a tab mid-turn restarted the count from zero and froze that wrong number into the transcript for good; the server's own measurement now wins as soon as the turn ends, and a live turn ticks from its true start.
- A turn that calls a tool after it starts answering no longer prints the same duration on every one of its runs — only the first run owns a measured span.
- A turn that failed or was still waiting on you records how long it thought, so its header shows a duration instead of a bare "Reasoning".
- Every expand/collapse chevron in the app turns again. The selector matched Radix's `data-state=open`, which Base UI (in use since the UI rebuild) never sets — it uses `data-panel-open`.
- The chat header fits a phone. Model and thinking depth are one control there — a compact trigger whose overlay carries the model list and the depth slider together — so the row no longer overruns the viewport and pushes the files button off the edge. Desktop keeps both labelled pills side by side.
- A connector's name is no longer said twice in the step rail: MCP servers commonly prefix every tool with their own name, which the branded prefix then repeated ("Silpo · Silpo get my shopping cart").
- Menus, dialogs and sheets read as floating again. The `overlay` rung had one wide soft shadow and no near "contact" layer, so over a busy surface it looked like a smudge instead of a lifted panel.
- Sidebar `outline` menu buttons draw their border again: the previous `hsl(var(--sidebar-border))` shadow was invalid CSS (the variable holds `oklch(...)`) and browsers dropped the whole declaration.
- Right-clicking your own chat message opens the browser's context menu again — the touch long-press handler was suppressing it for mouse input too.
- The context-window ring is legible again: it drew at half-strength `--primary`, under the 3:1 contrast floor for non-text UI.
- `automations-collection` tests no longer fail once the clock passes a hardcoded date; the one-off trigger case now derives its `once_at` from the current time.
- Recent-chat rows no longer paint a hover shadow that their `overflow-hidden` container clipped into a dark smear along one edge.
- The workspace panel's upload control is reachable by keyboard. It was a `<label>` wrapping a `<div>`, with the file input `hidden`, so nothing in it could take focus — the only way to add a file to a workspace was the mouse. It also shows a spinner while uploading instead of a pulsing icon.
- `manage` impact warnings for agent autonomy, sandbox network and private-provider-URL blocking are localized. The translations already existed and nothing read them, so a non-English admin was asked to confirm a security warning written in English.

### Removed

- 31 message keys nothing referenced, a dead `resolveUserModel` wrapper, a `.scrollbar-none` duplicate (shadcn's `no-scrollbar` already provides it), an `animate-step-badge-in` alias identical to `animate-step-in`, and a second byte-for-byte copy of the SSRF-guarded GitHub fetch.

## [0.17.0] - 2026-07-31

### Added

- Thinking depth is now a per-chat control next to the model picker (off / brief / balanced / deep), stored on the chat. It only appears for models that reason, and only offers the levels the chosen model actually accepts.

### Fixed

- A model that accepts only some `reasoning_effort` values (Kimi K3: `low|high|max`, Groq's Qwen: `none|default`) no longer fails the whole turn with "an error occurred". The rejected level is re-mapped onto the enum the provider names in its own error, the turn is retried once, and the enum is remembered on the model so later turns send a valid value first time.
- `reasoning_effort` is no longer hardcoded to `medium` — no such value is portable across providers, and it 400s on several current models.

## [0.16.0] - 2026-07-28

### Added

- Images in the file viewer zoom and pan (wheel, double-click, +/-/0, on-screen controls).
- Files with no in-app viewer (docx, xlsx, zip, media) now open a pane naming the type and size, offering download or asking the assistant to convert the file into something previewable — clicking them no longer starts an unannounced download.
- The file browser accepts dragged-and-dropped files, shows each file's modification date, and can delete a file (behind a confirmation).
- "Copy" in the file viewer's code pane, which previously only existed for code blocks inside a rendered document.

### Changed

- Every "nothing here yet" and "this didn't load" screen now uses one shape (icon, title, one sentence, a way forward), replacing six different geometries across settings, projects, the archive and the workspace panel.
- Settings pages share one layout again: sections, cards, skeletons and inline load errors come from the shared shell on every page, and the stray `Separator` rules and rogue heading sizes are gone.
- Empty settings lists carry an icon and a hint saying what would fill them; six of them were a bare grey sentence in a dashed box.
- Settings pages that load a list show skeleton rows instead of a centred spinner, so the content no longer lands at a different height.
- The non-admin notice on admin-only settings pages keeps the page title and width instead of one grey line in the corner.
- Sign-in and sign-up report a rejected attempt inline next to the fields (wired with `aria-describedby`) instead of only in a toast that fades.
- The context ring in the composer says how full the conversation is and what happens next; the exact token counts are now admin-only, matching the (i) popover.
- Keyboard shortcuts in the command palette and account menu render as `Ctrl+…` off Apple hardware; they were hardcoded Mac glyphs.
- Sign-in switches under Settings → Users save on toggle, like the ones on Security and Agent. Credential fields stay a deferred form with a Save that appears when dirty.
- The archived-chats list uses the same grouped card as the projects list, and both format dates through the active locale.
- The file browser shows a breadcrumb trail instead of a lone Back link, skeleton rows instead of a spinner, and a real empty state; its grid lines tiles up evenly at both panel and full width.
- File type names in the viewer are localized; they were always English.
- The people and permissions drawers keep their title and close button in place while the body scrolls, and the role/tier selects no longer clip their own value.

### Fixed

- Rejecting a pending person under Settings → Users asked for no confirmation and deleted the account on one click; removing a permission exception was likewise unconfirmed.
- A failed `/api/projects` or archived-chats request rendered as "you have no projects" / "the archive is empty"; both now say the load failed and offer a retry.
- The projects list no longer flashes its empty state before the first response arrives.
- Restore, delete, rename, pin and archive report failures instead of silently doing nothing.
- Keyboard users can reach the restore and delete buttons in the archived list; they were invisible until hover, with no `focus-within` escape.
- `⌘⇧F` / `Ctrl+Shift+F` focuses chat search, and expands a collapsed sidebar first. The handler compared against a lowercase `"f"`, which Shift never produces.
- The conversation minimap: opening it with the keyboard moves focus into the list, arrow keys walk it, and its position pills meet the 3:1 contrast minimum.
- The first-run wizard submits on Enter, marks its fields for password managers, names the provider select, and announces "Step 1 of 2".
- Provider and setup failures no longer surface raw English server text or an HTTP status code to a localized UI; the connection test keeps its provider detail as a secondary line.
- The sidebar toggle announced "Toggle Sidebar" in English in every locale.
- The sign-up link disappeared for good on `/login` if the registration-status request failed, and the Telegram button shifted the email field down after mount.
- The "check again" button on the pending and suspended screens gave no sign it had run.
- Sharing a chat is announced as a radio group, the inline rename and share-URL fields have names, and a denied clipboard permission no longer reports a successful copy.
- The open-source link on sign-in and a project's "last chat" line met neither the contrast minimum nor plain-language rule (`—` for "no chats yet").
- File type icons and extension badges are legible in the light theme; every accent was a single dark-theme palette step, leaving white-on-colour badges at ~1.6:1.
- File tiles report their filename to screen readers. They previously announced as unlabelled buttons, or read out the first 600 characters of a text file.
- A file with no viewer behaves the same in list and grid view; the list did nothing at all when clicked.
- Alert dialogs, menus, selects, popovers and tooltips no longer flash back to full opacity for a frame while closing.
- `src/components/chat/file-preview.tsx` is text to git again — a literal NUL byte in a template string had it classified as binary, suppressing its diffs.

## [0.15.0] - 2026-07-28

### Added

- New Settings → Agent page holds everything about what the assistant is: instance-wide instructions, the capability ceiling, autonomy, and the sandbox switch. Exposed to chat as `org.agent_instructions`.
- Instance-wide agent instructions (`agent_instructions`) are prepended to every chat's system prompt, above any project's own instructions. Empty by default, leaving the prompt byte-identical.
- Any user can turn their own long-term memory off on Settings → Memory without an admin. Stored in `user.agent_profile` and folded under the org ceiling, so it can only restrict; exposed to chat as `user.memory`.
- Search over every setting in the settings sidebar, linking straight to the individual row.

### Changed

- Settings → Security now covers the perimeter only: encryption key, network, folders. Agent capabilities, autonomy, and the sandbox switch moved to Settings → Agent.
- Settings → Authentication is now the Sign-in tab of Settings → People, and Settings → Permissions is now a tab of Settings → Extensions. Both old paths redirect.
- The global command palette (⌘K) lists every individual setting, replacing its three hardcoded links to settings pages.
- Turning an agent capability off instance-wide now asks for confirmation, matching the confirm the same change already required from chat.
- Settings pages show skeleton rows while loading instead of a centred spinner, and switch rows toggle from their label.
- Sidebar: projects have a ⋮ menu (new chat in the project, its settings), chat search moved above the projects list, and the duplicate Projects link left the account menu.
- Creating a project now asks for its instructions too, and opens on its Settings tab.
- Sandbox-only controls (code egress, attachable folders) are hidden rather than disabled when the sandbox capability is off, with a line pointing at Settings → Agent to turn it back on.
- Settings pages share one content width and one row layout; nav labels now match page titles ("Providers", "Keys and limits", "Sign-in").
- The project page uses the same sections and rows as Settings, keeps its open tab in the URL, and the project list is a list instead of a card grid.
- `agent_instructions` rejects a non-string value or anything over 20000 characters.

### Fixed

- Members on the shared key with no spend limit now see their own recent usage on Settings → General.
- The project list is reachable from inside a project and from the sidebar heading; instances with five or fewer projects had no link to it at all.
- Creating a project no longer creates two when Enter is held, and an over-long name or instructions no longer surfaces a raw English validation error.
- Hand-drawn radio and segmented controls on Settings → Security and Sign-in now report the selected option to a screen reader.

## [0.14.0] - 2026-07-24

> **⚠ Breaking — `sandbox_enabled` is now enforced.** It previously saved but did nothing (no code read it). If you ever turned "Sandbox execution" off on Settings → Security, the agent will now really lose file and code access: turn it back on there.

### Added

- Agent mode is now also an instance-wide ceiling on Settings → Security — the same preset + capability switches a project has, one level up. It only ever restricts: a project asking for more is clamped, and it is the only way to change agent behaviour for chats that belong to no project. Exposed to chat as `org.agent_*` controls.

### Fixed

- The `memory_enabled` toggle added in 0.13.1 never worked: the key was missing from the settings API allow-list, so it read as 403 and every save failed. It is now part of the agent ceiling, and a test asserts every key a settings page reads is allow-listed.

### Changed

- The org agent ceiling is stored as one validated `agent_profile` setting. The former `sandbox_enabled` and `memory_enabled` keys are read once to seed it, then ignored, so the same fact is no longer stored in two places.

## [0.13.1] - 2026-07-24

### Fixed

- The `memory_enabled` kill switch now has a toggle on Settings → Security, next to agent autonomy. It shipped in 0.13.0 reachable only from chat via `manage`, unlike every other org setting.

## [0.13.0] - 2026-07-24

### Added

- Projects now have an **Agent mode**: a preset ("Assistant" or "Raw prompt") anyone can pick, plus an admin-only allow-list of capability groups (files and code, connectors, skills, managing settings from chat, long-term memory) and two prompt switches (project instructions replace the built-in persona; pass name/date/language). Turning a group off removes its tools *and* the prompt text describing them, so the model is never told about a tool it doesn't have. A tool-less project never starts a sandbox container or a connector process.
- New org setting `memory_enabled` (default on) — an instance-wide kill switch for long-term memory, settable from chat via `manage`. Off stops all memory reading and writing regardless of a project's own setting; saved memories are kept and become usable again when it's turned back on.

## [0.12.1] - 2026-07-24

### Fixed

- Telegram `/model` now lists models from the admin's shared connections, not only the user's own — on a shared-key instance every non-admin got "No models available yet" while the web picker worked. Models from deactivated connections are no longer offered.
- The library's "Browse marketplace" button now opens the Browse view instead of only adding `?tab=marketplace` to the URL.

## [0.12.0] - 2026-07-24

### Added

- Agent run limits are now operator-tunable: `TASK_TIMEOUT_MINUTES` (default 10), `MAX_AGENT_STEPS` (25), `STREAM_IDLE_SECONDS` (60), and `MAX_STREAM_RECOVERIES` (3). Raise `TASK_TIMEOUT_MINUTES` for turns doing heavy sandbox work — the ceiling covers the whole turn, tool calls included. A non-positive or non-numeric value warns at boot and falls back to the default.

### Changed

- `adm-zip` upgraded to 0.6.0, closing a crafted-ZIP memory-exhaustion advisory (GHSA-xcpc-8h2w-3j85). Skill-zip uploads were already guarded by the app's own size/entry/inflate caps.
- Dependencies refreshed to their current patch/minor releases (`next` 16.2.11, `ai` 6.0.235, `better-auth`, `pg`, `zod`, `drizzle-orm`, `vitest`).
- `shiki`, `katex`, `unist-util-visit`, and `@types/mdast` are now declared dependencies. They were imported but resolved only as transitive dependencies of `streamdown`/`ai`, so an unrelated upstream bump could break the build.

### Fixed

- Admin-only UI no longer flashes in after page load: the role now comes from the session rendered server-side instead of being probed over HTTP, which also drops a full user-listing query on first mount and fixes admin controls disappearing when that probe hit a transient 5xx. A role change now takes effect on next navigation rather than persisting stale for the tab's lifetime.

### Removed

- Unused `@ai-sdk/react` dependency and the unreferenced `scripts/seed-skills.mts` skill-seeding script.

## [0.11.0] - 2026-07-19

### Added

- Usage page is now Analytics: completed-turn / active-member / cost-per-completed-turn KPIs, project and channel breakdowns, member/model/project/channel filters, and a "Needs attention" block (projected budget overrun, members near their tier cap, failure spikes, idle seats).
- Optional instance monthly budget on the billing page (setting `usage_monthly_budget_usd`) — drives the budget share on the Spend KPI and the overrun alert.
- Users page: budget bars against tier caps, last session activity, and a per-member drawer (permission exceptions, personal tier assignment, active sessions with revoke, audit history).
- Account suspension: setting a member to "suspended" revokes their sessions in the same transaction and parks them on a dedicated screen until reactivated.
- Permissions: per-user and per-project exceptions (exception-first list, no matrix), an access checker that explains which policy wins, and per-capability change history.

### Changed

- The "Ask" policy effect is labeled "Block until approved" — it has always blocked; the label now says so until a real approval flow ships.
- Admin audit records dedicated `user.suspend`, `user.reactivate`, `user.sessions_revoke`, and `user.tier_change` actions (previously folded into generic status/billing entries).
- Duplicate capability-policy rows are cleaned up and prevented by new DB constraints (migration applies automatically at boot).

### Fixed

- Azure OpenAI model listing now shows the resource's actual deployments (the only runnable model ids) instead of the base-model catalog, whose version-suffixed ids always failed with HTTP 404 (`DeploymentNotFound`). If deployments can't be listed, the catalog is reduced to plausible deployment names, and a deployment name can always be typed into the picker — even when the list is empty.

## [0.10.11] - 2026-07-19

### Fixed

- Azure OpenAI: the model picker now accepts a typed deployment name. Azure's data plane offers no way to list deployments, and the `/openai/v1/models` suggestions are base models — if your deployment is named differently, type its exact name and pick it.

## [0.10.10] - 2026-07-19

### Fixed

- Azure OpenAI connections now accept the portal's full "Target URI" (e.g. `…/openai/v1/responses?api-version=…`) in the Base URL field — the operation path and query are stripped automatically; previously model listing failed on Foundry (`*.services.ai.azure.com`) endpoints pasted this way.
- The model picker's "could not load models" error is now localized instead of always showing in English.

## [0.10.9] - 2026-07-19

### Added

- Azure OpenAI as a first-class provider (modern v1 API): connect the resource endpoint + API key in Settings → Connections; deployments list into the model picker; Responses API by default with a Chat Completions toggle.
- Google Vertex AI as a provider via express-mode API keys (no service-account JSON); Gemini's full multimodal input and Google Search grounding work as with the direct Gemini provider.
- Amazon Bedrock as a provider via long-term Bedrock API keys; the endpoint field takes an AWS Region or a full runtime URL, and the model list resolves inference-profile ids (`eu.anthropic…`) automatically.
- Groq as a first-party connection preset (previously reachable only as a custom OpenAI-compatible endpoint).

## [0.10.8] - 2026-07-16

### Fixed

- The sandbox controller now drains HTTP traffic on `SIGTERM`/`SIGINT`, flushes pending session activity before closing Postgres, and safely retries activity writes after transient database failures instead of silently dropping them; Compose gives this drain an explicit 15-second stop window.

## [0.10.7] - 2026-07-16

### Security

- Resource-intensive workspace archives, paid ask resumes, extension installs/upgrades, and chat clone/fork operations now have per-user token-bucket limits with shared budgets across equivalent endpoints; full workspace archives also require an active account.

## [0.10.6] - 2026-07-16

### Changed

- CI now runs the database-backed runner, durable queue, realtime, billing, Telegram provisioning, automation, and folder-lease integration suites against PostgreSQL 17 instead of silently skipping the product's core persistence paths.

## [0.10.5] - 2026-07-16

### Fixed

- Terminal task payloads, finalized usage records, and governance audit entries now have configurable, replica-safe database retention with conservative per-table defaults and bounded daily cleanup batches.

## [0.10.4] - 2026-07-16

### Fixed

- Deactivating an account now revokes its existing sessions atomically, and sensitive exports, workspace downloads, memory documents, and live event streams require an active account.

## [0.10.3] - 2026-07-16

### Fixed

- File uploads up to the platform's existing 100 MB limit now pass through the Next.js proxy intact instead of being truncated at its 10 MB default.

## [0.10.2] - 2026-07-16

### Added
- The worker now logs a per-minute `ops` health line (heap, RSS, realtime listeners, NOTIFY queue depth, in-flight/aux tasks) so memory incidents can be diagnosed from the log trail.

### Changed
- Tasks now serialize by workspace rather than only by chat, preventing concurrent chats in the same project from racing over shared files, memory, and connectors.
- Added targeted database indexes for sidebar pagination, unread-message probes, and durable task-queue lookups.

### Fixed
- A realtime (SSE) subscription no longer leaks a dead listener when the Postgres LISTEN connection fails mid-subscribe; reconnect storms during a DB blip used to accumulate them.
- An SSE client that stopped reading (sleeping laptop, wedged proxy) is now disconnected once its event backlog passes ~1 MB instead of buffering events without bound.
- Background LLM calls (chat title, memory maintenance, compaction) now carry a 3-minute deadline, so a hung provider request can't pin the whole conversation context in memory indefinitely.
- Streaming flushes are serialized per turn, so a lagging database no longer stacks unbounded concurrent NOTIFY publishes (the source of the pg `client.query() when the client is already executing` warning).
- Guarded provider requests now retire their request-scoped Undici agents after use instead of retaining connection pools across repeated model and OAuth calls.
- Provider model-list failures no longer expose raw upstream errors that may contain credentials, signed URLs, or internal hostnames.
- Existing chats can no longer be retargeted to another project's workspace through a request-supplied project id, and sends are rejected while their project is being deleted.
- The task worker starts its polling fallback before the optional Postgres LISTEN fast path, so an initial LISTEN failure can no longer leave the process unable to claim work.
- A Telegram delivery failure no longer rewrites a successfully completed task as failed; execution state remains durable and the channel failure is logged separately.
- Workspace listings no longer inspect or hash symlink targets outside the workspace, and cached hashes now invalidate after same-size rewrites even when the old mtime is restored.

## [0.10.1] - 2026-07-13

### Fixed
- Share import no longer fails on large Grok/Claude/ChatGPT conversations whose raw payload exceeds the sandbox output ceiling (~1MB): the sandbox script now ships only the fields the importer reads and applies the import caps before emitting.
- sandbox-controller: a single Docker stream frame larger than the exec output ceiling is now dropped and flagged as truncated instead of bypassing the cap. Applies with the next controller image pull.
- The platform image now sets `NODE_OPTIONS=--max-old-space-size=3072` so the Node heap matches the default 4 GB container limit — previously the process crashed with "JavaScript heap out of memory" at Node's ~2 GB default. Override `NODE_OPTIONS` if you change `PLATFORM_MEM_LIMIT`.

## [0.10.0] - 2026-07-13

### Added
- Each project now has a hub at `/projects/[id]` (Overview, Files, Chats), reachable from a new "Projects" section in the sidebar.
- Chats can be moved between projects (or out of one) from the chat context menu.
- New endpoint `GET /api/sandbox/files/archive` streams a complete workspace archive; "download all" and the delete-project dialog use it.

### Changed
- The sidebar's project dropdown is replaced by a "Projects" section; the chat list is no longer filtered by a selected project.
- Creating a project now asks only for a name and description; instructions, model, and internet access moved to the project's Settings.
- Project settings moved out of the modal into a Settings tab on the project hub (fixes the model picker being clipped inside the dialog); deleting a project also moved there.

### Fixed
- Deleting a project now durably tears down its sandbox, workspace, and attached folders and pauses its automations; a failed teardown is retried by the worker.
- A new chat opening on an off-catalog default model (a stealth/preview id typed as a connection's default) no longer false-flags it as unavailable and blocks the composer; the model is now trusted as long as its connection still exists.
- The "model unavailable" notice no longer tells users to pick from a switcher "above" when the picker sits below it.
- The model picker in forms now opens upward when there's more room above the field, and caps its size to the nearest scroll container so it's never clipped below the fold or above a scroller's edge.

## [0.9.2] - 2026-07-13

### Fixed
- The project create/edit dialog no longer overflows the screen with a long system prompt: it caps at the viewport height and scrolls its fields, and the prompt field now grows further before scrolling internally.
- The project default-model field is now clearable back to "use the global default" (a reset control appears once a model is picked).
- Dialogs no longer flash their dimmed backdrop back on for a frame while closing.
- Project cards on the Projects page now align to equal height, and a project's default model shows its friendly name instead of the raw config-scoped id.
- The project memory picker (Settings → Memory) now shows the project name instead of its id.
- "Manage projects" is now reachable from the sidebar project selector, not only the profile menu.

## [0.9.1] - 2026-07-13

### Changed
- The model is now instructed to analyze delivered attachments from the inline content it already has, instead of re-reading or transcoding them with sandbox tools.
- Attachment delivery decisions are now logged (provider, model, and per-file MIME type) to diagnose whether a given file was sent natively.

### Fixed
- Google/Gemini attachments no longer produce oversized inline requests: audio, video, and PDF files over ~13 MiB now go to the agent's file tools instead of exceeding Gemini's 20 MB request cap.

## [0.9.0] - 2026-07-13

### Added
- Share-link import now also handles Gemini (`share.gemini.google` / `gemini.google.com/share`) and Grok (`grok.com/share`), alongside Claude and ChatGPT; still experimental and gated behind `CAPKA_SHARE_IMPORT`.

### Changed
- Refined English and Ukrainian interface copy for clearer terminology, more natural punctuation, and correct singular and plural forms.

### Fixed
- Attached photos are now normalized in the sandbox before the model sees them: EXIF orientation is baked into the pixels (no provider auto-rotates, so sideways phone photos were the top "the model can't read my image" cause), HEIC/HEIF/TIFF/BMP/AVIF are converted to JPEG (providers accept only JPEG/PNG/GIF/WebP — sending these raw returned a provider error), CMYK is converted to sRGB, and oversized images are downscaled by dimension rather than only by byte size. An image whose format can't be delivered (e.g. SVG) is routed to the agent's file tools instead of being wrongly reported as unreadable. The user's original file stays untouched in the workspace.
- Attached images are placed before the prompt text in the request, matching provider guidance for image understanding.
- Share-import commit is now rate-limited per user (429) and idempotent (a retried or double-clicked import reuses the created chat instead of duplicating it), and rejects oversized request bodies (413).
- Share-import parsers now whitelist message roles strictly (an unknown sender is dropped, not treated as the assistant) and guarantee the imported history starts with a user turn; ChatGPT shares without a `current_node` follow one deterministic branch instead of mixing branches.
- One-shot import sandboxes (`imp-*`) are now evicted before any chat sandbox when a user hits the live-container cap, so a preview render can't stop an active chat's workspace.

## [0.8.1] - 2026-07-13

### Fixed
- The share-import offer card now shows the Claude/ChatGPT brand mark instead of a generic icon.
- Share-link import is more robust: concurrent previews (e.g. two tabs) no longer share and wipe one sandbox session, a slow preview response can't overwrite a newer paste, and previews are rate-limited per user.
- The touch action sheet (long-press menu) now honors `prefers-reduced-motion`, shows a visible keyboard-focus state, and is chosen by pointer type rather than screen width — so a tablet gets the sheet and a narrow desktop window keeps the dropdown.

## [0.8.0] - 2026-07-11

### Added
- Import a public Claude or ChatGPT share link (**experimental**, off by default — set `CAPKA_SHARE_IMPORT=true` to enable): paste a `claude.ai/share/…` or `chatgpt.com/share/…` URL into the composer and Capka offers to import that conversation as a new chat and continue it with any configured model. The page is rendered in the sandbox (never the platform process), so it also needs sandbox egress (`SANDBOX_ALLOW_NETWORK=true`); when egress is off the attempt fails with a clear, non-blocking notice. Text/markdown only; attachments, images, and tool calls are not imported. The model is not run until the user's first reply.

### Changed
- On touch devices, long-pressing a chat row or a message now opens a full-width bottom action sheet (swipe-down / tap-outside to dismiss) instead of a cramped popover; desktop keeps the dropdown menu.

### Fixed
- The code viewer now keeps `Ctrl+A` / `Cmd+A` scoped to the open file instead of selecting text across the whole page.
- The composer no longer shows a phantom vertical scrollbar when empty or on a single line (sub-pixel rounding of the auto-grow height); it now scrolls only once the text actually exceeds the max height.

## [0.7.1] - 2026-07-11

### Changed
- Large attached images are downscaled in the sandbox (long edge 2048px) before being sent to the model, keeping them under provider per-image caps and cutting token cost; the full-resolution original stays in the workspace for `view_file` and metadata questions.

### Fixed
- The agent is no longer told it can "see" an attached photo whose bytes never reached the model (sandbox download failure, over the per-file/aggregate size cap) — it now announces only successfully delivered files as inline-readable and routes the rest to its tools, instead of answering as if it saw an image it didn't.
- Sending a message could, rarely, attach it to the wrong point in the conversation — appearing to edit or fork an earlier message — when a persisted send queue drained before the chat's history finished loading. Message parent linkage is now server-authoritative (anchored to the chat's active branch), and sends wait for history to load.
- A network drop mid-send (or mid-edit/regenerate) now surfaces a localized "no connection" message instead of the browser's raw `Failed to fetch`; failed edits/regenerations no longer fail silently.
- The composer no longer scrolls a long message back to the top on every keystroke, and no longer raises the on-screen keyboard when returning to the app on mobile (autofocus is desktop-only).
- Markdown tables in chat now scroll horizontally on narrow screens instead of crushing their columns to fit the message width.
- Chat list: more spacing between rows, and on touch devices the per-chat actions open via long-press (the always-visible ⋮ is hidden on touch, matching the message action menu).
- File tools (`read_file`, `list_files`, `search_files`, `str_replace`) no longer leak raw shell errors like `sed: can't read …: No such file or directory` into the chat; a missing/inaccessible path now reads as a plain "File not found: …". Actionable failures (e.g. over-quota) still pass through unchanged.
- Sandbox image rendering no longer exhausts the process budget under gVisor and fail with misleading `Cannot allocate memory` errors: the new `SANDBOX_PIDS_LIMIT` setting defaults to 256 (up from the previous fixed limit of 100), while `view_file` bounds ImageMagick's worker threads per render.

## [0.7.0] - 2026-07-10

### Changed
- The model picker no longer lays out and paints every catalog row on each keystroke: off-screen rows use `content-visibility: auto`, so filtering a large provider catalog (e.g. OpenRouter) stays smooth. Behaviour, keyboard navigation, and screen-reader access are unchanged.
- Chat messages, edits, and streaming answer blocks now settle in with a short opacity fade instead of the 500ms blur-rise, so the busiest surface reads calm and does no per-mount GPU blur work; the cinematic entrance stays on rare surfaces (onboarding, auth, empty states).
- Buttons and several chat transitions no longer animate every property (`transition-all` → explicit property lists), removing accidental layout/color animation and keeping motion on `transform`/`opacity`; the button press is a single `scale`, not scale + nudge.
- Tooltips now wait ~400ms before opening (was instant), so passing the cursor over controls no longer flashes stray tooltips; a series of tooltips still opens instantly after the first.
- `SECURITY.md` now documents that the workspace disk quota is enforced at command boundaries (a single command can transiently overshoot) and recommends a filesystem project quota / size-limited volume for multi-tenant or untrusted deployments, and clarifies the two-layer sandbox egress model (the `SANDBOX_ALLOW_NETWORK` kill-switch vs the `sandbox_network` org default).

### Fixed
- Workspace panel: the live file-listing refresh is now single-flighted and abortable, so a slow listing under the during-task safety-net poll can't stack overlapping requests or clobber the list with a stale/out-of-order response, and a late response can't fire after the panel closes.
- Accessibility: the "Copy redirect URI" button (Settings → Authentication) and the "Download all" button (workspace panel) now have accessible names, and copying the redirect URI is announced to screen readers via a polite live region.
- `sandbox-controller` now fails fast at boot on a malformed numeric env var (sizes, timeouts, limits) instead of silently degrading to `NaN` and disabling the guard it fed; the periodic maintenance jobs (idle sweep, GC/flush, over-quota scan) are single-flighted so a slow run under disk pressure can't overlap the next tick; and MCP stdio teardown now rejects in-flight RPCs and clears their timers immediately on session destroy instead of leaving them to the 60s timeout.
- PC folder sync now takes a server-side lease before touching files, so two browser tabs or project members can't run destructive sync operations against the same folder at once (the manifest CAS only guarded the ancestor row, not the files). The lease self-expires, so a client that dies mid-sync never locks the folder.
- `view_file` on HTML no longer fails with a "Trace/breakpoint trap" — the headless-Chromium screenshot now runs with `--headless=new --disable-dev-shm-usage`, so it stops exhausting the sandbox's tiny `/dev/shm` and crashing before the render lands.
- A finished turn whose task reached a terminal (failed/cancelled) status but whose assistant message was left stuck at "running" (a lost message write on the failure path) is now healed by the zombie reconciler, so it no longer revives a stuck spinner on every reload. Completed answers are never rewritten.
- A rare enqueue race no longer hands the client a task id that maps to no task (the stop button targeted nothing); the follow-up now always resolves to a real, cancellable turn.
- Automations: pausing (or deleting) an automation while its run is in flight is no longer undone — the scheduler's error-recovery re-arms a failed run only when the row is untouched, so a manual pause during a fire is respected instead of resurrected.
- Permissions: the "Ask" capability effect was labelled as behaving like "Allow" while the runtime actually blocks it (fail-safe, same as "Deny") until human-in-the-loop approval ships. Corrected the label and dimmed the "Ask" row to match.

### Security
- Content mutations (adding/toggling/deleting skills, enabling/disabling/uninstalling/upgrading plugins, revoking a connector's OAuth tokens) now require a write-capable, active account: a read-only `viewer` and a `pending`/`rejected` account are refused instead of relying on session presence alone. Chat branch switching still requires an active account (blocks pending).
- Unlinking Telegram now also revokes the Telegram login identity (the better-auth `account` mapping), not just the delivery link — so a previously-linked Telegram account can no longer sign in as the user after an unlink or a Telegram A→B switch.

## [0.6.7] - 2026-07-10

### Fixed
- Adding a skill, connector (MCP), or automation through chat works again: the `manage` tool's `args` object was serialized to the model with `additionalProperties: false`, silently forbidding every field (`repo`/`content`/`path`, `name`/`url`, …) so the agent could never fill it. A malformed `add` now also echoes the collection's expected shape instead of a generic error.
- The chat minimap (right-edge jump list of your own messages) is now keyboard-operable — reachable by Tab, opens on Enter, closes on Escape; it was previously mouse-hover only, leaving the jump list unreachable without a pointer.
- Reduced-motion now also collapses animation delays, so delayed and staggered entrances no longer sit invisible before appearing; added a reduced-transparency / high-contrast fallback that drops backdrop blur on overlays and chrome.
- Confirmation and approval cards play their success haptic only after the server accepts the action (error haptic on failure) instead of optimistically on press.

### Security
- Installing a skills repo through chat now pins to the exact commit shown in the approval preview instead of re-resolving the branch tip when the user approves, closing a window where upstream could swap the installed skills between preview and install.

## [0.6.6] - 2026-07-09

### Security
- Outbound fetches to user-supplied URLs (MCP servers, OAuth discovery, marketplace, custom provider base URLs, and provider model listing) now pin the TCP connection to the pre-validated IP, closing the DNS-rebinding window to a private/metadata address. First-party fixed hosts are unaffected.
- Cleared the `js-yaml` moderate advisory pulled in transitively through `gray-matter` (`npm audit`).

### Changed
- The `sandbox-controller` image now installs strictly from its lockfile (`npm ci`) and fails the build on a broken/absent lockfile instead of silently falling back to `npm install`.

### Fixed
- `GET /api/automations` resolves each automation's last-run chat in one batched query instead of one round-trip per automation.
- Workspace panel accessibility: file download buttons now have an accessible name, the closed panel is no longer reachable by keyboard (`inert`), and the usage-limit bar animates only its width.

## [0.6.5] - 2026-07-09

### Added
- More brand icons selectable for a custom OpenAI-compatible connection: model creators Upstage (Solar), Nous Research, Liquid AI; inference endpoints Hugging Face, Cloudflare Workers AI, GitHub Models.

### Changed
- Settings → Connections is now a compact list: each connection is a single row that expands to its settings, and connections can be dragged (or moved with the keyboard) to set their order. That order also drives the chat model picker, and the top enabled connection is the default a new chat opens with (marked "default").
- The xAI provider icon is now the corporate xAI mark instead of the Grok product glyph.

## [0.6.4] - 2026-07-09

### Added
- Brand icons now cover more model creators (Tencent/Hunyuan, ByteDance/Doubao, Baidu/Ernie, Databricks/DBRX, InternLM, Baichuan, Stepfun, LongCat, 01.AI/Yi) and inference providers (Groq, Cerebras, Together, Fireworks, SambaNova, DeepInfra, Novita, Hyperbolic, SiliconFlow, Nebius, Baseten, vLLM, LM Studio, Azure); the extra provider glyphs are selectable when naming a custom OpenAI-compatible connection.

### Fixed
- The activity log now shows human names instead of raw internal ids: a changed setting shows its localized title (e.g. "Interface language", not `user.locale`), and enabling/disabling/removing a connector, skill, or plugin shows the item's name instead of its opaque id.

## [0.6.3] - 2026-07-09

### Changed
- Telegram replies no longer append the model's reasoning as a collapsed
  "💭 Reasoned for Xs" block; the final message is the answer plus the tool-log
  footer only. Live thinking still shows in the streamed draft.

### Fixed
- The sandbox prompt now reflects the session's actual egress: when network is enabled (`SANDBOX_ALLOW_NETWORK=true` + `sandbox_network=bridge` or a project override), the model is told it has internet instead of the hardcoded "no network by default", so it stops refusing to install packages or make requests.

## [0.6.2] - 2026-07-09

### Fixed
- Model-catalog resync now refreshes LiteLLM-sourced rows instead of freezing them at first insert, so a model's later-known input modalities (e.g. audio for Gemini) reach the picker — fixing a spurious "model can't read this file" for audio on LiteLLM/OpenAI-compatible gateways. Resync the catalog (Settings → Connections) after upgrading.

## [0.6.1] - 2026-07-09

### Changed
- The "this model can't read that file" heads-up now appears quietly in the composer while a file is attached, instead of under the reply after sending — so the user can switch models before spending a turn.

### Fixed
- Audio attachments in a container the model transport can't serialize (opus/ogg/m4a/flac) are now transcoded to mp3 in the sandbox before sending, so voice notes reach audio-capable models over LiteLLM/OpenAI-compatible and OpenRouter — previously only wav/mp3 got through and anything else was dropped with a "can't read" notice.

## [0.6.0] - 2026-07-08

### Added
- New `view_file` tool lets the agent SEE a workspace file — image, PDF, office document (docx/pptx/xlsx…), or HTML — rendered to page images, so it can check its own generated documents for broken layout before handing them over. Offered only to vision models; on chat-completions transports (OpenAI Chat, LiteLLM/openai-compatible) the pages are delivered as a follow-up message since those can't carry an image in a tool result.
- The agent can run long sandbox work in the background: `execute_bash` with `background:true` starts a detached job and returns at once (surviving the 300s exec cap and past the reply), and a new `check_job` tool reports its status, exit code, and log tail. The job keeps running as long as the sandbox lives.

### Fixed
- A sandbox command running longer than 150s is no longer cut off by the platform's HTTP client before the controller's own 300s exec cap; the client now waits out the full exec window.

## [0.5.0] - 2026-07-08

### Added
- Connector tools are now loaded on demand once they would tax the model's context window: the agent sees a compact per-connector index plus a `find_tool` search instead of every connector's full schema each turn, cutting token cost and improving tool selection for chats with large MCP connectors (e.g. Firecrawl). Provider-agnostic (works on any model). Tune the trigger with `MCP_DEFER_TOKEN_PCT` (default 10, percent of the effective context window).

### Fixed
- `manage` no longer shows a non-admin the confirm card for attaching a server folder (or an admin-only connector): the authorization pre-flight now runs before any approval card, so a change the user can't apply isn't offered as a dead end.
- The `manage` activity timeline no longer labels a read as "Updated settings" (a false alarm when the agent only looked); a collection read now names its domain (e.g. "Reviewed connectors").

## [0.4.1] - 2026-07-07

### Added
- Optional `ACME_EMAIL` enables Caddy's ZeroSSL fallback issuer on `DOMAIN` deploys (helps when free `sslip.io` hostnames hit the shared Let's Encrypt rate limit). Applied by `up.sh`; on plain `docker compose`/Coolify, write the `email` line to `data/caddy/conf.d/email.caddy` yourself.
- `DOCKER_SOCKET` sets the socket-proxy's host socket path; required for rootless Docker (see SECURITY.md). Defaults to `/var/run/docker.sock`.
- `install.sh` opens ports 80/443 in an active `ufw`/`firewalld` on the turnkey-HTTPS path so the certificate can issue. Set `CAPKA_NO_FIREWALL=1` to manage the firewall yourself.

### Changed
- The sandbox image downloads in the background on controller boot, so the stack reports healthy in seconds instead of after a multi-GB pull; a failed pull retries with backoff, and the first sandbox call returns a clear "still preparing" message if it lands mid-download.
- `install.sh` preflights RAM/disk, requires `docker compose` v2.24+, and adapts to servers already running other sites (stays off busy 80/443/3000, binds loopback, prints how to front Capka); a `DOMAIN=` install where 80/443 are already taken now falls back to reverse-proxy mode instead of a crash-looping Caddy. It no longer reinstalls Docker over a daemon running containers.
- Default install command no longer needs `DOMAIN=` — the installer offers a free `sslip.io` HTTPS address, or type `http` for plain HTTP.
- `up.sh` waits until the app is healthy before printing the address, verifies Caddy obtained the certificate on `DOMAIN` deploys (printing firewall/DNS causes if not), and flags a running-but-unhealthy service instead of calling it "still starting". Re-run it any time to reprint the address.

### Fixed
- First install no longer fails while the sandbox image is still downloading (platform starts independently of the controller).
- Reinstalling or rotating `POSTGRES_PASSWORD` over an existing database volume no longer crash-loops on an auth error: a `db-init` one-shot verifies the role password over TCP and re-syncs it on drift, on all deploy paths (plain `docker compose up`, Coolify, and the scripts).
- A failed certificate or platform boot no longer leaves the host unreachable — Caddy starts independently and keeps a `127.0.0.1` rescue publish.
- `.env` files saved with Windows (CRLF) line endings are normalized on start.

## [0.4.0] - 2026-07-05

### Added
- New Settings → Activity page: a readable, per-day audit trail of admin and configuration changes, showing who did each action, filterable by category (People/Extensions/Settings/Security) with load-more paging. Replaces the raw action-code list that was buried under Permissions.
- Settings → Users now shows pending sign-ups with inline approve/reject (moved off Authentication), 30-day shared-key spend per person, join date, role filter, search, and account removal.

### Changed
- Settings → Usage: token/cache/blended-rate metrics moved into a collapsible "Technical details" block; the by-member list is now searchable and clicking a person filters recent activity to them.

### Fixed
- Audit trail now records skill enable/disable/remove, automation enable/disable/remove, and instance billing changes, and renders every action (including `auth_config.update`, `user.role_change`, master-key access) as a localized sentence naming the actor — several of these previously went unlogged or showed as raw keys.
- Settings nav no longer flickers on every navigation — admin-only items briefly vanished and reappeared because the route crossfade remounts the pane, re-fetching admin/billing status each time; both are now cached across remounts.
- README and `docs/DEVELOPMENT.md` no longer link to a `DEPLOY.md` that isn't in the repo (it was untracked as maintainer-private); a public `docs/DEPLOY.md` deployment guide now backs those links.

## [0.3.0] - 2026-07-05

### Added
- Telegram bot now auto-creates an account on first contact, so a new user can just message the bot instead of signing in on the web first. Governed by the existing registration mode (`open` → active, `approval` → pending, `closed` → refused) and disabled until first-run setup completes; only from private chats. For a publicly-reachable bot, prefer `approval` mode — under `open` anyone who finds the bot gets an account that can spend the shared key.
- Attach folders to a chat's sandbox, off by default via two new org settings in Settings → Security. `host_folder_access` (admin-only) bind-mounts a server folder at `/folders/<name>`; restrict mountable paths with `SANDBOX_MOUNT_ALLOW` (`:`-separated roots). `pc_folder_access` (`off`/`admins`/`everyone`) lets users sync a folder from their own computer (live sync needs Chrome/Edge; other browsers get a one-shot import + zip). See SECURITY.md.

### Fixed
- Desktop: buttons (e.g. the sidebar toggle) no longer intermittently swallow
  clicks while a reply is streaming — streamed markdown updates were triggering
  a full-page view transition ~4×/s, whose overlay also made the whole page
  appear to re-render. Route-navigation crossfades are unaffected.
- The chat scrollbar no longer flickers in and out while a reply streams into
  a fresh (not-yet-scrollable) chat.
- Desktop: dragging the scrollbar while a reply is streaming no longer snaps
  the view back on every delta (scrolling felt locked until the mouse wheel
  was used once).
- Adding a provider no longer fails with "The provider rejected the request
  (HTTP 200)" for OpenAI-compatible gateways that always stream (e.g. omniroute):
  the connection test now probes over the streaming transport that real turns
  use, and times out after 30s instead of hanging.
- Long streaming replies no longer freeze the chat on phones (dead taps,
  stuttering scroll): incoming deltas are now coalesced client-side into ~4
  renders/s, halving main-thread load at the tail of a long answer.
- Message actions (edit/fork/regenerate/version arrows) stay visible but
  disabled while a reply is streaming, instead of vanishing and reappearing.

## [0.2.4] - 2026-07-03

### Fixed
- Regenerating or editing a message after switching the model now runs the newly
  selected model instead of the chat's previously persisted one.
- Destructive confirm buttons (delete skill, delete automation) now show readable
  light text — `text-destructive-foreground` was missing from the theme, so the
  label fell back to dark text on the red background.
- With classic scrollbars (Windows/Linux), the app no longer reserves a dead
  15px strip along the right window edge; the chat column stays centered via a
  symmetric scrollbar gutter, and the workspace files panel opens flush with the
  window edge without clipping its content mid-animation.

### Changed
- Admin top banners (update available, provider out-of-credits/invalid-key, org
  change) share one calm muted style instead of a full-width amber alarm, and all
  three are now dismissible. The out-of-credits/invalid-key banner re-appears if
  the problem recurs after being resolved.
- The "model can't read this attachment" chat notice is now a quiet inline hint,
  reworded to clarify the model can't view the file directly (not that it failed).

## [0.2.3] - 2026-07-03

### Changed
- **Telegram: the turn summary (reasoning `<details>` / tool log) moved below
  the answer** — the streamed reply now finishes by typing out the footer
  instead of visibly repainting the whole message to insert a header.

## [0.2.2] - 2026-07-03

### Fixed
- **Telegram: the streamed draft no longer lingers as a "still thinking" bubble
  for ~30s next to the delivered answer** — the final message is now bridged
  into the draft so Telegram clients adopt it cleanly.
- **Pasting two screenshots no longer collapses them into one attachment** —
  clipboard bitmaps all arrive named `image.png`, so the second overwrote the
  first in the sandbox and the dedup-by-name persistence treated them as one.
  Pasted images now get a unique name; real copied filenames are left untouched.

## [0.2.1] - 2026-07-02

### Fixed
- **One-off automations (`once_at`) now fire at the user's wall-clock time, not
  the worker's UTC clock** — a "22:15" one-off scheduled 22:15 UTC before, so it
  ran hours off. One-off triggers now carry a timezone.
- **An approved `manage` action (e.g. creating an automation) could apply twice
  when the turn hit a provider retry** — the tool now executes at most once per
  call, so retries no longer duplicate the change.
- **The scheduler no longer silently drops an occurrence when firing fails** — a
  failed fire restores the due time to retry and counts toward the 3-failure
  auto-pause instead of leaving a one-off disabled with no run.
- **Settings → Automations shows the scheduler's real next-run time and flags an
  overdue run** (background worker not running) instead of a recomputed date that
  hid a stuck worker.
- **`/api/automations/:id` (enable/disable) rejects a non-boolean body** instead
  of coercing e.g. the string `"false"` to `true`.
- **A created automation now runs on the model of the chat that created it**
  (was always the account default), and due automations fire immediately on
  worker start instead of waiting up to 30s.
- **A Coolify redeploy on an unchanged image tag (`:latest` or a pinned
  `CAPKA_VERSION`) no longer keeps running the previously cached image bits**
  — `platform` and `sandbox-controller` now set `pull_policy: always`, so
  `docker compose up -d` re-checks the registry every deploy instead of only
  pulling when the tag is missing locally.
- **Settings → General "About" and the MCP client handshake now report the
  actual running version** (`CAPKA_VERSION`) instead of a frozen `package.json`
  number that never moved past `0.1.0`.

## [0.2.0] - 2026-07-02

> **⚠ Breaking — Coolify `docker_compose_location` must be `/docker-compose.yml`.**
> `docker-compose.coolify.yml`/`.prod.yml` were removed; update the Coolify
> setting (Configuration → Build) and redeploy.

### Added
- **Automations**: schedule recurring agent runs from chat (e.g. «щопонеділка о
  9 готуй зведення»); each run is a normal chat, delivered to Telegram when
  linked; 3 consecutive failures auto-pause. Admin settings:
  `automations_enabled`, `automations_per_user` (10), `automations_min_interval_minutes`
  (60). New `/settings/automations` page.
- **MCP elicitation**: a connector can ask a structured question mid-tool-call;
  ~3 min timeout, does not survive a worker restart (unlike `ask`).
- **`ask` tool**: the agent can pause a turn to ask you a question; durable
  across worker restarts; web card or Telegram field-by-field; always
  skippable.
- **GitHub token for marketplace installs** now configurable from Settings →
  Marketplace (write-only, encrypted) — raises the anonymous API rate limit
  (60/hr) to 5000/hr and reaches private repos.
- **Agent can install/edit skills straight from workspace files or a `.zip`**
  (`manage skill add {path}` / `edit {name}`) instead of pasting a whole
  SKILL.md into the tool call.
- **`agent_autonomy` setting** (admin): `supervised` (default, confirm cards)
  or `autonomous` (personal changes apply directly; org-wide changes still
  confirm).
- **Conversational settings (`manage` tool)**: users change personal prefs and
  admins change platform-wide settings from chat. Org-wide changes are
  two-phase (staged server-side, applied only by your own click), audit-logged,
  and undoable.
- **MCP connectors and skills manageable from chat** via the same `manage`
  collection (list/add/remove/enable/disable/debug/connect); OAuth connectors
  hand back a Connect link.
- **`manage` UX polish**: first-run concierge nudge, chip pickers for
  enum/boolean settings, popup OAuth, a reachability probe before confirming a
  new connector, instant locale switching, and a banner when another admin
  changes something.
- **`PLATFORM_BIND` env var** (default `0.0.0.0`) to bind the platform port to
  one interface, e.g. `127.0.0.1` behind a reverse proxy.
- **CI** (`.github/workflows/ci.yml`): typecheck, lint, tests, build on every
  push/PR.

### Changed
- **The `manage` tool description shed its per-collection reference (~40%
  smaller), cutting its per-turn token cost.** Connector/skill/automation add
  shapes and workflows now come back as a `usage` field from `get` on the
  collection (and are echoed on an invalid `add`), instead of riding along in
  every request. Malformed `manage` calls now name the missing fields, and an
  `add` whose args can't validate is rejected immediately instead of first
  asking you to approve it.
- **Claude models now cache the conversation history, not just the system
  prompt** — long Claude chats bill at roughly cache-read pricing instead of
  full price. Claude behind a LiteLLM proxy still needs
  `cache_control_injection_points` configured on the proxy.
- Chat-title generation no longer burns reasoning tokens on thinking models.
- **`manage` confirmations use native tool approval** — the turn resumes after
  you Approve/Reject instead of dead-ending.
- **`manage` chat replies show a card only when you still need to act**;
  routine results (applied settings, healthy diagnostics) drop to a one-line
  activity-rail entry instead of stacking as cards.
- **`manage` text is now localized via i18n** (English source of truth,
  `messages/<locale>.json`); a missing translation falls back to English
  instead of breaking.
- **One canonical `docker-compose.yml`** replaces the three near-duplicate
  stack files; building from source is now the opt-in
  `docker-compose.build.yml` overlay (`CAPKA_BUILD=1`).

### Fixed
- **Adding your own provider key no longer hides the org's shared
  connections** — the model picker now shows the union of your own and shared
  connections instead of only one or the other.
- **A free or newly-released model no longer fails with "isn't priced in the
  catalog"** on the shared key — falls back to OpenRouter's live price book,
  or is allowed through with a zero hold if still unpriced.
- **GitHub rate-limit/404/401 errors now read as plain-language messages**
  (e.g. "rate limit resets in Xm, ask your admin for a token") instead of
  "access denied".
- **An OAuth MCP connector now works immediately after sign-in**, instead of
  being silently ignored for up to 10 minutes.
- **The agent no longer refuses config changes it's actually allowed to
  make** — permission is now decided by the action's result, not by the model
  pre-emptively reading role labels.
- **Coolify deploys regain sandbox tuning and redeploy drain** lost when
  `docker-compose.prod.yml` was introduced (1 GB sandbox memory, 2
  sessions/user, 7-day GC grace, 35s `stop_grace_period`).
- **An automation run that stops to ask a question no longer piles up
  duplicate runs** on the next scheduled occurrence.
- **The skill-install approval card now lists the actual skills** a workspace
  path would install, instead of falling back to "couldn't read that path".

### Security
- **Platform-wide (org-scope) settings always require confirmation**, even in
  `agent_autonomy: autonomous` mode.
- **Enabling a connector, skill, or automation from chat now requires
  approval**, same as adding one (`disable` stays direct).
- **The automations API now rejects pending/rejected accounts**, not just
  unauthenticated ones.
- **A workspace skill `.zip` install is now size-capped while streaming**, not
  only at upload.
- **A double-tapped approval/answer, or racing web + Telegram responses, can
  no longer fire a turn twice.**
- **A late Telegram reply to a timed-out connector question** is no longer
  swallowed or falsely reported as answered.

### Removed
- **Fly.io and Railway deploy manifests** (`deploy/`) — platform-only deploys
  aren't supported; self-host via the installer or Coolify (guide moved to
  `DEPLOY.md`).

## [0.1.6] - 2026-07-01

### Fixed
- **Cerebras gpt-oss (and similar reasoning models) no longer hang mid-turn**
  — prior reasoning is now folded into the assistant message's `content`
  instead of dropped, which was trading the earlier 400 for a silent stall.

## [0.1.5] - 2026-07-01

### Fixed
- **Reasoning models behind an OpenAI-compatible endpoint now survive
  tool-calling turns, not just plain chat** — the `reasoning_content` strip
  now also applies per tool-loop step, not only to the initial history.

## [0.1.4] - 2026-07-01

### Changed
- **Oversized MCP results (text or media) no longer flood the context window
  or the database** — parked to workspace storage with a pointer the model can
  `read_file`/grep. Tune with `MAX_MCP_MEDIA_BYTES` / `MAX_TOOL_OUTPUT_CHARS`.
- MCP tool descriptions capped at `MAX_MCP_TOOL_DESC_CHARS` (default 1024).
- Update-available banner is now dismissible per version; release notes render
  as Markdown.

### Fixed
- **Reasoning models behind an OpenAI-compatible endpoint (e.g. Cerebras via
  LiteLLM) no longer die on the second turn** — echoed `reasoning_content` is
  stripped after a rejection; DeepSeek (which requires the field) is untouched.
- The context-window meter and auto-compaction no longer overstate usage on
  multi-step turns — now keyed off the last step's prompt size, not the
  cumulative sum.

## [0.1.3] - 2026-07-01

### Fixed
- **Completes the gVisor egress fix** (0.1.2 was partial) — iptables lock
  moved to writable `/tmp`, stale sandbox container names are force-removed on
  conflict. No config change needed.

## [0.1.2] - 2026-07-01

### Fixed
- **Sandbox egress under gVisor no longer kills every container**
  (iptables-legacy + `NET_RAW` capability + `--net-raw=true` runtime flag).
  **Existing gVisor hosts must re-run `install-gvisor.sh` and reload Docker.**
- Controller now recovers from a stopped (not just removed) sandbox container.

## [0.1.1] - 2026-07-01

Partial gVisor egress fix — **superseded by 0.1.2**, which adds the missing
`NET_RAW` capability. Use 0.1.2.

## [0.1.0] - 2026-06-30

> **⚠ Breaking — sandbox network egress is now fail-closed.** Set
> `SANDBOX_ALLOW_NETWORK=true` if sandboxes need outbound network access.

### Added
- AGPL-3.0 license; `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, CLA.
- One-variable automatic HTTPS via the Caddy TLS overlay (`DOMAIN=…`).
- Railway and Coolify deploy templates.
- Postgres backup/restore scripts and an optional scheduled-backup overlay.
- `CAPKA_VERSION` image pinning and an upgrade runbook (`docs/UPGRADE.md`).
- `ee/` boundary reserved for the commercial edition.
- Marketplace installs are pinned to a concrete git commit, disabled by
  default pending admin review, and upgrades show a file-level diff before the
  pin moves.
- Boot-time configuration audit surfaces misconfigured/missing env as one
  block at startup.
- A Content-Security-Policy (the inline-safe slice).

### Changed
- The host-agnostic `docker-compose.yml` is now canonical; the Coolify variant
  moved to `docker-compose.coolify.yml`.
- `docker compose pull` now fetches the sandbox image too.
- Sandbox image base and duckdb/yq versions are pinned (were `latest`).

### Security
- Sandbox egress fail-closed behind `SANDBOX_ALLOW_NETWORK` (see breaking note
  above); the egress firewall refuses to start if its rules can't be verified.
- Governance `ask` now fails safe (deny) instead of allowing.
- SSRF guard broadened (0.0.0.0/multicast/IPv6) and strips
  `Authorization`/`Cookie` on cross-host redirects.
- Zip uploads get a decompression-bomb guard.
- Foreign keys + money-column precision added; audit log extended.
- Billing holds always release; first-run setup can no longer self-promote
  admin; pending accounts are rejected centrally.
- Pinned `postcss` ≥8.5.10 and `dompurify` ≥3.4.11 (prior advisories).
- Account status and marketplace upgrade consent are fail-closed; one billing
  hold per task; marketplace fetches/catalog size are capped.
- **Production master key is fail-closed**: with `NODE_ENV=production` and no
  `CAPKA_MASTER_KEY`, the app refuses to start. Set `CAPKA_MASTER_KEY` or
  `ALLOW_DB_MASTER_KEY=true` to keep the insecure fallback.
- HSTS is now sent by the platform too, not only the Caddy TLS profile.
