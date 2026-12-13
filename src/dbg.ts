#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { elaborate } from './errors/elaborate.js';
import type { Marker } from './errors/marker.js';
import { renderTerminal } from './errors/render.js';
import { Lexer } from './lexer/index.js';
import type { Token } from './lexer/token.js';
import { parseTokens } from './parser/index.js';
import { formatStmt } from './parser/printer.js';

const USAGE = 'Usage: ascent-dbg <lex|parse> <file>';

const describeToken = (token: Token): string => {
  if (token.kind === 'ERROR') {
    return `code=${token.code}`;
  }
  return token.value === token.text ? '' : `value=${JSON.stringify(token.value)}`;
};

const widest = (texts: string[]): number => texts.reduce((width, text) => Math.max(width, text.length), 0);

const formatTokens = (tokens: Token[]): string[] => {
  const rows = tokens.map((token) => ({
    position: `${token.span.start.line}:${token.span.start.column}`,
    kind: token.kind,
    text: JSON.stringify(token.text),
    details: describeToken(token),
  }));
  const positionWidth = widest(rows.map((row) => row.position));
  const kindWidth = widest(rows.map((row) => row.kind));
  const textWidth = widest(rows.filter((row) => row.details !== '').map((row) => row.text));
  return rows.map((row) => [
    row.position.padEnd(positionWidth),
    row.kind.padEnd(kindWidth),
    row.text.padEnd(textWidth),
    row.details,
  ].join('  ').trimEnd());
};

const printTokens = (src: string): Marker[] => {
  const { tokens, errorMarkers } = new Lexer(src).tokenize();
  console.log(formatTokens(tokens).join('\n'));
  return errorMarkers;
};

const printTree = (src: string): Marker[] => {
  const lexed = new Lexer(src).tokenize();
  const { program, errorMarkers } = parseTokens(lexed.tokens);
  if (program !== null && program.args.length > 0) {
    console.log(`Program (${program.args.map((arg) => `${arg.name}: ${arg.type}`).join(', ')})`);
  }
  for (const stmt of program?.stmts ?? []) {
    console.log(formatStmt(stmt));
  }
  return [...lexed.errorMarkers, ...errorMarkers];
};

const COMMANDS = new Map([
  ['lex', printTokens],
  ['parse', printTree],
]);

const main = async (): Promise<void> => {
  const [command, filePath] = process.argv.slice(2);
  const run = command === undefined ? undefined : COMMANDS.get(command);
  if (run === undefined || filePath === undefined) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 1;
    return;
  }

  const src = await readFile(filePath, 'utf8');
  const markers = run(src);
  for (const marker of markers) {
    process.stderr.write(`${renderTerminal(elaborate(marker, src), src, filePath)}\n\n`);
  }
  process.exitCode = markers.length > 0 ? 1 : 0;
};

main();
