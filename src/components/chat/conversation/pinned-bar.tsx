"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Pin as PinIcon, PinOff } from "lucide-react";
import { toast } from "sonner";
import { IconButton } from "@/components/ui/button";
import { PIN_LIMIT, pinSnippet, type Pin } from "@/lib/chat/pin-snippet";

/**
 * The pinned messages of the shown branch, oldest first. Read again whenever the rows
 * on screen change (a turn, a version switch, earlier history), so a pin whose row went
 * off the branch leaves the bar. `order` is the loaded rows' ids, oldest first: a pin
 * set here lands among the others by it until the server's answer replaces the guess.
 */
export function usePins(chatId: string, order: string[]) {
  const t = useTranslations("conversation.pins");
  const tHook = useTranslations("chat.hook");
  const [pins, setPins] = useState<Pin[] | null>(null);
  const key = order.join(",");
  // Read at the moment of a press, so the callback (handed to every row) stays the same.
  const orderRef = useRef(order);
  orderRef.current = order;
  useEffect(() => {
    let live = true;
    fetch(`/api/chats/${chatId}/pins`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { pins: Pin[] } | null) => { if (live && d) setPins(d.pins); })
      .catch(() => {});
    return () => { live = false; };
  }, [chatId, key]);

  const toggle = useCallback((m: { id: string; text: string; files?: { name: string }[] }, pinned: boolean) => {
    let before: Pin[] | null = null;
    setPins((cur) => {
      before = cur;
      const rest = (cur ?? []).filter((p) => p.id !== m.id);
      if (!pinned) return rest;
      const at = (id: string) => orderRef.current.indexOf(id);
      return [...rest, { id: m.id, ...pinSnippet(m.text, m.files, [tHook("processFiles")]) }].sort((a, b) => at(a.id) - at(b.id));
    });
    fetch(`/api/chats/${chatId}/pins`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: m.id, pinned }),
    })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.code ?? String(r.status));
        setPins(d.pins);
      })
      .catch((e: Error) => {
        setPins(before);
        toast(e.message === "PIN_LIMIT" ? t("limit", { count: PIN_LIMIT }) : pinned ? t("pinFailed") : t("unpinFailed"));
      });
  }, [chatId, t, tHook]);

  return { pins, toggle };
}

/** The pin shown (the remembered one while still pinned, else the newest) and the one a
 *  press moves on to: the one pinned before it, round from the oldest to the newest. */
export function pinAt(pins: Pin[], shown: string | null) {
  const found = pins.findIndex((p) => p.id === shown);
  const i = found === -1 ? pins.length - 1 : found;
  return { i, next: pins[(i - 1 + pins.length) % pins.length].id };
}

/**
 * The bar under the header (Telegram's pinned-message bar, in Capka's glass): one line
 * with the shown pin's words. A press jumps to it and then shows the one pinned before
 * it, round to the newest again; "2 з 5" says where in the list it is. Unpin is beside
 * it, so a pin is never stuck without a hunt for its message.
 */
export function PinnedBar({ pins, onJump, onUnpin }: { pins: Pin[]; onJump: (id: string) => void; onUnpin: (id: string) => void }) {
  const t = useTranslations("conversation.pins");
  const [shown, setShown] = useState<string | null>(null);
  if (!pins.length) return null;
  const { i, next } = pinAt(pins, shown);
  const pin = pins[i];
  const label = pin.text || t(pin.kind ?? "message");
  const many = pins.length > 1;
  return (
    <div className="glass pointer-events-auto mx-auto flex h-control w-full min-w-0 max-w-3xl items-center rounded-full lg:max-w-4xl">
      <button
        type="button"
        className="press flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-full pl-4 pr-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2"
        aria-label={many ? t("goMany", { snippet: label, index: i + 1, count: pins.length }) : t("go", { snippet: label })}
        onClick={() => {
          onJump(pin.id);
          setShown(next);
        }}
      >
        <PinIcon aria-hidden className="size-4 shrink-0 text-muted-glass" />
        <span className={`min-w-0 flex-1 truncate text-meta ${pin.text ? "text-foreground" : "text-muted-foreground"}`}>{label}</span>
        {many && <span aria-hidden className="shrink-0 text-caption tabular-nums text-muted-foreground">{t("position", { index: i + 1, count: pins.length })}</span>}
      </button>
      <IconButton label={t("unpin")} onClick={() => onUnpin(pin.id)}>
        <PinOff className="size-4" />
      </IconButton>
    </div>
  );
}
