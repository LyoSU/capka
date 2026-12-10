import { describe, it, expect } from "vitest";
import uk from "../../../../messages/uk.json";
import { activityLine } from "../activity-line";

/** The real Ukrainian strings, so the test reads what a person reads. */
const fill = (s: string, v?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? `{${k}}`));
const t = (k: string, v?: Record<string, string | number>) => fill((uk.chat.taskStatus as Record<string, string>)[k] ?? `?${k}`, v);
const tSteps = (k: string, v?: Record<string, string | number>) => fill((uk.steps as Record<string, string>)[k] ?? `?${k}`, v);
const line = (s: Parameters<typeof activityLine>[2]) => activityLine(t, tSteps, s);

describe("activityLine", () => {
  it("says it is thinking when there is nothing more specific", () => {
    expect(line({})).toBe("Думаю…");
  });

  it("names the file by its name, never its path", () => {
    expect(line({ tool: { name: "read_file", input: { path: "/workspace/звіти/звіт.xlsx" } } })).toBe("Читаю «звіт.xlsx»…");
    expect(line({ tool: { name: "write_file", input: { path: "Підсумок Q3.pdf" } } })).toBe("Створюю «Підсумок Q3.pdf»…");
    expect(line({ tool: { name: "str_replace", input: { path: "a/b.md" } } })).toBe("Змінюю «b.md»…");
  });

  it("falls back to the plain verb while the path is still streaming", () => {
    expect(line({ tool: { name: "read_file", input: {} } })).toBe("Читаю файл…");
  });

  it("reads a web search as one", () => {
    expect(line({ tool: { name: "web_search", input: { query: "ціни" } } })).toBe("Шукаю в інтернеті…");
  });

  it("says a branch is working, not its tool", () => {
    expect(line({ tool: { name: "start_branch", input: { title: "Звіт" } } })).toBe("Працюю в гілці…");
  });

  it("never names a programming language or a command", () => {
    expect(line({ tool: { name: "execute_python", input: { code: "print(1)" } } })).toBe("Працюю…");
    expect(line({ tool: { name: "execute_bash", input: { command: "ls -la" } } })).toBe("Працюю…");
    expect(line({ tool: { name: "execute_python", input: { summary: "Рахую підсумки" } } })).toBe("Рахую підсумки…");
  });

  it("never shows an unknown tool's id", () => {
    expect(line({ tool: { name: "acme_sync_ledger" } })).toBe("Працюю…");
  });

  it("puts a stall first, then the running step, then the setup phase", () => {
    expect(line({ retrying: true, tool: { name: "read_file" } })).toBe(uk.chat.taskStatus.retrying);
    expect(line({ tool: { name: "web_search" }, phase: "sandbox" })).toBe("Шукаю в інтернеті…");
    expect(line({ phase: "sandbox" })).toBe("Готую робоче середовище…");
  });

  it("follows the plan's current step between tools", () => {
    const plan = [{ title: "Прочитати", status: "done" as const }, { title: "Порахувати", status: "current" as const }, { title: "Написати", status: "pending" as const }];
    expect(line({ plan })).toBe("Крок 2 з 3: Порахувати");
    expect(line({ plan: plan.map((s) => ({ ...s, status: "done" as const })) })).toBe("Думаю…");
  });
});
