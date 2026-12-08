import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import en from "../../../messages/en.json";
import uk from "../../../messages/uk.json";
import { SETTINGS_DIRECTORY } from "../settings-directory";

/**
 * The settings search is a hand-declared index, so its failure mode is silent
 * rot: a renamed message key renders a raw `settings.foo.bar` string in the
 * result list, and a moved page produces a link to a 404. Neither shows up in
 * types, lint, or any page test — so it gets checked here instead.
 */
const lookup = (catalog: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], catalog);

describe("settings directory", () => {
  it("points every entry at a page that exists", () => {
    const missing = SETTINGS_DIRECTORY.filter((e) => {
      // An entry can carry a row anchor (#id) or a tab (?tab=…) — both merged pages
      // are reached that way — so strip either before looking for the file.
      const route = e.href.split(/[#?]/)[0].replace(/^\/settings\/?/, "");
      const dir = route ? `src/app/(dashboard)/settings/${route}` : "src/app/(dashboard)/settings";
      return !existsSync(`${dir}/page.tsx`);
    });
    expect(missing.map((m) => m.href)).toEqual([]);
  });

  it("resolves every label, page and keyword key in both locales", () => {
    const broken: string[] = [];
    for (const entry of SETTINGS_DIRECTORY) {
      for (const key of [entry.label, entry.page, entry.keywordsKey].filter(Boolean) as string[]) {
        for (const [name, catalog] of [["en", en], ["uk", uk]] as const) {
          if (typeof lookup(catalog, key) !== "string") broken.push(`${name}: ${key}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it("points every row anchor at an id that the target page really renders", () => {
    // The half of an href after `#` was unverified, so the guard above was green by
    // luck: renaming `id="host-folders"` on the page passes types, lint and the
    // file-exists check, and only shows up as a search result that lands nowhere.
    const broken: string[] = [];
    for (const entry of SETTINGS_DIRECTORY) {
      const [path, anchor] = entry.href.split("#");
      if (!anchor) continue;
      const route = path.replace(/^\/settings\/?/, "");
      const dir = route ? `src/app/(dashboard)/settings/${route}` : "src/app/(dashboard)/settings";
      // Tabs live in sibling files, so a row can be rendered by any of them.
      const sources = readdirSync(dir)
        .filter((f) => f.endsWith(".tsx"))
        .map((f) => readFileSync(`${dir}/${f}`, "utf8"));
      if (!sources.some((src) => src.includes(`id="${anchor}"`))) broken.push(entry.href);
    }
    expect(broken).toEqual([]);
  });

  it("has no duplicate entries", () => {
    // Two rows pointing at the same anchor means the same result appears twice,
    // which reads as a bug in the search rather than a duplicated declaration.
    const ids = SETTINGS_DIRECTORY.map((e) => `${e.href}|${e.label}`);
    expect(ids.length).toBe(new Set(ids).size);
  });
});
