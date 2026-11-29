import type { Product } from './types';

/** Turns what a customer typed into FTS5 queries (strict first, then looser). */
export function buildQueries(raw: string): string[] {
  const cleaned = raw.toLowerCase().replace(/µ/g, 'u').trim();
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean).slice(0, 8);
  if (!tokens.length) return [];
  const term = (t: string) => `"${t}"*`;
  const queries = [tokens.map(term).join(' AND ')];
  // Part numbers typed with spaces or dashes: also try them glued together ("P291 4554" -> "p2914554").
  if (tokens.length > 1) queries.push(term(tokens.join('')));
  if (tokens.length > 1) queries.push(tokens.map(term).join(' OR '));
  return queries;
}

export async function searchProducts(db: D1Database, raw: string, department?: string): Promise<Product[]> {
  for (const fts of buildQueries(raw)) {
    const sql =
      `SELECT p.* FROM products_fts f JOIN products p ON p.id = f.rowid
       WHERE products_fts MATCH ?1 AND p.active = 1 ${department ? 'AND p.department = ?2' : ''}
       ORDER BY bm25(products_fts) LIMIT 48`;
    const stmt = department ? db.prepare(sql).bind(fts, department) : db.prepare(sql).bind(fts);
    try {
      const { results } = await stmt.all<Product>();
      if (results.length) return results;
    } catch {
      // A malformed query should never break the page; try the next, looser one.
    }
  }
  return [];
}

export async function logSearch(db: D1Database, query: string, results: number, department?: string, mode?: string) {
  // Skip robot noise: Google's structured-data checker searches the literal template "{search_term_string}".
  if (/[{}]/.test(query) || !query.trim()) return;
  await db
    .prepare('INSERT INTO search_log (query, mode, results, department) VALUES (?1, ?2, ?3, ?4)')
    .bind(query.slice(0, 200), mode ?? null, results, department ?? null)
    .run();
}
