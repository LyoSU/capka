/** A link written the way a person would recognise it: no scheme, no `www.`, no
 *  trailing slash, case folded, percent-escapes read as the characters they are. */
function plain(s: string): string {
  let v = s.trim();
  try {
    v = decodeURI(v);
  } catch {
    /* a lone `%` reads as itself */
  }
  return v.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
}

/**
 * Whether a link in a reply opens only after the person has seen where it goes. It
 * opens straight away only when its visible text IS its address (the whole URL, or
 * just the host) and that address looks like what it is: http(s), no user name or
 * password in front of the host (`https://bank.com@evil.io`), no punycode host — a
 * name in another script, or mixed scripts, arrives as `xn--` and may imitate a
 * familiar one. Anything else, including text that names a different address,
 * asks first.
 */
export function linkNeedsConfirm(href: string, text: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return true;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  if (url.username || url.password) return true;
  if (url.hostname.split(".").some((label) => label.startsWith("xn--"))) return true;
  const shown = plain(text);
  return !shown || ![plain(href), plain(url.href), plain(url.host)].includes(shown);
}
