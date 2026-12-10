import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { artifactSubtitleKey } from "../artifact-card";
import { previewKind } from "@/lib/file-kinds";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const card = read("../artifact-card.tsx");
const files = read("../files/reply-files.tsx");
const block = (src: string, name: string) => src.slice(src.indexOf(`function ${name}(`), src.indexOf("\n}\n", src.indexOf(`function ${name}(`)));

describe("artifactSubtitleKey — the format a card names", () => {
  it.each([
    ["Звіт за листопад.docx", "word"],
    ["продажі.xlsx", "excel"],
    ["old.xls", "excel"],
    ["дані.csv", "csv"],
    ["звіт.md", "text"],
    ["notes.txt", "text"],
    ["dash.html", "web"],
    ["chart.png", "image"],
    ["deck.pptx", "powerpoint"],
    ["звіт.pdf", "pdf"],
  ])("%s → %s", (name, key) => expect(artifactSubtitleKey(name)).toBe(key));

  it("leaves the kind alone for formats it does not name", () => {
    expect(artifactSubtitleKey("main.py")).toBeNull();
    expect(artifactSubtitleKey("bundle.zip")).toBeNull();
  });
});

describe("a reply's files are one card", () => {
  it("a reply's files are one card (or one per single file), not tiles", () => {
    const links = block(files, "ReplyFiles");
    expect(links).toContain("<FilesCard");
    expect(links).toContain("<ArtifactCard");
    expect(links).not.toContain("SandboxFileTile");
    expect(links).toContain("downloadAll");
  });

  it("card and count are one list: no second tier beside it", () => {
    expect(files).not.toContain("AlsoChanged");
    expect(block(files, "ReplyFiles")).toContain('tw("count", { count: paths.length })');
  });

  it("several files: four names, then \"more\" for the rest", () => {
    const fc = block(card, "FilesCard");
    expect(fc).toContain("paths.slice(0, 4)");
    expect(fc).toContain("paths.length - 4");
  });

  it("a file the probe reports gone keeps its place as a calm line, asked once", () => {
    expect(block(card, "ArtifactCard")).toContain("if (a.gone) return <GoneFile");
    expect(block(card, "ArtifactRow")).toContain("if (a.gone)");
    expect(card).toContain('t("goneShort")');
  });

  it("prewarms only office documents, and only once the turn is final", () => {
    expect(card).toMatch(/const office = previewKind\(file\.name\) === "office";/);
    expect(card).toMatch(/if \(live \|\| status !== "ok" \|\| !office/);
    expect(card).toContain("takeThumbSlot");
  });

  it("reads the dock without registering as its host", () => {
    expect(card).toContain("usePreviewDock()");
    expect(card).toContain('aria-current={a.beside ? "true" : undefined}');
  });

  it("every card in a reply pages through the same set: documents and tables as well as text", () => {
    for (const name of ["звіт.docx", "продажі.xlsx", "звіт.md", "deck.pptx", "дані.csv"]) expect(previewKind(name)).not.toBeNull();
    expect(files).toMatch(/paths\.filter\(\(p\) => previewKind\(nameOf\(p\)\) !== null\)/);
    expect(card).toContain("open(at >= 0 ? viewable : [file], Math.max(at, 0))");
  });

  it("prewarms a project's file by its project, and focuses the first card \"N more\" reveals", () => {
    expect(card).toContain("file.projectId ? `projectId=");
    expect(card).toMatch(/querySelectorAll<HTMLElement>\("\[role=listitem\] button"\)\[4\]\?\.focus\(\)/);
  });
});
