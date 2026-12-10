import { Bot, InlineKeyboard, type Context } from "grammy";
import type { PoolClient } from "pg";
import { nanoid } from "nanoid";
import { eq, and, ne, desc, getTableColumns } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { telegramLinks, linkCodes, chats, messages, users, accounts, tasks } from "@/lib/db/schema";
import { getSetting, setSetting } from "@/lib/settings";
import { publishTaskEvent } from "@/lib/tasks/events";
import { enqueueTask, notifyTaskEnqueued, requestCancel, cancelQueuedTurn, settleMovedPast, ORPHAN_HOLD_AGE_MS } from "@/lib/tasks/queue";
import { resolveUserModelInfo } from "@/lib/providers/resolve";
import { reserveBudget, releaseHold } from "@/lib/billing/limits";
import { BudgetExceededError, isAppError } from "@/lib/errors";
import { take } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { getTranslator } from "@/lib/i18n/translator";
import { getPublicUrl } from "@/lib/url";
import { workspaceSessionKey } from "@/lib/sandbox/workspace";
import { uploadFile } from "@/lib/sandbox/client";
import { modelChoices } from "@/lib/telegram/model-menu";
import { createBurstCollector } from "@/lib/telegram/burst";
import { pickQuickReply } from "@/lib/telegram/quick-replies";
import { provisionTelegramUser } from "@/lib/auth";
import { ensureMainConversation } from "@/lib/conversations/main";
import type { FileRef } from "@/lib/constants";
import type { TaskPayload } from "@/lib/tasks/runner";

// Bot lifecycle state lives on globalThis, NOT in module scope. In dev, an HMR
// recompile (or a second `register()`) re-evaluates this module — module-level
// `let`s would reset to null/false and `startBot()` would spin up a SECOND
// long-poller while the old module's poller keeps running in its closure. Two
// pollers on one token race getUpdates and can each deliver/answer, so the bot
// appears to reply multiple times. `globalThis` survives re-evaluation (same
// Node process), so the singleton + polling guard are honored across reloads —
// the same trick the durable worker uses (see worker.ts `globalThis.__worker`).
interface BotState {
  bot: Bot | null;
  // Memoizes the in-flight `new Bot(token)` build so two concurrent first-callers
  // (a delivery flush + a keepalive refresh) don't each construct a bot and have
  // the second clobber — and discard — the first live instance.
  botPromise: Promise<Bot | null> | null;
  polling: boolean;
  // Captured when the bot is built — needed to construct file download URLs
  // (`https://api.telegram.org/file/bot<token>/<path>`), the one place the Bot
  // API has no method wrapper for.
  token: string;
  // The pooled connection that holds the poll-leader advisory lock for this
  // process. Held for our lifetime while we're the leader; releasing it (or the
  // process dying) drops the lock so a standby instance can take over.
  leaderClient: PoolClient | null;
  // Set on a standby instance: the interval that keeps campaigning for the lock.
  leaderTimer: ReturnType<typeof setInterval> | null;
}
const g = globalThis as unknown as { __telegramBot?: BotState };
function botState(): BotState {
  if (!g.__telegramBot)
    g.__telegramBot = { bot: null, botPromise: null, polling: false, token: "", leaderClient: null, leaderTimer: null };
  return g.__telegramBot;
}

const MAX_TELEGRAM_FILE_BYTES = 20 * 1024 * 1024; // getFile's hard download cap
// How long one turn may spend pulling its files in. Its budget hold is reserved and
// its task row does not exist yet, so the orphan-hold sweep would release the hold of
// a turn still being admitted; this stays far inside that. Each upload carries its
// own 60s cap, so admission ends by this plus a minute.
const FILE_INGEST_MS = ORPHAN_HOLD_AGE_MS / 6;

// The command menu Telegram shows behind the "/" hint. Registered under the
// default scope — English only, by design: the set is tiny and the menu is the
// one surface where per-locale upkeep isn't worth it (replies still localize to
// the user's client language).
const BOT_COMMANDS = [
  { command: "start", description: "Show the welcome message" },
  { command: "new", description: "Back to your main conversation" },
  { command: "model", description: "Switch the model for this chat" },
];

// Bot replies follow the user's own Telegram client language (falling back to
// English), so a user never has to configure anything to be understood.
const tFor = (ctx: Context) => getTranslator(ctx.from?.language_code, "telegram");

/** Each interpolated value lands inside a backtick code span in the catalog
 *  (e.g. a filename or error), so the one character that could break out of it
 *  is the backtick. Swap it for a typographic quote — code spans render the rest
 *  literally, so no other Markdown escaping is needed. */
const escapeCode = (s: string) => s.replace(/`/g, "ʼ");

/** A forwarded message is someone else's words: quoted with `> `, so memory never takes
 *  them as what the person said (`QUOTED` in `vault/quote-match.ts`) — a rule above all. */
export const forwardedAsQuote = (m: { forward_origin?: unknown }, text: string) =>
  m.forward_origin && text ? text.replace(/^/gm, "> ") : text;

/** A localized URL button. `label` is a catalog key (so the button text follows
 *  the user's client language); `url` is absolute. */
type Button = { label: string; url: string };

/** Public-origin link builders, resolved at call time so a runtime PUBLIC_URL
 *  (or proxy origin) is always reflected. The bot polls outside any request, so
 *  there are no headers — getPublicUrl falls back to PUBLIC_URL / localhost. */
const openAppButton = (): Button => ({ label: "openApp", url: getPublicUrl() });
const openChatButton = (): Button => ({ label: "openInBrowser", url: getPublicUrl() });

/**
 * Send a localized reply as a Bot API 10.1 Rich Message (the same Markdown
 * channel the runner delivers answers through, so the whole bot speaks one
 * formatting dialect), with an optional URL button. Interpolated values are
 * escaped for the code span they sit in. If Telegram rejects the button URL — a
 * localhost dev origin has no TLD and gets a BUTTON_URL_INVALID — we retry
 * without the keyboard so the text always lands.
 */
async function reply(
  ctx: Context,
  key: string,
  opts: { values?: Record<string, string | number>; button?: Button } = {},
): Promise<void> {
  const t = tFor(ctx);
  const values = opts.values
    ? Object.fromEntries(
        Object.entries(opts.values).map(([k, v]) => [k, typeof v === "string" ? escapeCode(v) : v]),
      )
    : undefined;
  const markdown = t(key, values);
  // Button labels are plain text in Telegram's UI — no Markdown is rendered there.
  const keyboard = opts.button ? new InlineKeyboard().url(t(opts.button.label), opts.button.url) : undefined;
  try {
    await ctx.replyWithRichMessage({ markdown }, keyboard ? { reply_markup: keyboard } : undefined);
  } catch (e) {
    if (!keyboard) {
      log.warn("telegram reply failed", { key, err: String(e) });
      return;
    }
    // A bad button URL must not eat the message — resend it without the keyboard.
    await ctx
      .replyWithRichMessage({ markdown })
      .catch((e2) => log.warn("telegram reply failed", { key, err: String(e2) }));
  }
}

type TgFile = { fileId: string; fileName: string; mime: string };

/** Pull every usable file descriptor out of an incoming message. Photos arrive
 *  as a size ladder — we take the largest. Names/MIME fall back to sensible
 *  defaults so even nameless voice notes land as real files in the workspace. */
function extractFiles(msg: NonNullable<Context["message"]>): TgFile[] {
  const out: TgFile[] = [];
  const d = msg.document;
  if (d) out.push({ fileId: d.file_id, fileName: d.file_name || `file_${d.file_unique_id}`, mime: d.mime_type || "application/octet-stream" });
  if (msg.photo?.length) {
    const ph = msg.photo[msg.photo.length - 1];
    out.push({ fileId: ph.file_id, fileName: `photo_${ph.file_unique_id}.jpg`, mime: "image/jpeg" });
  }
  const v = msg.video;
  if (v) out.push({ fileId: v.file_id, fileName: v.file_name || `video_${v.file_unique_id}.mp4`, mime: v.mime_type || "video/mp4" });
  const a = msg.audio;
  if (a) out.push({ fileId: a.file_id, fileName: a.file_name || `audio_${a.file_unique_id}.mp3`, mime: a.mime_type || "audio/mpeg" });
  if (msg.voice) out.push({ fileId: msg.voice.file_id, fileName: `voice_${msg.voice.file_unique_id}.ogg`, mime: msg.voice.mime_type || "audio/ogg" });
  const an = msg.animation;
  if (an) out.push({ fileId: an.file_id, fileName: an.file_name || `animation_${an.file_unique_id}.mp4`, mime: an.mime_type || "video/mp4" });
  if (msg.video_note) out.push({ fileId: msg.video_note.file_id, fileName: `videonote_${msg.video_note.file_unique_id}.mp4`, mime: "video/mp4" });
  return out;
}

/** Fetch a Telegram file's bytes as a `File` ready for the sandbox upload, or
 *  null if it exceeds the Bot API's 20 MB download cap. */
async function downloadTgFile(ctx: Context, f: TgFile, signal: AbortSignal): Promise<File | null> {
  // grammY types its signal as the abort-controller polyfill's; at runtime it only
  // listens for "abort", which a native signal emits.
  const info = await ctx.api.getFile(f.fileId, signal as Parameters<Context["api"]["getFile"]>[1]);
  if (!info.file_path || (info.file_size ?? 0) > MAX_TELEGRAM_FILE_BYTES) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${botState().token}/${info.file_path}`, { signal });
  if (!res.ok) return null;
  return new File([Buffer.from(await res.arrayBuffer())], f.fileName, { type: f.mime });
}

// Album (media-group) coalescing. Telegram sends each photo of an album as its
// own update sharing a media_group_id, with the caption usually only on the
// first. We collect parts and ingest once the burst settles.
const ALBUM_DEBOUNCE_MS = 1500;
const albums = new Map<string, { ctx: Context; text: string; files: TgFile[]; timer: ReturnType<typeof setTimeout> }>();

function bufferAlbum(ctx: Context, groupId: string, text: string, files: TgFile[]): void {
  const existing = albums.get(groupId);
  if (existing) {
    clearTimeout(existing.timer);
    existing.files.push(...files);
    if (text && !existing.text) existing.text = text;
    existing.timer = setTimeout(() => void flushAlbum(groupId), ALBUM_DEBOUNCE_MS);
    return;
  }
  albums.set(groupId, { ctx, text, files, timer: setTimeout(() => void flushAlbum(groupId), ALBUM_DEBOUNCE_MS) });
}

function flushAlbum(groupId: string): void {
  const p = albums.get(groupId);
  if (!p) return;
  albums.delete(groupId);
  // A no-op when the debounce itself called us; it matters on the shutdown path,
  // which flushes every open group early and must not leave live timers behind.
  clearTimeout(p.timer);
  // Into the burst collector, not straight into `ingest`: a caption, its album
  // and the sentence typed right after it are one request, so they must become
  // one turn.
  bufferBurst(p.ctx, p.text, p.files);
}

// Burst grouping (see burst.ts for the windows and why they're these values):
// consecutive messages from one SENDER become ONE turn, so the agent answers the
// whole request instead of its first fragment.
//
// Flushes for one Telegram chat run one after another: `ingest` reads the chat's
// active leaf, spends seconds on model/budget/file work, then inserts under it, so
// two overlapping flushes would fork the tree and drop a turn off the visible path.
// Bounded by the chats with a flush in flight: an entry deletes itself once it is
// the tail and has settled.
const flushTails = new Map<number, Promise<void>>();
const bursts = createBurstCollector<Context, TgFile>((chatId, batch) => {
  const run = (flushTails.get(chatId) ?? Promise.resolve()).then(async () => {
    try {
      await ingest(batch.ctx, batch.text, batch.files);
    } catch (e) {
      // No grammY middleware frame around a timer-driven flush, so bot.catch
      // can't see this one. Caught here so a failure never poisons the chain.
      log.error("telegram burst ingest failed", { err: String(e) });
    }
  });
  flushTails.set(chatId, run);
  void run.finally(() => { if (flushTails.get(chatId) === run) flushTails.delete(chatId); });
  return run;
});

/** Buffer one piece of the sender's burst. Keyed by chat AND sender: an already
 *  linked user is served in a group too (ensureUser only refuses provisioning
 *  outside a private chat), so a chat-only key would merge two people's texts
 *  and files into one turn and bill the whole batch to whoever sent last.
 *
 *  The typing action goes out on every piece rather than only after enqueue: the
 *  quiet window would otherwise be dead air, and Telegram's indicator lapses
 *  after a few seconds anyway. It stays per piece, not per key — a chat action
 *  is addressed to the CHAT, so there is no per-sender indicator to keep. */
function bufferBurst(ctx: Context, text: string, files: TgFile[]): void {
  void ctx.replyWithChatAction("typing").catch(() => {});
  bursts.add(ctx.chat!.id, ctx.from!.id, { ctx, text, files });
}

/**
 * The single entry point for an incoming user turn (text and/or files). Mirrors
 * the web enqueue path: resolve the link's pinned Telegram chat, push any files
 * into the sandbox, save the user message on the active branch, and enqueue a
 * durable task whose result the runner streams back to this chat.
 */
async function ingest(ctx: Context, text: string, files: TgFile[]): Promise<void> {
  // Resolve (auto-provisioning on first contact) and gate the account. ensureUser
  // handles the not-a-user / closed / pre-setup / pending / rejected cases with
  // the right reply and returns null; a non-null link is an ACTIVE user.
  const link = await ensureUser(ctx);
  if (!link) return;
  // A new turn needs a writer, like /api/chat (requireRole admin|user).
  if (link.role !== "admin" && link.role !== "user") {
    await reply(ctx, "readOnly");
    return;
  }
  // Same per-user flood guard as the web enqueue path.
  if (!take(`chat:${link.userId}`).ok) {
    await reply(ctx, "tooFast");
    return;
  }

  // Route into the link's pinned chat — the person's main conversation — NOT
  // "whatever the user last touched on the web", which would mix Telegram replies
  // into branches and project chats and lose their context.
  const chat = await resolveActiveChat(link);
  const sessionKey = workspaceSessionKey({ id: chat.id, projectId: chat.projectId ?? null });

  // Same shared-key budget gate as the web path — a user must not sidestep their
  // limit via Telegram. Reserve an estimated hold up front (atomic, per-user); the
  // runner reconciles it to the real cost, or it's released if the turn folds.
  // Gated before any file download so a blocked user wastes no work.
  const tgTaskId = nanoid();
  // A model the user can no longer use (its provider removed or disabled) is theirs
  // to fix with /model — say so instead of going silent. Nothing is reserved yet.
  const model = await resolveUserModelInfo(link.userId, chat.model ?? undefined)
    .catch((e: unknown) => { if (isAppError(e) && e.code === "VALIDATION_ERROR") return null; throw e; });
  if (!model) {
    await reply(ctx, "modelUnavailable");
    return;
  }
  const { isShared: tgShared, modelId: tgModelId, provider: tgProvider, configId: tgConfigId } = model;
  const reservation = await reserveBudget({
    userId: link.userId, taskId: tgTaskId, onSharedKey: tgShared, modelId: tgModelId, provider: tgProvider,
    configId: tgConfigId,
  });
  if (!reservation.allowed) {
    await reply(ctx, "budgetReached");
    return;
  }

  // The hold is released on every path that doesn't hand it to a created task —
  // including a throw while saving the message or moving the leaf, which would
  // otherwise hold back the user's budget until the orphan-hold sweep an hour later.
  let handedOff = false;
  try {
  // Pull each Telegram file into the user's sandbox so the assistant can read,
  // run or analyze it — passed through as attachedFiles, exactly like the web. A
  // file still downloading at the deadline is skipped like one that failed.
  const attachedFiles: FileRef[] = [];
  const deadline = AbortSignal.timeout(FILE_INGEST_MS);
  for (const f of files) {
    try {
      const file = await downloadTgFile(ctx, f, deadline);
      if (!file) {
        await reply(ctx, "fileTooBig", { values: { name: f.fileName } });
        continue;
      }
      const { name } = await uploadFile(sessionKey, ".", file, link.userId);
      attachedFiles.push({ name: name || f.fileName, type: f.mime });
    } catch (e) {
      log.warn("telegram file ingest failed", { name: f.fileName, err: String(e) });
    }
  }

  // Save user message — chained onto the chat's current leaf so the conversation
  // tree stays linear and the web view shows full history.
  const tgUserId = nanoid();
  // A chat pinned before main conversations existed may still carry the old
  // placeholder title: name it from its first real message, like the web does.
  // A main conversation has no title by design and is never named.
  const needsTitle = chat.kind === "branch" && (!chat.title || chat.title === "Telegram Chat") && Boolean(text.trim());
  // Answer the message we just added; the runner rebuilds the branch above it.
  const payload: TaskPayload = {
    requestModel: chat.model ?? undefined,
    projectId: chat.projectId ?? undefined,
    replyParentId: tgUserId,
    attachedFiles: attachedFiles.length ? attachedFiles : undefined,
    origin: { platform: "telegram", telegramChatId: ctx.chat!.id, locale: ctx.from?.language_code },
  };
  // The leaf is re-read under the chat row's lock, not taken from the read above: a
  // web send into the same main conversation can land in between, and chaining onto
  // the stale leaf would make the two messages sibling versions, one of them hidden.
  // Typing instead of tapping the card the leaf waits on goes past it, so that card
  // is settled with this message (a no-op for a leaf that waits on nothing).
  // The task commits with the message, like the web send (see the chat route).
  const { id: turnId, created } = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ leaf: chats.activeLeafId }).from(chats).where(eq(chats.id, chat.id)).for("no key update");
    const leaf = locked?.leaf ?? null;
    await tx.insert(messages).values({
      id: tgUserId,
      chatId: chat.id,
      parentId: leaf,
      role: "user",
      content: text,
      platform: "telegram",
      telegramMessageId: ctx.message?.message_id,
      // Record the attachments (reference metadata only — bytes live in the
      // sandbox) so the web transcript shows them on the user bubble, exactly like
      // a file sent from the web chat.
      metadata: attachedFiles.length ? { attachedFiles } : null,
    });
    await tx.update(chats).set({
      activeLeafId: tgUserId,
      updatedAt: new Date(),
      ...(needsTitle ? { title: text.slice(0, 100) } : {}),
    }).where(eq(chats.id, chat.id));
    if (leaf) await settleMovedPast(leaf, tx);
    return enqueueTask({ id: tgTaskId, chatId: chat.id, userId: link.userId, payload }, tx);
  });
  // A created turn owns the hold now. A folded one won't run — the finally
  // releases ours; the turn that answers carries its own.
  handedOff = created;
  if (created) await notifyTaskEnqueued(turnId).catch(() => {}); // else the poll finds it
  await publishTaskEvent(link.userId, { type: "new_message", chatId: chat.id });
    await ctx.replyWithChatAction("typing").catch(() => {});

    // Say so when this message is NOT being answered now. A chat's turns are
    // serialized, so a message sent while a reply is streaming waits — and on
    // Telegram that wait is indistinguishable from being ignored: the typing
    // indicator lapses after a few seconds and nothing else appears until the
    // current reply finishes. Two ways to end up waiting: our row was created but
    // sits behind a running turn, or it folded into a follow-up that was already
    // queued (`created: false`). An ordinary send into a free chat says nothing.
    // `ne(id, turnId)`: the chat may have been free and a worker may have claimed
    // OUR row in the moments since the insert — that is being answered now, not
    // waiting, and announcing a wait for it would be a plain lie.
    const [runningTurn] = created
      ? await db
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(eq(tasks.chatId, chat.id), eq(tasks.status, "running"), ne(tasks.id, turnId)))
          .limit(1)
      : [];
    if (!created || runningTurn) {
      // `qc:<taskId>` — a nanoid, so ~24 bytes against Telegram's 64-byte
      // callback_data limit. `turnId` is the turn that will actually answer
      // (ours, or the incumbent this message folded into), never our unused id.
      const kb = new InlineKeyboard().text(tFor(ctx)("queuedDrop"), `qc:${turnId}`);
      await ctx
        .replyWithRichMessage({ markdown: tFor(ctx)("queuedBehind") }, { reply_markup: kb })
        .catch((e) => log.warn("telegram queued notice failed", { err: String(e) }));
    }
  } catch (error: unknown) {
    // Past the enqueue the turn is live and answering; only the queued notice failed.
    // The raw error is for the log, never for the person reading the chat.
    if (handedOff) log.warn("telegram queued notice failed", { err: String(error) });
    else {
      log.error("telegram ingest failed", { err: String(error) });
      await reply(ctx, "startError");
    }
  } finally {
    if (!handedOff) await releaseHold(tgTaskId);
  }
}

export async function getBot(): Promise<Bot | null> {
  const s = botState();
  if (s.bot) return s.bot;
  // Single-flight: concurrent callers share one build instead of racing to
  // `new Bot()` and clobbering each other's instance.
  if (s.botPromise) return s.botPromise;
  s.botPromise = buildBot();
  try {
    return await s.botPromise;
  } finally {
    s.botPromise = null;
  }
}

async function buildBot(): Promise<Bot | null> {
  const s = botState();
  if (s.bot) return s.bot;
  const token = await getSetting("telegram_bot_token");
  if (!token) return null;

  s.token = token;
  const bot = new Bot(token);

  // A bare /start greets; /start CODE is the deep-link path — tapping
  // `t.me/<bot>?start=CODE` in the web UI arrives here and links in one tap.
  bot.command("start", async (ctx) => {
    const code = ctx.match?.trim().toUpperCase();
    if (code) {
      await linkAccount(ctx, code);
      return;
    }
    // A bare /start greets — and, for a stranger in a private chat, silently
    // provisions their account first (respecting registration policy) so they can
    // just start messaging. A returning user gets the "you're set" nudge; a
    // brand-new one gets the welcome. If provisioning is refused (closed / pending
    // / pre-setup), ensureUser already replied — nothing more to say.
    const returning = await findLink(ctx.from!.id);
    const link = await ensureUser(ctx);
    if (!link) return;
    await reply(ctx, returning ? "startLinked" : "start", { button: returning ? openChatButton() : openAppButton() });
  });

  bot.command("link", async (ctx) => {
    const code = ctx.match?.trim().toUpperCase();
    if (!code) {
      await reply(ctx, "linkUsage");
      return;
    }
    await linkAccount(ctx, code);
  });

  // Re-pins the link to the main conversation — only a link pinned to an older
  // chat before main conversations existed moves; for everyone else it stays put.
  bot.command("new", async (ctx) => {
    // Anything still buffered was typed INTO the current chat, so send it there
    // before re-pinning — otherwise it would surface in the main conversation,
    // out of the context it was written in.
    await bursts.drain(ctx.chat.id, ctx.from!.id);
    const link = await ensureUser(ctx);
    if (!link) return;
    await resolveActiveChat({ ...link, activeChatId: null });
    await reply(ctx, "backToMain", { button: openChatButton() });
  });

  // Pick the model for the active Telegram chat from a short, capability-tagged
  // list. The menu is a one-per-row inline keyboard; the tap is handled by the
  // `m:<index>` callback below, which re-derives the same list and stores the ref.
  bot.command("model", async (ctx) => {
    const link = await ensureUser(ctx);
    if (!link) return;
    const choices = await modelChoices(link.userId);
    if (!choices.length) {
      await reply(ctx, "modelEmpty");
      return;
    }
    const kb = new InlineKeyboard();
    choices.forEach((c, i) => kb.text(c.label, `m:${i}`).row());
    await ctx
      .replyWithRichMessage({ markdown: tFor(ctx)("modelPrompt") }, { reply_markup: kb })
      .catch((e) => log.warn("telegram model menu failed", { err: String(e) }));
  });

  // A model was tapped: re-derive the same deterministic list and pin the chosen
  // ref on the active chat. callback_data is just the index, so a long model ref
  // never trips Telegram's 64-byte callback limit.
  bot.callbackQuery(/^m:(\d+)$/, async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (!link) {
      await ctx.answerCallbackQuery();
      return;
    }
    const choices = await modelChoices(link.userId);
    const choice = choices[Number(ctx.match![1])];
    await ctx.answerCallbackQuery();
    if (!choice) {
      await reply(ctx, "modelStale");
      return;
    }
    const chat = await resolveActiveChat(link);
    await db.update(chats).set({ model: choice.ref, updatedAt: new Date() }).where(eq(chats.id, chat.id));
    await ctx.editMessageReplyMarkup().catch(() => {});
    await reply(ctx, "modelSet", { values: { model: choice.label } });
  });

  // The user tapped the native stop button under a streaming draft (Bot API
  // 10.3, armed via `can_stop` on every sendRichMessageDraft). This is the same
  // cooperative cancel the web stop button performs: flip the DB flag the
  // running worker polls — never kill anything from here. The turn then
  // finalizes as cancelled, and the delivery sink re-sends the partial text as
  // a real message so what the user watched being written doesn't evaporate
  // with the draft. Scoped to the link's PINNED chat: that is the only chat
  // Telegram drafts stream from, so a web turn in another chat is untouchable.
  bot.on("stopped_message_generation", async (ctx) => {
    const stop = ctx.stoppedMessageGeneration;
    if (!stop) return;
    // The update names the exact draft the user stopped — cancel ITS task via
    // the sink registry. "Newest queued/running in the pinned chat" would hit
    // the wrong turn twice over: a follow-up queued mid-stream is newer than
    // the streaming task, and a delayed update after /new lands on a chat the
    // stopped draft never belonged to.
    const { taskForDraft } = await import("@/lib/tasks/delivery");
    const exact = taskForDraft(stop.chat.id, stop.draft_id);
    if (exact) {
      await requestCancel(exact);
      return;
    }
    // Registry miss (a restart dropped the in-memory map): fall back to the
    // RUNNING task in the pinned chat — only a running one has a draft on
    // screen, so a queued follow-up can't be collateral.
    const link = await findLink(stop.chat.id); // a private chat's id IS the user's id
    if (!link?.activeChatId) return;
    const [task] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.chatId, link.activeChatId), eq(tasks.status, "running")))
      .orderBy(desc(tasks.createdAt))
      .limit(1);
    if (task) await requestCancel(task.id);
  });

  // A tool approval was tapped (native HITL — `manage`, or a governance-"ask"
  // connector/skill call). The decision is recorded HERE (server-side, keyed to
  // the tapping Telegram user) and RESUMES the suspended turn — never the model,
  // so a prompt-injected agent can stage but never self-approve. callback_data is
  // `ma:<messageId>:<pin>` (approve) / `mr:…` (reject), where the pin is a
  // `#`-marked sha256 prefix of the toolCallId (fits the 64-byte limit where the
  // raw id often doesn't) — approveManageForUser resolves either form. A legacy
  // button without a pin falls back to the first undecided call.
  for (const [pattern, approved] of [[/^ma:([^:]+)(?::(.+))?$/, true], [/^mr:([^:]+)(?::(.+))?$/, false]] as const) {
    bot.callbackQuery(pattern, async (ctx) => {
      const t = tFor(ctx);
      const link = await findLink(ctx.from!.id);
      if (!link) { await ctx.answerCallbackQuery(); return; }
      // Buttons stay: tapping again works once the account is restored. Active is
      // the whole gate, as on the web (requireActive) — see /api/manage/approve.
      if (link.status !== "active") { await ctx.answerCallbackQuery({ text: t("accountNotActive") }); return; }
      const { approveManageForUser } = await import("@/lib/manage/authed");
      const outcome = await approveManageForUser(link.userId, {
        messageId: ctx.match![1], toolCallId: ctx.match![2] || undefined, approved,
        origin: { platform: "telegram", telegramChatId: ctx.chat!.id, locale: ctx.from?.language_code },
      })
        .catch((e) => {
          if (e instanceof BudgetExceededError) return "budget" as const;
          if (isAppError(e) && e.code === "RATE_LIMITED") return "limited" as const;
          throw e;
        });
      // Over budget or over the flood guard: nothing was recorded, so the buttons stay
      // for when the window rolls over.
      if (outcome === "budget" || outcome === "limited") {
        await ctx.answerCallbackQuery({ text: t(outcome === "budget" ? "budgetReached" : "tooFast") });
        return;
      }
      // "failed": the decision stuck, but the turn could not continue — the failure
      // message itself was already sent, so this only must not say "Done".
      const msg = outcome === "busy" ? t("confirmBusy")
        : outcome === "gone" ? t("confirmExpired")
        : outcome === "failed" ? t("confirmStopped")
        : approved ? t("confirmApplied") : t("confirmCancelled");
      await ctx.answerCallbackQuery({ text: msg });
      // Buttons come off unless tapping again could still do something. "busy" is
      // the one retryable refusal (the chat is finishing another turn), so its card
      // stays live; "gone" is final, and leaving buttons on a card that will answer
      // "expired" forever is its own small lie.
      if (outcome !== "busy") await ctx.editMessageReplyMarkup().catch(() => {});
    });
  }

  // A quick reply was tapped under a reply (`qr:<messageId>:<n>`, see delivery.ts): its
  // text is sent as the person's own next message, exactly as if typed. The text is
  // re-read from the stored reply, never taken from the button (pickQuickReply).
  bot.callbackQuery(/^qr:([^:]+):(\d)$/, async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (!link) { await ctx.answerCallbackQuery(); return; }
    if (link.status !== "active") { await ctx.answerCallbackQuery({ text: tFor(ctx)("accountNotActive") }); return; }
    const chat = await resolveActiveChat(link);
    const [row] = await db
      .select({ id: messages.id, role: messages.role, content: messages.content, chatId: messages.chatId })
      .from(messages)
      .where(and(eq(messages.id, ctx.match![1]), eq(messages.chatId, chat.id)))
      .limit(1);
    const text = pickQuickReply(row, chat, link.userId, Number(ctx.match![2]));
    if (!text) {
      await ctx.answerCallbackQuery({ text: tFor(ctx)("replyGone") });
      await ctx.editMessageReplyMarkup().catch(() => {});
      return;
    }
    await ctx.answerCallbackQuery({ text });
    await ctx.editMessageReplyMarkup().catch(() => {}); // one answer per question
    await ingest(ctx, text, []);
  });

  // "Don't send" was tapped on a queued-behind notice: drop the turn that has not
  // started rather than making the user wait for a reply they no longer want. The
  // row is removed outright (see cancelQueuedTurn) — the flag alone would sit
  // unread until the current reply finished. Scoped to the tapper's OWN task: the
  // link's userId must own the row, so a callback replayed against someone else's
  // task id reads as absent. Their MESSAGE stays in the chat and is answered by
  // whatever runs next; only the reply to it is dropped.
  bot.callbackQuery(/^qc:(.+)$/, async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (!link) { await ctx.answerCallbackQuery(); return; }
    const t = tFor(ctx);
    const [task] = await db
      .select({ id: tasks.id, chatId: tasks.chatId, status: tasks.status })
      .from(tasks)
      .where(and(eq(tasks.id, ctx.match![1]), eq(tasks.userId, link.userId)))
      .limit(1);
    // Already started (use the reply's own stop button) or already gone.
    if (task?.status !== "queued") {
      await ctx.answerCallbackQuery({ text: t("queuedGone") });
      await ctx.editMessageReplyMarkup().catch(() => {});
      return;
    }
    // "flagged" (a worker claimed it in the same instant) cancels it too, so both
    // arms are the same news for the user: this turn is not happening.
    await cancelQueuedTurn({ id: task.id, userId: link.userId, chatId: task.chatId });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(t("queuedDropped")).catch(() => {});
  });

  // An `ask` question field was answered by tapping a choice/boolean button, or
  // skipped. The collection state (keyed by Telegram chat) records it and, once the
  // last field is done, submits the answer AS the turn's owner and resumes it.
  bot.callbackQuery(/^ta:(\d+):(\d+)$/, async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (!link) { await ctx.answerCallbackQuery(); return; }
    if (link.status !== "active") { await ctx.answerCallbackQuery({ text: tFor(ctx)("accountNotActive") }); return; }
    const { onAskChoice } = await import("./ask-collect");
    // Pass the tapper's userId — only the turn's OWNER may answer.
    await onAskChoice(bot, ctx.chat!.id, link.userId, Number(ctx.match![1]), Number(ctx.match![2]));
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {}); // drop buttons so it can't be re-tapped
  });
  bot.callbackQuery("taskip", async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (!link) { await ctx.answerCallbackQuery(); return; }
    if (link.status !== "active") { await ctx.answerCallbackQuery({ text: tFor(ctx)("accountNotActive") }); return; }
    const { onAskSkip } = await import("./ask-collect");
    await onAskSkip(bot, ctx.chat!.id, link.userId);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
  });

  // Plain text → answer a pending `ask` question if one is collecting on this chat
  // AND the sender owns it, otherwise straight into the engine as a new turn. A
  // non-active account falls through, and ingest tells it why.
  bot.on("message:text", async (ctx) => {
    const link = await findLink(ctx.from!.id);
    if (link?.status === "active") {
      const { onAskText } = await import("./ask-collect");
      if (await onAskText(bot, ctx.chat.id, link.userId, ctx.message.text)) return;
    }
    bufferBurst(ctx, forwardedAsQuote(ctx.message, ctx.message.text), []);
  });

  // Any message carrying a file the assistant can use: photo, document, video,
  // audio, voice, animation, video note. The caption is the prompt. Telegram
  // delivers an album (media group) as several updates sharing a
  // `media_group_id`, so we buffer those and ingest them as one turn.
  bot.on(
    ["message:photo", "message:document", "message:video", "message:audio", "message:voice", "message:animation", "message:video_note"],
    async (ctx) => {
      const files = extractFiles(ctx.message);
      const text = forwardedAsQuote(ctx.message, ctx.message.caption ?? "");
      if (ctx.message.media_group_id) {
        bufferAlbum(ctx, ctx.message.media_group_id, text, files);
        return;
      }
      bufferBurst(ctx, text, files);
    },
  );

  // Everything else (stickers, locations, contacts, polls…). Rather than
  // silently dropping it, tell the user what the bot can actually work with.
  bot.on("message", (ctx) => reply(ctx, "unsupported"));

  // Without this, a throwing handler is either swallowed or crashes the polling
  // process depending on the runtime. Log it and keep the bot alive.
  bot.catch((err) => {
    log.error("telegram handler error", { updateId: err.ctx.update.update_id, err: String(err.error) });
  });

  s.bot = bot;
  return bot;
}

/**
 * Resolve the chat Telegram messages belong to: the link's pinned main conversation,
 * otherwise the person's main, which is then pinned. Only a main is ever pinned now; a
 * pin on a branch is one migration 0083 could not convert (an archived, shared or project
 * chat), so it moves to the main rather than writing on into that branch. No lock:
 * `ensureMainConversation` is race-safe, so two back-to-back messages pin the same row.
 */
export async function resolveActiveChat(link: { id: string; userId: string; activeChatId: string | null }) {
  const load = async (id: string) =>
    (await db.select().from(chats).where(and(eq(chats.id, id), eq(chats.userId, link.userId))).limit(1))[0];
  const pinned = link.activeChatId ? await load(link.activeChatId) : undefined;
  if (pinned?.kind === "main") return pinned;
  const main = await ensureMainConversation(link.userId, null);
  await db.update(telegramLinks).set({ activeChatId: main!.id }).where(eq(telegramLinks.id, link.id));
  return (await load(main!.id))!;
}

/**
 * Start the bot in long-polling mode — no public webhook URL needed, works
 * behind NAT, and the bot becomes a persistent process that the runner can
 * deliver replies through. Idempotent; a no-op if no token is configured.
 */
// Only ONE process may long-poll a given bot token: Telegram hands the same
// getUpdates batch to whichever poller asks, so two pollers double-process every
// command and double-deliver. Across multiple app instances the per-process
// `polling` guard isn't enough, so we elect a single poll leader with a
// session-level Postgres advisory lock — the holder polls, the rest stand by.
// If the leader's process dies its connection drops and the lock releases, so a
// standby takes over on its next retry. No manual failover, no webhook needed.
const POLLER_LOCK_KEY = 0x756e636c; // 'uncl' — stable, arbitrary 32-bit key
const LEADER_RETRY_MS = 15_000;

async function tryAcquirePollerLock(): Promise<boolean> {
  const s = botState();
  if (s.leaderClient) return true; // already the leader
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [POLLER_LOCK_KEY],
    );
    if (rows[0]?.locked) {
      // Hold the connection — and thus the lock — for our lifetime.
      s.leaderClient = client;
      // If this connection drops, Postgres releases the advisory lock with it, so
      // we must stop polling and re-campaign — otherwise a standby takes the lock
      // and we'd double-poll the same token. (pg emits 'error' on backend/socket
      // failure.) Listen once; relinquish is idempotent.
      client.on("error", (err) => {
        log.warn("telegram poll-leader connection lost — relinquishing", {
          error: err instanceof Error ? err.message : String(err),
        });
        void relinquishLeadership();
      });
      return true;
    }
  } catch (e) {
    log.error("telegram poller lock check failed", { error: e instanceof Error ? e.message : String(e) });
  }
  client.release();
  return false;
}

/** Give up poll leadership after losing the lock connection, then re-campaign. */
async function relinquishLeadership(): Promise<void> {
  const s = botState();
  if (!s.leaderClient && !s.polling) return; // already relinquished
  // The lock is already gone with the dead connection — drop the handle without
  // release() (the client is broken; the pool reaps it) and stop polling so we
  // don't keep getUpdates running without the lock alongside the new leader.
  s.leaderClient = null;
  if (s.leaderTimer) { clearInterval(s.leaderTimer); s.leaderTimer = null; }
  const bot = s.bot;
  s.polling = false;
  if (bot) {
    try { await bot.stop(); } catch (e) {
      log.error("telegram stop on relinquish failed", { error: e instanceof Error ? e.message : String(e) });
    }
  }
  // Re-enter the campaign: reacquire the lock (likely, if we were just blipped) or
  // stand by under whoever took over.
  await startBot();
}

function releasePollerLock(): void {
  const s = botState();
  if (s.leaderTimer) {
    clearInterval(s.leaderTimer);
    s.leaderTimer = null;
  }
  if (s.leaderClient) {
    // Destroy the connection rather than return it to the pool: the advisory lock
    // is held by the SESSION, so only ending it lets a standby take over the poll.
    s.leaderClient.release(true);
    s.leaderClient = null;
  }
}

export async function startBot(): Promise<void> {
  const s = botState();
  if (s.polling || s.leaderTimer) return; // already polling, or already campaigning
  const bot = await getBot();
  if (!bot) return;

  // Stand by and keep campaigning so we take over when the current leader dies.
  const campaign = () => {
    s.leaderTimer = setInterval(() => {
      void (async () => {
        if (s.polling) return;
        if (await tryAcquirePollerLock()) {
          if (s.leaderTimer) {
            clearInterval(s.leaderTimer);
            s.leaderTimer = null;
          }
          await beginPolling();
        }
      })();
    }, LEADER_RETRY_MS);
  };

  const beginPolling = async () => {
    if (s.polling) return;
    s.polling = true;
    // Drop any previously-registered webhook so getUpdates won't 409.
    await bot.api.deleteWebhook().catch(() => {});
    // Publish the "/" command menu (English default scope). Best-effort: a hiccup
    // here must not stop polling.
    await bot.api.setMyCommands(BOT_COMMANDS).catch(() => {});
    // bot.start() resolves only when the bot stops, so never await it here.
    void bot.start({
      onStart: (info) => {
        log.info("telegram polling started", { username: info.username });
        // Cache the bot's @username (public, not a secret) so the web UI can build
        // the one-tap link deep link without an admin-only token read. Also
        // backfills installs whose token was saved before this field existed.
        void setSetting("telegram_bot_username", info.username, false);
      },
    }).catch((e: unknown) => {
      // grammY rejects on a revoked token (401), another poller (409) or a failed
      // getMe. Left unhandled, this instance would keep the lock with nothing
      // polling. Hand the lock back and re-campaign on the LEADER_RETRY_MS cadence —
      // not at once, or a permanently bad token would spin. Skipped when a stop or
      // relinquish already took this bot down.
      if (s.bot !== bot || !s.polling) return;
      log.error("telegram polling failed — releasing poll leadership", { error: e instanceof Error ? e.message : String(e) });
      s.polling = false;
      releasePollerLock();
      campaign();
    });
  };

  // Become the single poll leader if we can; otherwise stand by and keep
  // campaigning so we take over when the current leader dies.
  if (await tryAcquirePollerLock()) {
    await beginPolling();
    return;
  }
  log.info("telegram poller standing by — another instance holds the poll lock");
  campaign();
}

/** Stop polling and drop the singleton (so a new token takes effect). */
export async function stopBot(): Promise<void> {
  const s = botState();
  const bot = s.bot;
  const token = s.token;
  // Clear the singleton up front so a concurrent startBot() can't observe the
  // old instance, then stop the previous poller. Crucially we do NOT swallow a
  // stop() failure silently: if it throws, the old getUpdates loop keeps running
  // and would answer on the OLD token alongside the new bot — exactly the
  // "previous bot still works after switching" bug. Surface it loudly.
  s.bot = null;
  // Drop any in-flight build too, so a getBot() racing this stop can't resolve
  // afterwards and reinstate the old bot.
  s.botPromise = null;
  s.polling = false;
  if (bot) {
    try {
      await bot.stop();
      log.info("telegram polling stopped");
    } catch (e) {
      log.error("telegram bot.stop() failed — the old poller may still be running", {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  // Nothing is polling any more, so no new piece can arrive: flush what is still
  // buffered. Both buffers live in memory only, so returning without this leaves
  // an already-received message with no task, no reply and no error — the user's
  // text simply disappears across a restart. Done AFTER stop() but BEFORE the
  // token is dropped: the flush ingests, and ingesting a file needs the token to
  // download it.
  //
  // Albums first, and only then the burst collector: a media group waits out its
  // own 1.5s debounce BEFORE it reaches the collector, so draining the collector
  // alone would still drop an album Telegram had already delivered. Flushing it
  // the way its timer does also keeps the caption typed right after it in the
  // same turn.
  for (const groupId of [...albums.keys()]) flushAlbum(groupId);
  await bursts.drainAll().catch((e) => log.error("telegram burst drain on stop failed", { err: String(e) }));
  // Poll leadership goes LAST, after everything buffered has been ingested.
  // Released first (as it was), a standby takes over immediately and can serve
  // this user's `/new` while we are still flushing — `/new` re-pins the active
  // chat, so our buffered text would land in the chat they just left instead of
  // the one they typed it in. The cost is the handover waiting out the drain
  // (normally well under a second); nothing is lost meanwhile, since unpolled
  // updates simply queue on Telegram's side.
  releasePollerLock();
  // Only if nobody rebuilt the bot behind us while we stopped and drained
  // (restartBot's startBot, a racing getBot) — clearing then would wipe a live
  // token and break file downloads until the next rebuild.
  if (s.token === token) s.token = "";
}

/** Apply a newly-saved token: fully stop the old bot, then start a fresh one. */
export async function restartBot(): Promise<void> {
  await stopBot();
  await startBot();
}

/**
 * Bind a Telegram account to the platform user that owns `code`. Shared by the
 * `/link CODE` command and the `t.me/<bot>?start=CODE` deep link (delivered as
 * `/start CODE`), so one-tap and manual linking run identical, throttled logic.
 */
async function linkAccount(ctx: Context, code: string): Promise<void> {
  // Throttle guessing attempts per Telegram user (defense-in-depth on top of
  // the large code space).
  if (!take(`tglink:${ctx.from!.id}`, 5).ok) {
    await reply(ctx, "tooManyAttempts");
    return;
  }

  const [lc] = await db.select().from(linkCodes).where(eq(linkCodes.code, code)).limit(1);
  if (!lc || lc.expiresAt < new Date()) {
    if (lc) await db.delete(linkCodes).where(eq(linkCodes.code, code));
    await reply(ctx, "invalidCode", { button: openAppButton() });
    return;
  }

  // The status check and every write share one transaction that holds the owner row
  // FOR SHARE: a suspension (an UPDATE of that row) either commits before the check
  // and is seen by it, or waits for this commit, so a code minted before the account
  // was suspended can never leave a Telegram sign-in on it.
  const linked = await db.transaction(async (tx) => {
    const [owner] = await tx.select({ status: users.status }).from(users).where(eq(users.id, lc.userId)).for("share").limit(1);
    if (owner?.status !== "active") return false;

    // This Telegram id may already be linked (re-running /link). The unique
    // constraint on telegram_user_id would otherwise throw with no reply —
    // re-point the existing link to the new account instead.
    const [existing] = await tx.select({ id: telegramLinks.id }).from(telegramLinks).where(eq(telegramLinks.telegramUserId, ctx.from!.id)).limit(1);
    if (existing) {
      await tx
        .update(telegramLinks)
        .set({ userId: lc.userId, telegramUsername: ctx.from?.username || null, activeChatId: null })
        .where(eq(telegramLinks.id, existing.id));
    } else {
      await tx.insert(telegramLinks).values({
        id: nanoid(),
        userId: lc.userId,
        telegramUserId: ctx.from!.id,
        telegramUsername: ctx.from?.username || null,
      });
    }
    // One Telegram account per platform user: if they just linked from a new
    // account (e.g. switching phones), drop any previous account so replies don't
    // start arriving from two identities into the same profile.
    await tx
      .delete(telegramLinks)
      .where(and(eq(telegramLinks.userId, lc.userId), ne(telegramLinks.telegramUserId, ctx.from!.id)));
    // Mirror the binding into better-auth's account table so a later "Sign in with
    // Telegram" (OIDC) resolves to THIS user instead of minting a duplicate — the
    // two linking systems must agree on who owns a Telegram id. Account id is the
    // numeric Telegram id (what the OIDC id_token returns).
    await upsertTelegramAccountRow(tx, lc.userId, ctx.from!.id);
    await tx.delete(linkCodes).where(eq(linkCodes.code, code));
    return true;
  });
  if (!linked) {
    await reply(ctx, "accountNotActive");
    return;
  }
  await reply(ctx, "linked", { button: openChatButton() });
}

/**
 * Ensure a better-auth account row exists binding `telegramUserId` to `userId`,
 * and that no stale row binds that Telegram id to a different user. Tokenless —
 * better-auth fills tokens on the next OIDC sign-in; it only needs the
 * provider+accountId→user mapping to avoid creating a duplicate user.
 */
async function upsertTelegramAccountRow(tx: Pick<typeof db, "select" | "insert" | "delete">, userId: string, telegramUserId: number): Promise<void> {
  const accountId = String(telegramUserId);
  // Re-point any existing telegram account for this id (it may belong to a stale
  // duplicate); then guarantee one exists for this user.
  await tx
    .delete(accounts)
    .where(and(eq(accounts.providerId, "telegram"), eq(accounts.accountId, accountId), ne(accounts.userId, userId)));
  const [mine] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.providerId, "telegram"), eq(accounts.accountId, accountId), eq(accounts.userId, userId)))
    .limit(1);
  if (!mine) {
    await tx.insert(accounts).values({
      id: nanoid(),
      accountId,
      providerId: "telegram",
      userId,
    });
  }
}

/** The link for a Telegram user, carrying its account's status and role so the
 *  gates below need no second lookup. */
async function findLink(telegramUserId: number) {
  const [link] = await db
    .select({ ...getTableColumns(telegramLinks), status: users.status, role: users.role })
    .from(telegramLinks)
    .innerJoin(users, eq(users.id, telegramLinks.userId))
    .where(eq(telegramLinks.telegramUserId, telegramUserId))
    .limit(1);
  return link || null;
}

/**
 * Resolve the platform user behind an incoming update, auto-provisioning a
 * brand-new account on first contact when registration policy allows. Returns a
 * usable link ONLY for an ACTIVE user; for every other case it sends the right
 * reply and returns null, so callers collapse to `if (!link) return`.
 *
 * Cases handled here:
 *  - already linked & active   → returns the link (the common path)
 *  - not a private DM / a bot  → no provisioning; points to the web sign-in
 *  - registration closed       → refusal
 *  - setup not finished        → refusal, points admin to the app
 *  - id's reserved address is bound to another account → refusal, asks for the admin
 *  - pending / rejected        → the lifecycle reply (never reaches the engine)
 */
async function ensureUser(ctx: Context): Promise<Awaited<ReturnType<typeof findLink>> | null> {
  const tgId = ctx.from!.id;
  let link = await findLink(tgId);
  let status: string | undefined;
  if (link) {
    status = link.status;
  } else {
    // Only ever auto-create from a real person's private chat — never a group
    // member or another bot. Elsewhere, fall back to the web sign-in path.
    if (ctx.chat?.type !== "private" || ctx.from?.is_bot) {
      await reply(ctx, "notLinked", { button: openAppButton() });
      return null;
    }
    const name = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || null;
    const outcome = await provisionTelegramUser(tgId, { name, username: ctx.from?.username || null });
    if ("refused" in outcome) {
      // A Record, so a fourth refusal cannot fall into another one's reply. A conflict
      // says nothing about the other account — only that this one cannot be connected.
      const refusal: Record<typeof outcome.refused, () => Promise<void>> = {
        closed: () => reply(ctx, "registrationClosed"),
        conflict: () => reply(ctx, "accountConflict"),
        setup_incomplete: () => reply(ctx, "setupIncomplete", { button: openAppButton() }),
      };
      await refusal[outcome.refused]();
      return null;
    }
    status = outcome.status;
    link = await findLink(tgId);
  }
  if (status !== "active") {
    if (status === "pending") {
      await reply(ctx, "pendingApproval", { button: { label: "openApp", url: `${getPublicUrl()}/pending` } });
    } else {
      await reply(ctx, "accountNotActive");
    }
    return null;
  }
  return link;
}
