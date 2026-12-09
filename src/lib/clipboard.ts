/**
 * Copy text to the clipboard, including where the async Clipboard API isn't there.
 *
 * `navigator.clipboard` is gated on a SECURE context, and Capka is routinely
 * self-hosted at a bare `http://<ip>:3000` — no TLS, no localhost exemption. On
 * those deployments the API is absent entirely, so every copy button (share link,
 * reply text, master key, Telegram link code) silently did nothing. The legacy
 * `execCommand("copy")` path still works there, as long as it runs inside the
 * user's click handler — so this must be called directly from an event handler,
 * not after an `await` that yields the user-activation.
 *
 * `html`: a second flavour, so a paste into Word or Outlook keeps tables, lists and
 * emphasis while a plain field still gets `text`. Written as a `ClipboardItem` whose
 * values are promises (the write is started inside the click, which is what keeps it
 * user-activated in Safari); without one, a `copy` listener puts both flavours on the
 * legacy path's own copy event.
 *
 * Returns whether the text made it, so the caller can show "Copied" honestly
 * instead of assuming success.
 */
export async function copyToClipboard(text: string, html?: string): Promise<boolean> {
  try {
    if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": Promise.resolve(new Blob([text], { type: "text/plain" })),
        "text/html": Promise.resolve(new Blob([html], { type: "text/html" })),
      })]);
      return true;
    }
    if (!html && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Present but refused (permission policy, or a cross-origin iframe) — the
    // legacy path below is often still allowed, so fall through rather than fail.
  }

  const ta = document.createElement("textarea");
  const both = (e: ClipboardEvent) => {
    if (!html || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", text);
    e.clipboardData.setData("text/html", html);
    e.preventDefault();
  };
  try {
    ta.value = text;
    // readonly keeps the mobile keyboard from opening; the off-screen 1px box
    // keeps the page from scrolling to a textarea the user never sees.
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.width = "1px";
    ta.style.height = "1px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    document.addEventListener("copy", both);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", both);
    // In `finally` so a throw mid-way can't leak the scratch node into the page.
    // Guarded: a throw HERE would replace the value the `try` already returned.
    try {
      document.body.removeChild(ta);
    } catch {
      /* never appended */
    }
  }
}

/** Attributes a pasted copy keeps; everything else (classes, styles, data-*) is the
 *  app's own and means nothing in a document. */
const KEEP = new Set(["href", "src", "alt", "colspan", "rowspan", "start"]);

/**
 * Rendered reply parts as a document would hold them: `html` without the app's
 * controls (buttons, icons, hidden helpers) or attributes, and `text` as the same
 * content reads — words, not Markdown marks; table cells tab-separated (a paste into a
 * sheet lands in cells), list items with their bullet or number. A workspace file chip
 * is its file name.
 */
export function richCopy(nodes: Element[]): { html: string; text: string } {
  const box = document.createElement("div");
  for (const n of nodes) box.append(n.cloneNode(true));
  // Code keeps its lines as they read: the highlighter's line breaks are its styling.
  const code = nodes.flatMap((n) => [...n.querySelectorAll("pre")]);
  box.querySelectorAll("pre").forEach((pre, i) => { pre.textContent = code[i]?.innerText.replace(/\n{3,}/g, "\n\n") ?? pre.textContent; });
  box.querySelectorAll("[data-workspace-file]").forEach((b) => b.replaceWith(b.textContent ?? ""));
  box.querySelectorAll("button, input, [aria-hidden='true'], [data-streamdown='code-block-header']").forEach((n) => n.remove());
  box.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) if (!KEEP.has(a.name)) el.removeAttribute(a.name);
  });
  // A bare span (each streamed word wears one) says nothing: its words stay, it goes.
  box.querySelectorAll("span").forEach((s) => s.replaceWith(...s.childNodes));
  // Word draws a table without borders unless the cells carry their own.
  box.querySelectorAll("table").forEach((t) => { t.style.borderCollapse = "collapse"; });
  box.querySelectorAll("th, td").forEach((c) => { (c as HTMLElement).style.cssText = "border:1px solid #999;padding:4px 8px"; });
  const html = box.innerHTML;
  // A blank line after a table and before a heading, so what follows a table does not
  // read as a row and a heading does not run on from a list.
  box.querySelectorAll("table").forEach((t) => t.after(document.createElement("p")));
  box.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((h) => h.before(document.createElement("p")));
  // `innerText` only lays text out (tabs between cells, breaks between blocks) for a
  // rendered node, so the box is laid out off-screen for the one read.
  box.querySelectorAll("li").forEach((li) => {
    const list = li.parentElement;
    li.prepend(list?.tagName === "OL" ? `${(Number(list.getAttribute("start")) || 1) + [...list.children].indexOf(li)}. ` : "• ");
  });
  box.style.cssText = "position:fixed;left:-10000px;top:0;width:800px";
  document.body.append(box);
  const text = box.innerText.replace(/\n{3,}/g, "\n\n").trim();
  box.remove();
  return { html, text };
}
