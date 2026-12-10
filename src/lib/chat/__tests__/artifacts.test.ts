import { describe, it, expect } from "vitest";
import {
  extractWorkspacePaths,
  replyFiles,
  workspaceRelFromHref,
  freshWorkspacePathRe,
  SAFE_WORKSPACE_PATH_RE,
} from "../artifacts";

describe("extractWorkspacePaths", () => {
  it("captures file names in any script, not just Latin and Cyrillic", () => {
    const text = "写好了 /workspace/季度报告.docx，另见 /workspace/υπολογισμός.xlsx";
    expect(extractWorkspacePaths(text)).toEqual(["季度报告.docx", "υπολογισμός.xlsx"]);
  });

  it("captures a non-Latin name inside a nested directory", () => {
    expect(extractWorkspacePaths("see /workspace/合同/审核 意见.pdf")).toEqual(["合同/审核 意见.pdf"]);
  });

  it("captures referenced workspace files in first-seen order, deduped", () => {
    const text = "Saved to /workspace/report.pdf and /workspace/sub/dir/data.csv. Again /workspace/report.pdf.";
    expect(extractWorkspacePaths(text)).toEqual(["report.pdf", "sub/dir/data.csv"]);
  });

  it("rejects path traversal so a model reply can't escape the workspace", () => {
    const text = [
      "/workspace/../../etc/passwd.txt",
      "/workspace/sub/../../secret.env",
      "/workspace/ok.txt",
    ].join("\n");
    expect(extractWorkspacePaths(text)).toEqual(["ok.txt"]);
  });

  it("drops bare-dot segments too", () => {
    expect(extractWorkspacePaths("/workspace/./hidden.txt")).toEqual([]);
  });

  // captureResult tells the model where its overflowed output was parked, and
  // models routinely repeat that sentence — which used to mint a tile for our own
  // recovery log while the real result sat unmentioned.
  it("drops Capka's own scratch dir, however the model phrases it", () => {
    const text = [
      "Done, the report is in /workspace/Report Q3.xlsx.",
      "Full output (412 KB) is saved at /workspace/.capka/output/1787483216992635450-124.log",
      "job log: /workspace/.capka/jobs/ab12/log.txt",
      // A chat moved into a project brings its own under a subfolder.
      "moved: /workspace/old-chat/.capka/output/9-1.log",
    ].join("\n");
    expect(extractWorkspacePaths(text)).toEqual(["Report Q3.xlsx"]);
  });

  // The rule is "our directory", not "anything dotted": a dotted folder that
  // isn't ours still holds the user's own results.
  // (A bare `/workspace/.gitignore` never reached this tier anyway — the pattern
  // needs a name before the extension — which is exactly why the fold below,
  // where it DOES appear, has its own case.)
  it("keeps a dotted path that is not Capka's", () => {
    expect(extractWorkspacePaths("updated /workspace/.config/settings.json")).toEqual([".config/settings.json"]);
  });
});

describe("freshWorkspacePathRe", () => {
  it("returns an independent matcher, so one caller's scan can't skip another's", () => {
    const a = freshWorkspacePathRe();
    expect(a.exec("/workspace/a.txt")).not.toBeNull();
    // A shared global regex would resume from lastIndex here and miss the match.
    expect(freshWorkspacePathRe().exec("/workspace/a.txt")).not.toBeNull();
  });

  it("keeps the unicode flag, so a clone still matches non-Latin names", () => {
    expect(freshWorkspacePathRe().exec("/workspace/报告.pdf")?.[1]).toBe("报告.pdf");
  });
});

describe("SAFE_WORKSPACE_PATH_RE", () => {
  it("accepts a non-Latin workspace-relative path", () => {
    expect(SAFE_WORKSPACE_PATH_RE.test("合同/审核 意见.pdf")).toBe(true);
    expect(SAFE_WORKSPACE_PATH_RE.test("报告 (1).xlsx")).toBe(true);
  });

  it("rejects shell metacharacters that must never reach the archive command", () => {
    for (const bad of ["a;rm -rf /", "a'b.txt", "a$(id).txt", "a`id`.txt", "a|b.txt", "a\nb.txt", "a&b.txt"]) {
      expect(SAFE_WORKSPACE_PATH_RE.test(bad)).toBe(false);
    }
  });
});

describe("workspaceRelFromHref", () => {
  it("decodes percent-encoded (Cyrillic) names so the chip reads correctly", () => {
    const href = "/workspace/" + encodeURIComponent("KNESS_产品审核.docx");
    expect(workspaceRelFromHref(href)).toBe("KNESS_产品审核.docx");
  });

  it("returns a plain relative path unchanged", () => {
    expect(workspaceRelFromHref("/workspace/sub/report.pdf")).toBe("sub/report.pdf");
  });

  it("rejects non-workspace hrefs", () => {
    expect(workspaceRelFromHref("https://example.com/x")).toBeNull();
    expect(workspaceRelFromHref("/etc/passwd")).toBeNull();
  });

  it("rejects traversal even when the dots are percent-encoded", () => {
    expect(workspaceRelFromHref("/workspace/%2e%2e/%2e%2e/etc/passwd.txt")).toBeNull();
  });

  it("rejects malformed percent-encoding rather than guessing", () => {
    expect(workspaceRelFromHref("/workspace/50%.pdf")).toBeNull();
  });
});

describe("replyFiles — one list, card and count alike", () => {
  it("named files in the reply's order, then the rest of the turn's files in the order made", () => {
    // touchedFiles is newest first; a Haiku turn named 2 of its 6 files.
    const text = "Готово: `/workspace/c6.csv` і `/workspace/c1.csv`.";
    expect(replyFiles(text, ["c5.csv", "c4.csv", "c3.csv", "c2.csv"])).toEqual(["c6.csv", "c1.csv", "c2.csv", "c3.csv", "c4.csv", "c5.csv"]);
  });

  it("a file both named and touched is listed once, where the reply named it", () => {
    expect(replyFiles("see /workspace/a.md", ["b.md", "a.md"])).toEqual(["a.md", "b.md"]);
  });

  it("live (nothing touched known yet) the list is what the text names, and only grows", () => {
    const live = replyFiles("/workspace/a.md and /workspace/b.md");
    const done = replyFiles("/workspace/a.md and /workspace/b.md", ["c.md"]);
    expect(done.slice(0, live.length)).toEqual(live);
  });
});
