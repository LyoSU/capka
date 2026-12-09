/**
 * Every write the memory section makes, one function each. Each resolves to whether
 * the server took it; the caller says so in a toast and re-reads the page. A 404 or a
 * 409 on "keep" means someone else got there first, which the re-read shows.
 */
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const ok = (url: string, init?: RequestInit) =>
  fetch(url, init).then((r) => r, () => null);
const claim = (id: string) => `/api/memory/claims/${encodeURIComponent(id)}`;
const note = (id: string) => `/api/memory/notes/${encodeURIComponent(id)}`;

export const memoryApi = {
  deleteClaim: async (id: string) => (await ok(claim(id), { method: "DELETE" }))?.ok ?? false,
  restoreClaim: async (id: string) => (await ok(claim(id), { method: "POST" }))?.ok ?? false,
  /** "Still true": arms the fact again. A fact already changed (404/409) is not a failure. */
  keepClaim: async (id: string, revision: number) => {
    const r = await ok(claim(id), json("PATCH", { keep: true, expectedRevision: revision }));
    return !!r && (r.ok || r.status === 404 || r.status === 409);
  },
  editRule: async (id: string, revision: number, statement: string) =>
    (await ok(claim(id), json("PATCH", { statement, expectedRevision: revision })))?.ok ?? false,
  addRule: async (statement: string, projectId?: string) =>
    (await ok("/api/memory", json("POST", { statement, projectId })))?.ok ?? false,
  /** Settle a disagreement. "gone" when the other half was already settled elsewhere. */
  resolveConflict: async (id: string, keep: "both" | "this" | "other") => {
    const r = await ok(`${claim(id)}/conflict`, json("POST", { keep }));
    return r?.ok ? "ok" : r?.status === 404 ? "gone" : "failed";
  },
  /** An archived suggestion: keep it as a fact, or drop it. "busy" is a 409. */
  decideCandidate: async (id: string, decision: "confirm" | "reject") => {
    const r = await ok(`/api/memory/candidates/${encodeURIComponent(id)}`, json("POST", { decision }));
    return r?.ok ? "ok" : r?.status === 409 ? "busy" : r?.status === 404 ? "gone" : "failed";
  },
  deleteTopic: async (id: string) => (await ok(note(id), { method: "DELETE" }))?.ok ?? false,
  restoreTopic: async (id: string) => (await ok(note(id), { method: "POST" }))?.ok ?? false,
  forgetAll: async () => (await ok("/api/memory", { method: "DELETE" }))?.ok ?? false,
};
