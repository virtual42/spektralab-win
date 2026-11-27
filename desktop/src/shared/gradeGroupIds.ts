export const gradeGroups = ['tone','color','points','grading','curve','effects','detail'] as const;
export type AdjustmentGroup = typeof gradeGroups[number];

export function disabledGroups(value: unknown): {disabledGroups?: AdjustmentGroup[]} {
  if(!Array.isArray(value))return {};
  const groups=gradeGroups.filter(g=>value.includes(g));
  return groups.length?{disabledGroups:groups}:{};
}
