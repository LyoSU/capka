/**
 * The HTML file preview's document, with a network policy in front of it.
 *
 * The file is the agent's output, and the agent may have been steered by a page
 * it scraped. In the preview its scripts run in the reader's browser — inside the
 * office network, where intranet hosts the server cannot see are one `fetch`
 * away. So scripts, styles, images and fonts may still come from a CDN (agent
 * dashboards draw their charts that way), but nothing may connect back, submit a
 * form, or frame another page.
 *
 * The policy goes before any of the file's own bytes: a script above it would run
 * unrestricted. Only a leading doctype stays ahead of it, because anything before
 * the doctype throws the page into quirks mode, and a doctype cannot run. A
 * `<meta>` policy in the file itself can only narrow this one further — a
 * browser enforces every policy it is given.
 */
export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: blob: https:",
  "font-src data: https:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");

export function previewSrcDoc(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
  const body = html.replace(/^﻿/, "");
  const doctype = /^\s*<!doctype[^>]*>/i.exec(body)?.[0] ?? "";
  return doctype + meta + body.slice(doctype.length);
}
