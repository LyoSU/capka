/** The shape `/api/admin/usage` answers with, read by Overview and Spending. */
type Tok = string | number;

export type AttentionTrigger =
  | { type: "budget-overrun-projected"; projected: number; budget: number }
  | { type: "member-near-budget"; userId: string; name: string; used: number; cap: number; pct: number }
  | { type: "failure-spike"; rate: number; prevRate: number; turns: number }
  | { type: "idle-seats"; count: number; names: string[] };

export interface UsageData {
  days: number;
  totals: { cost: number; inputTokens: Tok; cachedInputTokens: Tok; outputTokens: Tok; calls: number };
  prev: { cost: number; calls: number };
  byModel: { model: string; cost: number; calls: number }[];
  byUser: { userId: string; name: string | null; email: string | null; cost: number; calls: number }[];
  byProject: { projectId: string | null; name: string | null; cost: number; calls: number }[];
  /** A null `configId` is spend whose connection is gone or predates attribution. */
  byConnection: { configId: string | null; label: string | null; provider: string | null; cost: number; calls: number }[];
  /** Usually web / telegram / automation; imported chats carry "import:<source>". */
  byChannel: { channel: string; cost: number; calls: number }[];
  recent: { id: string; createdAt: string; model: string; cost: number; userName: string | null; userEmail: string | null }[];
  turns: { completed: number; failed: number; cancelled: number };
  activeMembers: number;
  withAccess: number;
  budget: { monthly: number | null };
  attention: AttentionTrigger[];
  options: { members: { id: string; name: string | null }[] };
}

/** Every token the period used: the ledger stores fresh input NET of cache reads
 *  (`recordUsage`), so the cached part is added back — it is a share of this total,
 *  never a second total beside it. */
export const totalTokens = (t: UsageData["totals"]) => Number(t.inputTokens) + Number(t.cachedInputTokens) + Number(t.outputTokens);
