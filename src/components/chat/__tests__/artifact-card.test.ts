import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { artifactSubtitleKey } from "../artifact-card";
import { previewKind } from "@/lib/file-kinds";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const card = read("../artifact-card.tsx");
const message = read("../message.tsx");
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

describe("tier one is cards, tier two keeps its tiles", () => {
  it("WorkspaceLinks renders ArtifactCards, not SandboxFileTile", () => {
    const links = block(message, "WorkspaceLinks");
    expect(links).toContain("<ArtifactCards");
    expect(links).not.toContain("SandboxFileTile");
    expect(links).toContain("downloadAll");
  });

  it("AlsoChanged still renders tiles", () => {
    expect(block(message, "AlsoChanged")).toContain("<SandboxFileTile");
  });

  it("a file the probe reports gone gets no card", () => {
    expect(block(message, "WorkspaceLinks")).toMatch(/r === "gone"/);
    expect(card).toMatch(/if \(status === "gone"\) return null;/);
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
    expect(block(message, "WorkspaceLinks")).toMatch(/\.filter\(\(p\) => previewKind\(p\.split\("\/"\)\.pop\(\) \|\| p\) !== null\)/);
    expect(card).toContain("open(at >= 0 ? viewable : [file], Math.max(at, 0))");
  });

  it("prewarms a project's file by its project, and focuses the first card \"N more\" reveals", () => {
    expect(card).toContain("file.projectId ? `projectId=");
    expect(card).toMatch(/querySelector<HTMLElement>\("\[role=listitem\] button"\)\?\.focus\(\)/);
  });
});
