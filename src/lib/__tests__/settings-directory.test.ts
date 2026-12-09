import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import en from "../../../messages/en.json";
import uk from "../../../messages/uk.json";
import { SETTINGS_DIRECTORY } from "../settings-directory";
import { ADMIN, PERSONAL } from "@/components/settings/sections";

/**
 * The settings search is a hand-declared index, so its failure mode is silent
 * rot: a renamed message key renders a raw `settings.foo.bar` string in the
 * result list, and a moved page produces a link to a 404. Neither shows up in
 * types, lint, or any page test — so it gets checked here instead.
 */
const lookup = (catalog: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], catalog);

/** The section file an href lands on: `/settings[/x]` is a personal sheet section,
 *  `/admin[/x]` an admin window section (sections.ts is the map). */
function sectionFile(href: string): string | null {
  const [, root, slug] = href.split(/[#?]/)[0].split("/");
  if (root === "settings") return PERSONAL.includes((slug ?? "general") as never) ? `src/components/settings/personal/${slug ?? "general"}.tsx` : null;
  if (root === "admin") return ADMIN.includes((slug ?? "overview") as never) ? `src/components/settings/admin/${slug ?? "overview"}.tsx` : null;
  return null;
}

/** The section's source plus the settings modules it imports, two levels deep — a
 *  row can be rendered by a part the section is built from. */
function sectionSources(file: string, depth = 2): string[] {
  const src = readFileSync(file, "utf8");
  if (depth === 0) return [src];
  const deps = [...src.matchAll(/from "(@\/components\/settings\/[^"]+|\.{1,2}\/[^"]+)"/g)]
    .map(([, spec]) => (spec.startsWith("@/") ? spec.replace("@/", "src/") : join(dirname(file), spec)))
    .flatMap((base) => [`${base}.tsx`, `${base}.ts`])
    .filter((f) => existsSync(f));
  return [src, ...deps.flatMap((f) => sectionSources(f, depth - 1))];
}

describe("settings directory", () => {
  it("points every entry at a section that exists", () => {
    const missing = SETTINGS_DIRECTORY.filter((e) => {
      const file = sectionFile(e.href);
      return !file || !existsSync(file);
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

  it("points every row anchor at an id that the target section really renders", () => {
    // The half of an href after `#` was unverified, so the guard above was green by
    // luck: renaming `id="host-folders"` passes types, lint and the file-exists
    // check, and only shows up as a search result that lands nowhere.
    const broken: string[] = [];
    for (const entry of SETTINGS_DIRECTORY) {
      const anchor = entry.href.split("#")[1];
      const file = sectionFile(entry.href);
      if (!anchor || !file) continue;
      if (!sectionSources(file).some((src) => src.includes(`id="${anchor}"`))) broken.push(entry.href);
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
