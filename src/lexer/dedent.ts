import type { Marker } from '../errors/marker.js';
import type { Position, Span } from '../span.js';
import { ESCAPES } from './escapes.js';

const DELIMITER = '"""';

export interface RawChunk {
  raw: string;
  lineStarts: Position[];
}

export interface DedentResult {
  texts: string[];
  errors: Marker[];
}

export function dedent(chunks: RawChunk[]): DedentResult {
  const errors: Marker[] = [];
  const raws = chunks.map(c => c.raw);
  const lineStarts = chunks.map(c => c.lineStarts);
  const openingLength = blankOpeningLength(raws[0] ?? '');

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
  if (openingLength !== null) {
    raws[0] = raws[0]!.slice(openingLength + 1);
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

export const checkDelimiterLines = (source: string, span: Span): Marker[] => {
  const lines = source.split('\n');
  if (lines.length === 1) {
    return [{ code: 'L0013', span }];
  }
  const errors: Marker[] = [];
  const opening = lines[0]!.slice(DELIMITER.length);
  if (opening.trim() !== '') {
    const start = shift(span.start, DELIMITER.length + indentOf(opening));
    errors.push({ code: 'L0014', span: { start, end: shift(start, opening.trim().length) } });
  }
  const closing = lines.at(-1)!;
  if (closing.slice(0, -DELIMITER.length).trim() !== '') {
    errors.push({ code: 'L0015', span: { start: shift(span.end, indentOf(closing) - closing.length), end: span.end } });
  }
  return errors;
};

const blankOpeningLength = (raw: string): number | null => {
  const lineBreak = raw.indexOf('\n');
  return lineBreak !== -1 && raw.slice(0, lineBreak).trim() === '' ? lineBreak : null;
};

const indentOf = (line: string): number => line.length - line.trimStart().length;

const stripMargin = (line: string, margin: string, start: Position, errors: Marker[]): string => {
  if (line.trim() === '') {
    return line.length > margin.length ? line.slice(margin.length) : '';
  }
  if (line.startsWith(margin)) {
    return line.slice(margin.length);
  }
  const indent = line.slice(0, indentOf(line));
  const span = spanOfLine(start, line);
  if (margin.startsWith(indent)) {
    errors.push({ code: 'L0006', span });
  } else {
    errors.push({ code: 'L0012', span, data: { line: describeBlanks(indent), margin: describeBlanks(margin) } });
  }
  return line;
};

const BLANK_NAMES: ReadonlyMap<string, readonly [string, string]> = new Map([
  [' ', ['a space', 'spaces']],
  ['\t', ['a tab', 'tabs']],
]);

const describeBlanks = (blanks: string): string => {
  const runs = (blanks.match(/(.)\1*/gs) ?? []).map((run) => {
    const [one, many] = BLANK_NAMES.get(run[0]!) ?? ['an unusual space', 'unusual spaces'];
    return run.length === 1 ? one : `${run.length} ${many}`;
  });
  const last = runs.pop() ?? '';
  return runs.length === 0 ? last : `${runs.join(', ')} and then ${last}`;
};

const spanOfLine = (start: Position, line: string): Span => ({ start, end: shift(start, line.length) });

const shift = (position: Position, columns: number): Position => ({
  offset: position.offset + columns,
  line: position.line,
  column: position.column + columns,
});

const resolveEscapes = (text: string): string => (
  text.replace(/\\(.)/gs, (pair: string, next: string) => ESCAPES.get(next) ?? pair)
);
