#!/usr/bin/env node

import * as path from 'path';
import * as fs from 'fs';
import { LanceShell } from './shell';

function usage(): void {
  console.log('Usage: lanceview <path-to-lancedb-directory>');
  console.log('       lanceview .               # use current directory');
  process.exit(1);
}

function isLanceDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((entry) => {
      return entry.endsWith('.lance') && fs.statSync(path.join(dir, entry)).isDirectory();
    });
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));

  if (args.includes('--help') || args.includes('-h')) {
    usage();
  }

  let dbPath: string;
  if (args[0]) {
    dbPath = path.resolve(args[0]);
  } else if (isLanceDir(process.cwd())) {
    dbPath = process.cwd();
  } else {
    usage();
    return;
  }

  const shell = new LanceShell(dbPath);
  await shell.start();
}

main().catch((err) => {
  console.error(`Fatal: ${err.message}`);
  process.exit(1);
});
