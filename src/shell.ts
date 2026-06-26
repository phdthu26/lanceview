import * as readline from 'readline';
import * as path from 'path';
import { connect, Connection, Table } from '@lancedb/lancedb';
import { Schema } from 'apache-arrow';
import {
  ansi,
  classifyField,
  printSchema,
  printTableList,
  printRows,
  printRowVertical,
  printRowsVertical,
} from './format';

const BANNER = `
${ansi.bold(ansi.cyan('LanceView'))} — interactive LanceDB explorer
Type ${ansi.yellow('.help')} for available commands, ${ansi.yellow('.exit')} to quit
`;

const HELP = `
${ansi.bold('Meta commands')}
  .open <path>          Open a LanceDB directory
  .tables               List all tables with row counts
  .use <table>          Set active table
  .schema [table]       Show column names, Arrow types, and classification
  .count [filter]       Count rows (optional SQL-style filter)
  .head [n]             Show first n rows, skipping vector columns (default: 20)
  .show <filter>        Show one matching row in vertical format
  .cols <c1,c2,...>     Restrict visible columns (use * to reset to all)
  .limit <n>            Set default row limit (current session)
  .help                 Show this help
  .exit / .quit         Exit

${ansi.bold('Querying the active table')}
  SQL SELECT (recommended):
    SELECT * WHERE type = 'email'
    SELECT id, title, author WHERE type = 'email' LIMIT 5
    SELECT id, title LIMIT 10

  Shorthand (WHERE-clause only):
    type = 'email'
    type = 'email' LIMIT 5
    type = 'email' AND score > 0.8
    type = 'email' AND summary IS NOT NULL
    type = 'email' AND summary IS NOT NULL | id, summary
    type = 'email' AND summary IS NOT NULL | id, summary LIMIT 5

  Note: multiple conditions must be joined with AND / OR explicitly.
        | selects columns — it is NOT a logical OR.

${ansi.bold('Supported filter operators')}
  Equality / inequality:
    type = 'email'              equal
    type != 'email'             not equal
    type <> 'email'             not equal (SQL standard)

  Numeric comparisons:
    score >= 0.9
    score <= 0.5
    score > 0.8
    score < 0.3

  NULL checks:
    author IS NULL
    author IS NOT NULL

  Logic / other:
    type = 'email' AND score > 0.8
    type = 'email' OR type = 'sms'
    score BETWEEN 0.5 AND 0.9
    type IN ('email', 'sms')
    title LIKE '%invoice%'

  Note: in shorthand mode, | is the column selector, not logical OR.
        Use AND / OR to combine conditions; use SELECT for complex queries.

${ansi.bold('Vertical output (\\G)')}
  Append \\G to any query for MySQL-style vertical output — one field per
  line, full values, all columns including vectors:
    type = 'email' AND summary IS NOT NULL LIMIT 3\\G
    SELECT id, summary WHERE type = 'email' LIMIT 5\\G
    type = 'email' | id, summary\\G

${ansi.bold('Tips')}
  • Vector columns are hidden in .head — use .schema to see all columns
  • Use .show to inspect a single row in full detail
  • Filters use LanceDB SQL syntax (standard SQL WHERE clause)
`;

export class LanceShell {
  private db: Connection | null = null;
  private activeTable: Table | null = null;
  private activeSchema: Schema | null = null;
  private activeTableName: string | null = null;
  private defaultLimit = 20;
  private selectedCols: string[] = [];

  constructor(private dbPath: string) {}

  async start(): Promise<void> {
    console.log(BANNER);

    try {
      this.db = await connect(this.dbPath);
      const tables = await this.db.tableNames();
      console.log(`${ansi.dim('Connected:')} ${this.dbPath}`);
      if (tables.length > 0) {
        console.log(`${ansi.dim('Tables:')} ${tables.join(', ')}`);
        if (tables.length === 1) {
          await this.switchTable(tables[0]);
        }
      } else {
        console.log(ansi.dim('No tables found.'));
      }
    } catch (err: any) {
      console.error(ansi.red(`Cannot connect to '${this.dbPath}': ${err.message}`));
      process.exit(1);
    }

    const isInteractive = Boolean(process.stdin.isTTY);

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: isInteractive,
      completer: isInteractive ? this.completer.bind(this) : undefined,
    });

    if (isInteractive) {
      rl.on('SIGINT', () => {
        rl.close();
      });
    }

    return new Promise<void>(() => {
      rl.setPrompt(this.prompt());
      rl.prompt();

      rl.on('line', async (line) => {
        const input = line.trim();
        if (input) {
          try {
            await this.dispatch(input);
          } catch (err: any) {
            console.error(ansi.red(`Error: ${err.message}`));
          }
        }
        rl.setPrompt(this.prompt());
        rl.prompt();
      });

      rl.on('close', () => {
        console.log(ansi.dim('\nBye!'));
        process.exit(0);
      });
    });
  }

  // ─── Prompt ────────────────────────────────────────────────────────────────

  private prompt(): string {
    if (this.activeTableName) {
      return `${ansi.cyan('lanceview')}[${ansi.yellow(this.activeTableName)}]> `;
    }
    return `${ansi.cyan('lanceview')}> `;
  }

  // ─── Tab completion ────────────────────────────────────────────────────────

  private completer(line: string, callback: (err: Error | null, result: [string[], string]) => void): void {
    this.buildCompletions(line).then((r) => callback(null, r)).catch(() => callback(null, [[], line]));
  }

  private async buildCompletions(line: string): Promise<[string[], string]> {
    const DOT_CMDS = [
      '.open ', '.tables', '.use ', '.schema', '.count', '.head', '.show ',
      '.cols ', '.limit ', '.help', '.exit', '.quit',
    ];

    if (!line.startsWith('.')) return [[], line];

    // .use <table>
    if (/^\.use\s/.test(line) && this.db) {
      const partial = line.slice(5);
      const tables = await this.db.tableNames();
      const hits = tables.filter((t) => t.startsWith(partial)).map((t) => `.use ${t}`);
      return [hits.length ? hits : tables.map((t) => `.use ${t}`), line];
    }

    // .schema <table>
    if (/^\.schema\s/.test(line) && this.db) {
      const partial = line.slice(8);
      const tables = await this.db.tableNames();
      const hits = tables.filter((t) => t.startsWith(partial)).map((t) => `.schema ${t}`);
      return [hits.length ? hits : tables.map((t) => `.schema ${t}`), line];
    }

    // .show <filter> — column name hints
    if (/^\.show\s/.test(line) && this.activeSchema) {
      const partial = line.slice(6);
      const cols = this.activeSchema.fields.map((f) => f.name);
      const hits = cols.filter((c) => c.startsWith(partial)).map((c) => `.show ${c}`);
      return [hits.length ? hits : cols.map((c) => `.show ${c}`), line];
    }

    // .cols <col,...>
    if (/^\.cols\s/.test(line) && this.activeSchema) {
      const after = line.slice(6);
      const lastComma = after.lastIndexOf(',');
      const partial = lastComma === -1 ? after : after.slice(lastComma + 1);
      const prefix = lastComma === -1 ? '.cols ' : `.cols ${after.slice(0, lastComma + 1)}`;
      const cols = this.activeSchema.fields.map((f) => f.name);
      const hits = cols.filter((c) => c.startsWith(partial)).map((c) => `${prefix}${c}`);
      return [hits.length ? hits : cols.map((c) => `${prefix}${c}`), line];
    }

    const hits = DOT_CMDS.filter((c) => c.startsWith(line));
    return [hits.length ? hits : DOT_CMDS, line];
  }

  // ─── Dispatch ──────────────────────────────────────────────────────────────

  private async dispatch(input: string): Promise<void> {
    if (input.startsWith('.')) {
      await this.handleDotCommand(input);
    } else {
      await this.runFilter(input);
    }
  }

  // ─── Dot commands ──────────────────────────────────────────────────────────

  private async handleDotCommand(input: string): Promise<void> {
    const spaceIdx = input.indexOf(' ');
    const cmd  = (spaceIdx === -1 ? input.slice(1) : input.slice(1, spaceIdx)).toLowerCase();
    const args = spaceIdx === -1 ? '' : input.slice(spaceIdx + 1).trim();

    switch (cmd) {
      case 'help':   console.log(HELP); break;
      case 'open':   await this.cmdOpen(args); break;
      case 'tables': await this.cmdTables(); break;
      case 'use':    await this.cmdUse(args); break;
      case 'schema':
      case 'desc':
      case 'describe': await this.cmdSchema(args || undefined); break;
      case 'count':  await this.cmdCount(args || undefined); break;
      case 'head':   await this.cmdHead(parseInt(args) || this.defaultLimit); break;
      case 'show':   await this.cmdShow(args); break;
      case 'cols':   this.cmdCols(args); break;
      case 'limit':  this.cmdLimit(args); break;
      case 'exit':
      case 'quit':
      case 'q':      process.exit(0); break;
      default:
        console.log(ansi.red(`Unknown command '.${cmd}'. Type .help for help.`));
    }
  }

  // ─── Command implementations ───────────────────────────────────────────────

  private async cmdOpen(pathArg: string): Promise<void> {
    if (!pathArg) { console.log(ansi.red('Usage: .open <path>')); return; }
    const resolved = path.resolve(pathArg);
    try {
      const newDb = await connect(resolved);
      const tables = await newDb.tableNames();
      this.db = newDb;
      this.dbPath = resolved;
      this.activeTable = null;
      this.activeSchema = null;
      this.activeTableName = null;
      this.selectedCols = [];
      console.log(`${ansi.dim('Connected:')} ${resolved}`);
      if (tables.length > 0) {
        console.log(`${ansi.dim('Tables:')} ${tables.join(', ')}`);
        if (tables.length === 1) await this.switchTable(tables[0]);
      } else {
        console.log(ansi.dim('No tables found.'));
      }
    } catch (err: any) {
      console.error(ansi.red(`Cannot open '${resolved}': ${err.message}`));
    }
  }

  private async cmdTables(): Promise<void> {
    this.assertConnected();
    const names = await this.db!.tableNames();
    if (names.length === 0) {
      console.log(ansi.dim('  No tables.'));
      return;
    }
    const entries = await Promise.all(
      names.map(async (name) => {
        try {
          const t = await this.db!.openTable(name);
          const rows = await t.countRows();
          return { name, rows };
        } catch {
          return { name, rows: '?' };
        }
      })
    );
    printTableList(entries);
  }

  private async cmdUse(name: string): Promise<void> {
    if (!name) { console.log(ansi.red('Usage: .use <table>')); return; }
    await this.switchTable(name);
  }

  private async cmdSchema(tableName?: string): Promise<void> {
    if (tableName) {
      this.assertConnected();
      const t = await this.db!.openTable(tableName);
      const schema = await t.schema();
      printSchema(schema, tableName);
    } else {
      this.assertTableActive();
      printSchema(this.activeSchema!, this.activeTableName!);
    }
  }

  private async cmdCount(filter?: string): Promise<void> {
    this.assertTableActive();
    const count = filter
      ? await this.activeTable!.countRows(filter)
      : await this.activeTable!.countRows();
    const label = filter ? `Rows matching \`${filter}\`` : 'Total rows';
    console.log(`  ${ansi.dim(label + ':')} ${ansi.bold(String(count))}\n`);
  }

  private async cmdHead(n: number): Promise<void> {
    this.assertTableActive();
    const rows = await this.activeTable!.query().limit(n).toArray();
    printRows(rows, this.activeSchema!, this.selectedCols);
  }

  private async cmdShow(filter: string): Promise<void> {
    if (!filter) { console.log(ansi.red('Usage: .show <filter>')); return; }
    this.assertTableActive();
    const rows = await this.activeTable!.query().limit(1).where(filter).toArray();
    if (rows.length === 0) {
      console.log(ansi.dim('  (no match)'));
      return;
    }
    printRowVertical(rows[0], this.activeSchema!);
  }

  private cmdCols(spec: string): void {
    if (!spec || spec === '*') {
      this.selectedCols = [];
      console.log(ansi.dim('  Showing all non-vector columns.'));
      return;
    }
    this.selectedCols = spec.split(',').map((c) => c.trim()).filter(Boolean);
    console.log(ansi.dim(`  Columns: ${this.selectedCols.join(', ')}`));
  }

  private cmdLimit(arg: string): void {
    const n = parseInt(arg);
    if (!n || n < 1) { console.log(ansi.red('Usage: .limit <n>')); return; }
    this.defaultLimit = n;
    console.log(ansi.dim(`  Default limit set to ${n}.`));
  }

  // ─── Filter query (bare input) ─────────────────────────────────────────────

  private parseSelect(input: string): { cols: string[]; filter: string; limit: number } | null {
    if (!/^select\s/i.test(input)) return null;
    let rest = input.slice(6).trim();

    const limitMatch = rest.match(/\s+limit\s+(\d+)\s*$/i);
    const limit = limitMatch ? parseInt(limitMatch[1]) : this.defaultLimit;
    if (limitMatch) rest = rest.slice(0, limitMatch.index!).trimEnd();

    const whereIdx = rest.search(/\s+where\s+/i);
    const colsPart = (whereIdx === -1 ? rest : rest.slice(0, whereIdx)).trim();
    const filter = whereIdx === -1 ? '' : rest.slice(whereIdx).replace(/^\s+where\s+/i, '').trim();
    const cols = colsPart === '*' ? [] : colsPart.split(',').map((c) => c.trim()).filter(Boolean);

    return { cols, filter, limit };
  }

  private async runFilter(input: string): Promise<void> {
    this.assertTableActive();

    // Detect trailing \G (vertical output, MySQL-style)
    const verticalMatch = input.match(/\\G\s*$/);
    const vertical = Boolean(verticalMatch);
    const normalized = vertical ? input.slice(0, verticalMatch!.index).trimEnd() : input;

    // Full SQL SELECT: SELECT col1, col2 WHERE filter LIMIT n
    const sel = this.parseSelect(normalized);
    if (sel) {
      const query = this.activeTable!.query().limit(sel.limit);
      if (sel.filter) query.where(sel.filter);
      const rows = await query.toArray();
      const cols = sel.cols.length ? sel.cols : this.selectedCols;
      if (vertical) {
        printRowsVertical(rows, this.activeSchema!, cols.length ? cols : undefined);
      } else {
        printRows(rows, this.activeSchema!, cols);
      }
      return;
    }

    // Parse optional trailing "limit N"
    const limitMatch = normalized.match(/\blimit\s+(\d+)\s*$/i);
    const limit = limitMatch ? parseInt(limitMatch[1]) : this.defaultLimit;
    let rest = limitMatch ? normalized.slice(0, limitMatch.index).trimEnd() : normalized;

    // Parse optional inline column selection: "... | col1, col2"
    const pipeIdx = rest.indexOf('|');
    const inlineCols = pipeIdx !== -1
      ? rest.slice(pipeIdx + 1).split(',').map((c) => c.trim()).filter(Boolean)
      : null;
    const filter = pipeIdx !== -1 ? rest.slice(0, pipeIdx).trimEnd() : rest;

    const cols = inlineCols ?? this.selectedCols;
    const query = this.activeTable!.query().limit(limit);
    if (filter) query.where(filter);
    const rows = await query.toArray();
    if (vertical) {
      printRowsVertical(rows, this.activeSchema!, cols.length ? cols : undefined);
    } else {
      printRows(rows, this.activeSchema!, cols);
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async switchTable(name: string): Promise<void> {
    this.assertConnected();
    const tables = await this.db!.tableNames();
    if (!tables.includes(name)) {
      console.log(ansi.red(`Table '${name}' not found. Available: ${tables.join(', ') || '(none)'}`));
      return;
    }
    this.activeTable = await this.db!.openTable(name);
    this.activeSchema = await this.activeTable.schema();
    this.activeTableName = name;
    this.selectedCols = [];

    const count = await this.activeTable.countRows();
    const vectorFields = this.activeSchema.fields.filter(
      (f) => classifyField(f) === 'vector'
    );
    const notes = [
      `${count.toLocaleString()} rows`,
      `${this.activeSchema.fields.length} columns`,
    ];
    if (vectorFields.length > 0) notes.push(`${vectorFields.length} vector column(s)`);
    console.log(`${ansi.dim('Active table:')} ${ansi.yellow(name)}  ${ansi.dim('(' + notes.join(', ') + ')')}`);
  }

  private assertConnected(): void {
    if (!this.db) throw new Error('Not connected to a database.');
  }

  private assertTableActive(): void {
    if (!this.activeTable || !this.activeSchema) {
      throw new Error('No active table — use .use <table> first.');
    }
  }
}
