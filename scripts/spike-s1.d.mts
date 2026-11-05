export declare function assembleReport(
  parts: readonly { n: string; i: string; data: string }[],
): Record<string, unknown> | null;
export declare function summarizeMode(
  label: string,
  mode: {
    strokes: number;
    desynchronizedGranted: boolean | null;
    queueMs: { p50: number; p95: number; max: number; n: number } | null;
    inputToDrawMs: { p50: number; p95: number; max: number; n: number } | null;
    handoffs: { ok: number; split: number };
    flickerMarks: readonly unknown[];
  },
): string;
