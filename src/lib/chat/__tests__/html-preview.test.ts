import { describe, expect, it } from "vitest";
import { PREVIEW_CSP, previewSrcDoc } from "../html-preview";

const META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;

describe("previewSrcDoc", () => {
  it("puts the policy before every byte of a file with no doctype", () => {
    const doc = previewSrcDoc("<script>fetch('http://intranet/')</script>");
    expect(doc.startsWith(META)).toBe(true);
    expect(doc.indexOf("<script>")).toBeGreaterThan(doc.indexOf(META));
  });

  it("keeps a leading doctype first (standards mode) and nothing else ahead of the policy", () => {
    const doc = previewSrcDoc("<!DOCTYPE html>\n<html><head><script>x()</script>");
    expect(doc.startsWith(`<!DOCTYPE html>${META}\n<html>`)).toBe(true);
  });

  it("drops a byte-order mark rather than letting it sit ahead of the policy", () => {
    expect(previewSrcDoc("﻿<p>hi</p>")).toBe(`${META}<p>hi</p>`);
    expect(previewSrcDoc("﻿<!doctype html><p>hi</p>")).toBe(`<!doctype html>${META}<p>hi</p>`);
  });

  it("ends a doctype where the parser does, so no markup hides inside it", () => {
    const doc = previewSrcDoc("<!doctype x<script>alert(1)</script>");
    expect(doc).toBe(`<!doctype x<script>${META}alert(1)</script>`);
  });

  it("blocks connections, forms, frames and <base>", () => {
    for (const d of ["connect-src 'none'", "form-action 'none'", "frame-src 'none'", "base-uri 'none'", "default-src 'none'"])
      expect(PREVIEW_CSP).toContain(d);
  });

  it("leaves a file's own policy in place after ours (both are enforced)", () => {
    const own = `<meta http-equiv="Content-Security-Policy" content="img-src 'none'">`;
    const doc = previewSrcDoc(`<html><head>${own}</head></html>`);
    expect(doc.indexOf(META)).toBe(0);
    expect(doc).toContain(own);
  });

  it("an empty file is just the policy", () => {
    expect(previewSrcDoc("")).toBe(META);
  });
});
