import { DataType, Field, Schema } from 'apache-arrow';

// ─── ANSI helpers (only used outside table cells) ────────────────────────────
export const ansi = {
  cyan:   (s: string) => `\x1b[36m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  green:  (s: string) => `\x1b[32m${s}\x1b[0m`,
  red:    (s: string) => `\x1b[31m${s}\x1b[0m`,
  dim:    (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold:   (s: string) => `\x1b[1m${s}\x1b[0m`,
  blue:   (s: string) => `\x1b[34m${s}\x1b[0m`,
};

// ─── Field classification ─────────────────────────────────────────────────────
export type FieldClass = 'vector' | 'text' | 'integer' | 'float' | 'bool' | 'date' | 'metadata';

export function classifyField(field: Field): FieldClass {
  const t = field.type;
  const child = (t as any).children?.[0]?.type;
  if (DataType.isFixedSizeList(t) && child && DataType.isFloat(child)) return 'vector';
  if (DataType.isUtf8(t) || DataType.isLargeUtf8(t)) return 'text';
  if (DataType.isInt(t)) return 'integer';
  if (DataType.isFloat(t)) return 'float';
  if (DataType.isBool(t)) return 'bool';
  if (DataType.isDate(t) || DataType.isTimestamp(t)) return 'date';
  return 'metadata';
}

export function arrowTypeName(field: Field): string {
  const t = field.type;
  const child = (t as any).children?.[0]?.type;
  if (DataType.isFixedSizeList(t)) {
    const dims = (t as any).listSize ?? '?';
    return `FixedSizeList<Float32>[${dims}]`;
  }
  if (DataType.isUtf8(t)) return 'Utf8';
  if (DataType.isLargeUtf8(t)) return 'LargeUtf8';
  if (DataType.isInt(t)) return `Int${(t as any).bitWidth ?? ''}`;
  if (DataType.isFloat(t)) return `Float${(t as any).precision != null ? ['16','32','64'][(t as any).precision] ?? '' : ''}`;
  if (DataType.isBool(t)) return 'Bool';
  if (DataType.isDate(t)) return 'Date';
  if (DataType.isTimestamp(t)) return 'Timestamp';
  return t.toString();
}

// ─── Cell value serialisation ─────────────────────────────────────────────────
export function cellValue(value: unknown, fieldClass?: FieldClass, maxLen = 80): string {
  if (value === null || value === undefined) return 'NULL';

  // Typed arrays = vector embedding
  if (
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    (typeof value === 'object' && value !== null && 'buffer' in value && 'length' in value)
  ) {
    try {
      const arr = Array.from(value as Iterable<number>);
      const preview = arr.slice(0, 3).map((n) => (typeof n === 'number' ? n.toFixed(4) : String(n))).join(', ');
      return `[${preview}, …] (${arr.length}d)`;
    } catch {
      return `[vector]`;
    }
  }

  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  const s = String(value);
  if (s.length > maxLen) return s.slice(0, maxLen - 3) + '...';
  return s;
}

// ─── Schema table ─────────────────────────────────────────────────────────────
export function printSchema(schema: Schema, tableName: string): void {
  console.log(`\n  ${ansi.bold(ansi.cyan(tableName))}\n`);

  const headers = ['Column', 'Type', 'Class', 'Nullable'];
  const rows: string[][] = schema.fields.map((f) => [
    f.name,
    arrowTypeName(f),
    classifyField(f),
    f.nullable ? 'yes' : 'no',
  ]);

  printTable(headers, rows);
  console.log();
}

// ─── Tables list ──────────────────────────────────────────────────────────────
export function printTableList(entries: Array<{ name: string; rows: number | string }>): void {
  console.log();
  const headers = ['Table', 'Rows'];
  const rows = entries.map((e) => [e.name, String(e.rows)]);
  printTable(headers, rows);
  console.log();
}

const MAX_DEFAULT_COLS = 8;

// ─── Row grid ─────────────────────────────────────────────────────────────────
export function printRows(
  data: Record<string, unknown>[],
  schema: Schema,
  selectedCols?: string[]
): void {
  if (data.length === 0) {
    console.log(ansi.dim('  (no rows)'));
    return;
  }

  const hasExplicitCols = selectedCols && selectedCols.length > 0;

  // Determine which fields to show
  let fields = hasExplicitCols
    ? schema.fields.filter((f) => selectedCols!.includes(f.name))
    : schema.fields.filter((f) => classifyField(f) !== 'vector');

  const hiddenCount = hasExplicitCols ? 0 : Math.max(0, fields.length - MAX_DEFAULT_COLS);
  if (!hasExplicitCols && fields.length > MAX_DEFAULT_COLS) {
    fields = fields.slice(0, MAX_DEFAULT_COLS);
  }

  const headers = fields.map((f) => f.name);
  const rows = data.map((row) =>
    fields.map((f) => {
      const fc = classifyField(f);
      return cellValue(row[f.name], fc, fc === 'vector' ? 30 : 120);
    })
  );

  console.log();
  printTable(headers, rows);
  const notes: string[] = [`${data.length} row${data.length !== 1 ? 's' : ''}`];
  if (hiddenCount > 0) notes.push(`${hiddenCount} more column(s) hidden — use .cols`);
  if (schema.fields.some((f) => classifyField(f) === 'vector')) {
    notes.push('vector columns omitted — use .cols to include');
  }
  console.log(ansi.dim(`  ${notes.join('  ·  ')}\n`));
}

// ─── Single row vertical view (.show) ────────────────────────────────────────
export function printRowVertical(row: Record<string, unknown>, schema: Schema): void {
  console.log();
  const nameWidth = Math.max(...schema.fields.map((f) => f.name.length), 8);
  for (const f of schema.fields) {
    const fc = classifyField(f);
    let val: string;
    if (fc === 'vector') {
      const raw = row[f.name];
      if (raw == null) {
        val = 'NULL';
      } else {
        const arr = safeToNumberArray(raw);
        const preview = arr.slice(0, 8).map((n) => n.toFixed(4)).join(', ');
        val = `[${preview}${arr.length > 8 ? ', ...' : ''}] (${arr.length}d)`;
      }
    } else {
      val = cellValue(row[f.name], fc, 2000);
    }
    console.log(`  ${f.name.padEnd(nameWidth)}  ${val}`);
  }
  console.log();
}

// ─── Multi-row vertical view (\G) ────────────────────────────────────────────
export function printRowsVertical(
  data: Record<string, unknown>[],
  schema: Schema,
  selectedCols?: string[]
): void {
  if (data.length === 0) {
    console.log(ansi.dim('  (no rows)'));
    return;
  }

  const fields = selectedCols && selectedCols.length > 0
    ? schema.fields.filter((f) => selectedCols.includes(f.name))
    : schema.fields;

  const nameWidth = Math.max(...fields.map((f) => f.name.length), 8);

  for (let i = 0; i < data.length; i++) {
    const sep = `*************************** ${i + 1}. row ***************************`;
    console.log(ansi.dim(sep));
    const row = data[i];
    for (const f of fields) {
      const fc = classifyField(f);
      let val: string;
      if (fc === 'vector') {
        const raw = row[f.name];
        if (raw == null) {
          val = 'NULL';
        } else {
          const arr = safeToNumberArray(raw);
          const preview = arr.slice(0, 8).map((n) => n.toFixed(4)).join(', ');
          val = `[${preview}${arr.length > 8 ? ', ...' : ''}] (${arr.length}d)`;
        }
      } else {
        val = cellValue(row[f.name], fc, 10000);
      }
      console.log(`${f.name.padEnd(nameWidth)}: ${val}`);
    }
  }
  console.log(ansi.dim(`  ${data.length} row${data.length !== 1 ? 's' : ''}\n`));
}

function safeToNumberArray(v: unknown): number[] {
  if (v instanceof Float32Array || v instanceof Float64Array) return Array.from(v);
  if (Array.isArray(v)) return v.map(Number);
  try { return Array.from(v as Iterable<number>); } catch { return []; }
}

// ─── Generic ASCII table renderer ────────────────────────────────────────────
function printTable(headers: string[], rows: string[][]): void {
  const term = process.stdout.columns || 120;
  const n = headers.length;
  const borderOverhead = n * 3 + 1; // │ col │ col │ …

  // Ideal widths: min of (actual max content width) and 50
  const IDEAL_CAP = 50;
  const idealWidths = headers.map((h, i) =>
    Math.min(IDEAL_CAP, Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)))
  );

  const totalIdeal = idealWidths.reduce((a, b) => a + b, 0) + borderOverhead;
  let widths: number[];

  if (totalIdeal <= term) {
    widths = idealWidths;
  } else {
    // Distribute available space proportionally, min 6 per column
    const available = Math.max(n * 6, term - borderOverhead);
    const totalI = idealWidths.reduce((a, b) => a + b, 0);
    widths = idealWidths.map((w) => Math.max(6, Math.round((w / totalI) * available)));
    // Trim rounding excess
    let excess = widths.reduce((a, b) => a + b, 0) - available;
    for (let i = widths.length - 1; i >= 0 && excess > 0; i--) {
      const trim = Math.min(excess, widths[i] - 6);
      widths[i] -= trim;
      excess -= trim;
    }
  }

  const clip = (s: string, w: number) => (s.length > w ? s.slice(0, w - 3) + '...' : s);
  const pad  = (s: string, w: number) => clip(s, w).padEnd(w);

  const border = (l: string, m: string, r: string, f: string) =>
    l + widths.map((w) => f.repeat(w + 2)).join(m) + r;

  console.log(border('┌', '┬', '┐', '─'));
  console.log('│ ' + headers.map((h, i) => pad(h, widths[i])).join(' │ ') + ' │');
  console.log(border('├', '┼', '┤', '─'));
  for (const row of rows) {
    console.log('│ ' + row.map((c, i) => pad(c ?? '', widths[i])).join(' │ ') + ' │');
  }
  console.log(border('└', '┴', '┘', '─'));
}
