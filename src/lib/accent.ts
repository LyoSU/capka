/** The accent presets a person may pick (Settings → General). Stored as the id
 *  only (`user.accent`), never a colour: the colours live in globals.css, keyed
 *  by `data-accent`, so a value from the database can never reach a style. */
export const ACCENTS = ["graphite", "blue", "indigo", "violet", "teal", "rose"] as const;
export type Accent = (typeof ACCENTS)[number];

export const isAccent = (value: unknown): value is Accent => ACCENTS.includes(value as Accent);
