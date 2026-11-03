export declare const repoRoot: string;
export declare const devPort: number;
export declare function parseReportLine(raw: string): string | null;
export declare function parseFields(text: string): Record<string, string> & { tag: string };
export declare function allowedPageCounts(n: number): [number, number];
export declare function judgeRecovery(input: {
  fields: Record<string, string>;
  exitAt: number;
  budgetMs: number;
}): { ok: boolean; problems: string[]; lostMs: number | null; n: number | null };
export declare function seededRandom(seed: number): () => number;
