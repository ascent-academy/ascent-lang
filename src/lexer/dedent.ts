import type { ErrorCode } from '../errors/index.js';
import type { Position, Span } from '../span.js';
import { ESCAPES } from './escapes.js';

export interface RawChunk {
  raw: string;
  lineStarts: Position[];
}

export interface DedentError {
  code: ErrorCode;
  span: Span;
}

export interface DedentResult {
  texts: string[];
  errors: DedentError[];
}

export function dedent(chunks: RawChunk[]): DedentResult {
  const errors: DedentError[] = [];
  const raws = chunks.map(c => c.raw);
  const lineStarts = chunks.map(c => c.lineStarts);

  let margin = '';
  let closingSharesLine = true;
  if (raws.length > 0) {
    const last = raws[raws.length - 1]!;
    const lastNewline = last.lastIndexOf('\n');
    if (lastNewline !== -1 && last.slice(lastNewline + 1).trim() === '') {
      margin = last.slice(lastNewline + 1);
      raws[raws.length - 1] = last.slice(0, lastNewline);
      closingSharesLine = false;
    }
  }

  let atLineStart = false;
  if (raws.length > 0 && raws[0]!.startsWith('\n')) {
    raws[0] = raws[0]!.slice(1);
    lineStarts[0] = lineStarts[0]!.slice(1);
    atLineStart = true;
  }

  const texts = raws.map((raw, i) => {
    const isLastChunk = i === raws.length - 1;
    const lines = raw.split('\n');
    const dedentedLines = lines.map((line, li) => {
      const isVeryLastLine = isLastChunk && li === lines.length - 1;
      if (isVeryLastLine && closingSharesLine) return line;
      const shouldDedent = li === 0 ? atLineStart : true;
      return shouldDedent ? stripMargin(line, margin, lineStarts[i]![li]!, errors) : line;
    });
    atLineStart = raw.endsWith('\n');
    return resolveEscapes(dedentedLines.join('\n'));
  });

  return { texts, errors };
}

const stripMargin = (line: string, margin: string, start: Position, errors: DedentError[]): string => {
  if (line.trim() === '') {
    return line.length > margin.length ? line.slice(margin.length) : '';
  }
  if (line.startsWith(margin)) {
    return line.slice(margin.length);
  }
  const indent = line.slice(0, line.length - line.trimStart().length);
  errors.push({ code: margin.startsWith(indent) ? 'L0006' : 'L0012', span: spanOfLine(start, line) });
  return line;
};

const spanOfLine = (start: Position, line: string): Span => ({
  start,
  end: { offset: start.offset + line.length, line: start.line, column: start.column + line.length },
});

const resolveEscapes = (text: string): string => (
  text.replace(/\\(.)/gs, (pair: string, next: string) => ESCAPES.get(next) ?? pair)
);
