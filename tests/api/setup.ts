/** In-memory SQL mock — no real PostgreSQL needed */

export interface Row { [key: string]: unknown }

const tables = new Map<string, Row[]>();
const sequences = new Map<string, number>();

/** Expose table contents for direct DB-state assertions in tests */
export function tbl(name: string): Row[] {
  if (!tables.has(name)) tables.set(name, []);
  return tables.get(name)!;
}

function nextId(name: string): number {
  const n = (sequences.get(name) ?? 0) + 1;
  sequences.set(name, n);
  return n;
}

export function resetDb(): void {
  tables.clear();
  sequences.clear();
}

export function getTable(name: string): Row[] {
  return tbl(name).slice();
}

// ---------- condition evaluator -----------------------------------------

function splitTopLevel(expression: string, operator: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expression.length; i += 1) {
    if (expression[i] === '(') depth += 1;
    else if (expression[i] === ')') depth -= 1;
    else if (
      depth === 0 &&
      expression.slice(i, i + operator.length + 2).toUpperCase() === ` ${operator} `
    ) {
      parts.push(expression.slice(start, i).trim());
      i += operator.length + 1;
      start = i + 1;
    }
  }
  if (parts.length === 0) return [expression.trim()];
  parts.push(expression.slice(start).trim());
  return parts;
}

function evalCond(row: Row, cond: string, params: unknown[]): boolean {
  let expression = cond.trim();
  while (expression.startsWith('(') && expression.endsWith(')')) {
    let depth = 0;
    let enclosesAll = true;
    for (let i = 0; i < expression.length; i += 1) {
      if (expression[i] === '(') depth += 1;
      else if (expression[i] === ')') depth -= 1;
      if (depth === 0 && i < expression.length - 1) {
        enclosesAll = false;
        break;
      }
    }
    if (!enclosesAll) break;
    expression = expression.slice(1, -1).trim();
  }
  const orParts = splitTopLevel(expression, 'OR');
  if (orParts.length > 1) return orParts.some((part) => evalCond(row, part, params));
  const andParts = splitTopLevel(expression, 'AND');
  if (andParts.length > 1) return andParts.every((part) => evalCond(row, part, params));

  // col = $n
  let m = expression.match(/^(\w+)\s*=\s*\$(\d+)$/i);
  if (m) return String(row[m[1]]) === String(params[+m[2] - 1]);
  // col ILIKE $n
  m = expression.match(/^(\w+)\s+ILIKE\s+\$(\d+)$/i);
  if (m) {
    const pattern = String(params[+m[2] - 1]).replace(/%/g, '');
    return String(row[m[1]] ?? '').toLowerCase().includes(pattern.toLowerCase());
  }
  // col > $n  (numeric greater-than, used for cursor pagination)
  m = expression.match(/^(\w+)\s*>\s*\$(\d+)$/i);
  if (m) return Number(row[m[1]]) > Number(params[+m[2] - 1]);
  m = expression.match(/^(\w+)\s*<\s*\$(\d+)$/i);
  if (m) return Number(row[m[1]]) < Number(params[+m[2] - 1]);
  // col >= $n / col <= $n (numeric or timestamp-aware)
  m = expression.match(/^(\w+)\s*(>=|<=)\s*\$(\d+)$/i);
  if (m) {
    const value = row[m[1]];
    const parameter = params[+m[3] - 1];
    const timestampAware =
      value instanceof Date || parameter instanceof Date ||
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);
    const left = timestampAware
      ? new Date(value as string | number | Date).getTime()
      : Number(value);
    const right = timestampAware
      ? new Date(parameter as string | number | Date).getTime()
      : Number(parameter);
    return m[2] === '>=' ? left >= right : left <= right;
  }
  return true;
}

function filterRows(rows: Row[], where: string | undefined, params: unknown[]): Row[] {
  if (!where) return rows.slice();
  return rows.filter((row) => evalCond(row, where, params));
}

// ---------- query engine ------------------------------------------------

export function runQuery(sql: string, params: unknown[] = []): { rows: Row[] } {
  const s = sql.trim().replace(/\s+/g, ' ');

  // ---- Webhook dead-letter keyset pagination ----
  if (
    /^SELECT .+ FROM webhook_dead_letters(?: WHERE \(created_at, id\) < \(\$2::timestamptz, \$3::integer\))? ORDER BY created_at DESC, id DESC LIMIT \$1$/i.test(s)
  ) {
    let rows = tbl('webhook_dead_letters').slice();
    if (params.length >= 3) {
      const cursorTime = new Date(params[1] as string).getTime();
      const cursorId = Number(params[2]);
      rows = rows.filter((row) => {
        const rowTime = new Date(row.created_at as string).getTime();
        return rowTime < cursorTime || (rowTime === cursorTime && Number(row.id) < cursorId);
      });
    }
    rows.sort((a, b) => {
      const timeDifference =
        new Date(b.created_at as string).getTime() - new Date(a.created_at as string).getTime();
      return timeDifference || Number(b.id) - Number(a.id);
    });
    return { rows: rows.slice(0, Number(params[0])) };
  }

  // ---- INSERT ----
  // INSERT INTO table (cols) VALUES ($1, $2, ...) [ON CONFLICT ...] [RETURNING ...]
  let m = s.match(/^INSERT INTO (\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)(?:\s+ON CONFLICT\b.*?)?(?: RETURNING (.+))?$/i);
  if (m) {
    const [, tableName, colsStr, valsStr, retStr] = m;
    const cols = colsStr.split(',').map((c) => c.trim());
    const row: Row = { id: nextId(tableName), created_at: new Date().toISOString() };
    const vals = valsStr.split(',').map((v) => v.trim());
    cols.forEach((col, i) => {
      const ph = vals[i];
      const pi = ph.match(/^\$(\d+)$/);
      if (pi) row[col] = params[+pi[1] - 1];
      else row[col] = ph.replace(/^'|'$/g, '');
    });
    tbl(tableName).push(row);
    if (retStr) {
      const retCols = retStr.trim().split(',').map((c) => c.trim());
      return { rows: [Object.fromEntries(retCols.map((c) => [c, row[c]]))] };
    }
    return { rows: [row] };
  }

  // Multi-row INSERT INTO table (cols) VALUES ('a','b'),('c','d')
  m = s.match(/^INSERT INTO (\w+)\s*\(([^)]+)\)\s*VALUES\s+((?:\([^)]+\)\s*,?\s*)+)$/i);
  if (m) {
    const [, tableName, colsStr, allVals] = m;
    const cols = colsStr.split(',').map((c) => c.trim());
    const rowMatches = [...allVals.matchAll(/\(([^)]+)\)/g)];
    for (const rm of rowMatches) {
      const row: Row = { id: nextId(tableName), created_at: new Date().toISOString() };
      const vals = rm[1].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
      cols.forEach((col, i) => { if (vals[i] !== undefined) row[col] = vals[i]; });
      tbl(tableName).push(row);
    }
    return { rows: [] };
  }

  // ---- UPDATE ----
  // UPDATE table SET col1 = $1, col2 = $2 [WHERE cond]
  m = s.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/i);
  if (m) {
    const [, tableName, setStr, whereStr] = m;

    // Parse SET assignments: "col = $n" pairs
    const assignments: Array<{ col: string; paramIdx: number }> = [];
    for (const part of setStr.split(',')) {
      const am = part.trim().match(/^(\w+)\s*=\s*\$(\d+)$/);
      if (am) assignments.push({ col: am[1], paramIdx: +am[2] });
    }

    const rows = tbl(tableName);
    const matched = filterRows(rows, whereStr, params);
    for (const row of matched) {
      for (const { col, paramIdx } of assignments) {
        row[col] = params[paramIdx - 1];
      }
    }
    return { rows: matched };
  }

  // ---- DELETE ----
  // DELETE FROM table WHERE cond
  m = s.match(/^DELETE FROM (\w+)(?: WHERE (.+))?$/i);
  if (m) {
    const [, tableName, whereStr] = m;
    const rows = tbl(tableName);
    const kept: Row[] = [];
    const deleted: Row[] = [];
    for (const row of rows) {
      if (whereStr) {
        const matches = filterRows([row], whereStr, params);
        if (matches.length > 0) deleted.push(row);
        else kept.push(row);
      } else {
        deleted.push(row);
      }
    }
    tables.set(tableName, kept);
    return { rows: deleted };
  }

  // ---- SELECT COUNT(*) ----
  m = s.match(/^SELECT COUNT\(\*\)(?:::\w+)?\s+AS\s+(\w+) FROM (\w+)(?: WHERE (.+?))?$/i);
  if (m) {
    const [, alias, tableName, where] = m;
    const rows = filterRows(tbl(tableName), where, params);
    return { rows: [{ [alias]: String(rows.length) }] };
  }

  if (s.startsWith('WITH buckets AS')) {
    const start = Number(params[0]);
    const end = Number(params[1]);
    const width = Number(params[2]);
    const conditionMatch = s.match(/FROM contract_events WHERE (.+?) GROUP BY 1/i);
    const filtered = filterRows(tbl('contract_events'), conditionMatch?.[1], params);
    const counts = new Map<number, number>();
    for (const row of filtered) {
      const ledger = Number(row.ledger_seq);
      if (ledger < start || ledger > end) continue;
      const bucketStart = start + Math.floor((ledger - start) / width) * width;
      counts.set(bucketStart, (counts.get(bucketStart) ?? 0) + 1);
    }
    const rows: Row[] = [];
    for (let bucketStart = start; bucketStart <= end; bucketStart += width) {
      rows.push({
        bucket_start: String(bucketStart),
        bucket_end: String(Math.min(bucketStart + width - 1, end)),
        event_count: String(counts.get(bucketStart) ?? 0),
      });
    }
    return { rows };
  }

  // ---- WITH buckets AS (...) — ledger histogram used by /counts/by-ledger ----
  if (s.startsWith('WITH buckets AS')) {
    const start = Number(params[0]);
    const end = Number(params[1]);
    const width = Number(params[2]);
    const conditionMatch = s.match(/FROM contract_events WHERE (.+?) GROUP BY 1/i);
    const filtered = filterRows(tbl('contract_events'), conditionMatch?.[1], params);
    const counts = new Map<number, number>();
    for (const row of filtered) {
      const ledger = Number(row.ledger_seq);
      if (ledger < start || ledger > end) continue;
      const bucketStart = start + Math.floor((ledger - start) / width) * width;
      counts.set(bucketStart, (counts.get(bucketStart) ?? 0) + 1);
    }
    const rows: Row[] = [];
    for (let bucketStart = start; bucketStart <= end; bucketStart += width) {
      rows.push({
        bucket_start: String(bucketStart),
        bucket_end: String(Math.min(bucketStart + width - 1, end)),
        event_count: String(counts.get(bucketStart) ?? 0),
      });
    }
    return { rows };
  }

  // ---- SELECT * / SELECT col,... ----
  // Tolerant parser: peel trailing LIMIT/OFFSET, then ORDER BY, then WHERE,
  // so projections with aliases and ORDER BY clauses containing commas and
  // DESC keywords (including cursor predicates with parentheses) all resolve.
  m = s.match(/^SELECT (.+?) FROM (\w+)(.*)$/i);
  if (m) {
    const [, selectClause, tableName, tailRaw] = m;
    let tail = tailRaw ?? '';

    let orderClause: string | undefined;
    let limitIdx: string | undefined;
    let offsetIdx: string | undefined;

    const limOff = tail.match(/\s+LIMIT\s+\$(\d+)(?:\s+OFFSET\s+\$(\d+))?$/i);
    if (limOff) {
      limitIdx = limOff[1];
      offsetIdx = limOff[2];
      tail = tail.slice(0, tail.length - limOff[0].length);
    }
    const ord = tail.match(/\s+ORDER BY\s+(.+)$/i);
    if (ord) {
      orderClause = ord[1];
      tail = tail.slice(0, tail.length - ord[0].length);
    }
    const wh = tail.match(/\s+WHERE\s+(.+)$/i);
    const where = wh ? wh[1] : undefined;

    let rows = filterRows(tbl(tableName), where, params);
    if (orderClause) {
      const orderFields = orderClause.split(',').map((field) => {
        const [, column, direction] = field.trim().match(/^(\w+)(?:\s+(ASC|DESC))?$/i) ?? [];
        return { column, descending: direction?.toUpperCase() === 'DESC' };
      });
      rows = rows.slice().sort((left, right) => {
        for (const { column, descending } of orderFields) {
          const a = left[column];
          const b = right[column];
          const comparison = typeof a === 'number' && typeof b === 'number'
            ? a - b
            : String(a).localeCompare(String(b));
          if (comparison !== 0) return descending ? -comparison : comparison;
        }
        return 0;
      });
    }
    if (limitIdx) {
      const limit = params[+limitIdx - 1] as number;
      const offset = offsetIdx ? (params[+offsetIdx - 1] as number) : 0;
      rows = rows.slice(offset, offset + limit);
    }
    const projection = selectClause.split(',').map((field) => {
      const [, column, alias] = field.trim().match(/^(\w+)(?:\s+AS\s+(\w+))?$/i) ?? [];
      return { column, alias: alias ?? column };
    });
    return { rows: rows.map((row) => Object.fromEntries(projection.map(({ column, alias }) => [alias, row[column]]))) };
  }

  // ---- UPDATE ----
  // UPDATE table SET col1=$1, col2=$2 WHERE ...
  m = s.match(/^UPDATE (\w+)\s+SET\s+(.+?)\s+WHERE\s+(.+)$/i);
  if (m) {
    const [, tableName, setStr, whereStr] = m;
    const setEntries: [string, unknown][] = [];
    for (const part of setStr.split(',').map((p) => p.trim())) {
      const sm = part.match(/^(\w+)\s*=\s*\$(\d+)$/i);
      if (sm) setEntries.push([sm[1], params[+sm[2] - 1]]);
    }
    const rows = tbl(tableName);
    const filtered = filterRows(rows, whereStr, params);
    for (const row of filtered) {
      for (const [col, val] of setEntries) row[col] = val;
    }
    return { rows: filtered };
  }

  // ---- DELETE ----
  // DELETE FROM table WHERE ...
  m = s.match(/^DELETE FROM (\w+)(?:\s+WHERE\s+(.+))?$/i);
  if (m) {
    const [, tableName, whereStr] = m;
    const before = tbl(tableName);
    const toDelete = filterRows(before, whereStr, params);
    const remaining = before.filter((r) => !toDelete.includes(r));
    tables.set(tableName, remaining);
    return { rows: toDelete };
  }

  // ---- TRUNCATE ----
  m = s.match(/^TRUNCATE (.+?)(?:\s+RESTART IDENTITY CASCADE)?$/i);
  if (m) {
    m[1].split(',').forEach((t) => {
      tables.delete(t.trim());
      sequences.delete(t.trim());
    });
    return { rows: [] };
  }

  // CREATE / DDL — no-op
  if (/^(CREATE|SELECT 1)/i.test(s)) return { rows: [{ '?column?': 1 }] };

  return { rows: [] };
}

// ---- MockPool ----

export class MockPool {
  async query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }> {
    return runQuery(sql, params);
  }
  async connect() {
    return { query: async (sql: string) => runQuery(sql), release: () => {} };
  }
  async end() {}
  on(_: string, __: unknown) {}
}

// Jest globalSetup (no DB connection needed)
export default async function globalSetup(): Promise<void> {
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/testdb';
  process.env.ADMIN_TOKEN = 'test-admin-token';
}
