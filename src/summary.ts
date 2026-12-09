import type { HandleInfo } from './types.ts';

/** One-line description of a handle, e.g. `orders: table, 120 rows × 3 cols (id BIGINT, ...)`. */
export function summaryLine(i: HandleInfo): string {
  if (i.kind === 'table') {
    const all = i.columns!.map((c) => `${c.name} ${c.type}`);
    const cols = all.length > 24 ? `${all.slice(0, 16).join(', ')}, …+${all.length - 16} more` : all.join(', ');
    return `${i.name}: table, ${i.size} rows × ${i.columns!.length} cols (${cols})`;
  }
  if (i.kind === 'json') return `${i.name}: json, ${i.shape}`;
  return `${i.name}: text, ${i.size} lines`;
}
