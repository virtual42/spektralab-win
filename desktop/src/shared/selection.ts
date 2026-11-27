/** Explorer-style selection in the current visible/sorted order. */
export function pickRange(order: readonly string[], picked: readonly string[], anchor: string | null, target: string,
  additive = false, extend = false): { picked: string[]; anchor: string } {
  const end = order.indexOf(target), start = anchor == null ? -1 : order.indexOf(anchor);
  // Preserve hidden picks after the visible ones, in their previous order.
  const visible = new Set(order);
  const hidden = additive ? picked.filter(p => !visible.has(p)) : [];
  if (extend && start >= 0 && end >= 0) {
    const range = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    const chosen = new Set(additive ? [...picked, ...range] : range);
    return { picked: [...order.filter(p => chosen.has(p)), ...hidden], anchor: anchor! };
  }
  const chosen = new Set(additive ? picked : []);
  if (additive && chosen.has(target)) chosen.delete(target); else chosen.add(target);
  return { picked: [...order.filter(p => chosen.has(p)), ...hidden], anchor: target };
}
