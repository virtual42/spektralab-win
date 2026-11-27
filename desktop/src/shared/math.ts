/** Shared numeric helpers have no dependency on any document model. */
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
