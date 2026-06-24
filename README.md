# lanceview

Interactive REPL for exploring [LanceDB](https://lancedb.com) databases — like `psql` or the MySQL shell, but for vector stores.

## Install

```bash
npm install
npm run build
npm link          # optional: make lanceview available system-wide
```

## Usage

```bash
lanceview ./path/to/lancedb
lanceview .                    # auto-detects if current directory is a LanceDB
```

If the database has only one table, lanceview connects to it automatically.

## Commands

| Command | Description |
|---|---|
| `.open <path>` | Open a LanceDB directory from inside the shell |
| `.tables` | List all tables with row counts |
| `.use <table>` | Set the active table |
| `.schema [table]` | Show columns: name, Arrow type, and class (`text` / `vector` / `integer` / …) |
| `.count [filter]` | Count rows; optional SQL WHERE filter |
| `.head [n]` | First *n* rows (default 20). Vector columns hidden; max 8 columns shown. |
| `.show <filter>` | One matching row in full vertical format — every field, including vector previews |
| `.cols <c1,c2,...>` | Pin which columns appear in results. Use `*` to reset. |
| `.limit <n>` | Change the default row limit for this session |
| `.help` | Print all commands |
| `.exit` / `.quit` | Exit |

## Querying

### SQL SELECT (recommended)

```sql
SELECT * WHERE type = 'article'
SELECT id, title, author WHERE type = 'article' LIMIT 5
SELECT id, title LIMIT 10
```

No `FROM` needed — queries run against the active table.

### WHERE-clause shorthand

Any input without a leading `.` is treated as a SQL WHERE filter:

```sql
type = 'article'
type = 'article' LIMIT 5
type = 'article' | id, title, author
type = 'article' | id, title LIMIT 5
```

The `| col1, col2` suffix selects columns inline for that query only.

### Filter syntax

```sql
category = 'news'
author LIKE '%example.com%'
word_count > 500
created_at > '2024-01-01'
category IN ('news', 'blog')
category = 'news' AND author LIKE '%example.com%'
```

## Example session

```
$ lanceview ./data/mydb

LanceView — interactive LanceDB explorer
Connected: ./data/mydb
Active table: articles  (1,200 rows, 8 columns, 1 vector column(s))

lanceview[articles]> .schema

  articles

┌────────────────┬─────────────────────────────┬─────────┬──────────┐
│ Column         │ Type                        │ Class   │ Nullable │
├────────────────┼─────────────────────────────┼─────────┼──────────┤
│ id             │ Utf8                        │ text    │ no       │
│ category       │ Utf8                        │ text    │ no       │
│ title          │ Utf8                        │ text    │ yes      │
│ content        │ Utf8                        │ text    │ no       │
│ author         │ Utf8                        │ text    │ yes      │
│ created_at     │ Utf8                        │ text    │ yes      │
│ word_count     │ Int32                       │ integer │ yes      │
│ content_vector │ FixedSizeList<Float32>[384] │ vector  │ no       │
└────────────────┴─────────────────────────────┴─────────┴──────────┘

lanceview[articles]> .count category = 'news'
  Rows matching `category = 'news'`: 312

lanceview[articles]> SELECT id, title, author WHERE category = 'news' LIMIT 3

┌──────┬────────────────────────────────┬───────────────────────┐
│ id   │ title                          │ author                │
├──────┼────────────────────────────────┼───────────────────────┤
│ 0001 │ Local Council Approves Budget  │ Jane Smith            │
│ 0002 │ New Library Opens Downtown     │ Alex Johnson          │
│ 0003 │ Annual Marathon Results 2024   │ sports@example.com    │
└──────┴────────────────────────────────┴───────────────────────┘
  3 rows

lanceview[articles]> .show id = '0001'

  id              0001
  category        news
  title           Local Council Approves Budget
  content         The city council voted 7-2 on Tuesday to approve...
  author          Jane Smith
  created_at      2024-03-15T10:00:00.000Z
  word_count      542
  content_vector  [0.0312, -0.0451, 0.0187, ...] (384d)
```

## Tips

- **Vector columns** are hidden in `.head` by default. Run `.schema` to see their names, then `.cols col,vector_col` to include one.
- **`.show`** is best for single-record inspection — displays every field on its own line with full content and vector previews.
- **Session state** (`.limit`, `.cols`) persists until you exit. Reset columns with `.cols *`.
- **Tab completion** works for all dot commands, table names, and column names in interactive mode.
- **Ctrl+C** exits the shell.
