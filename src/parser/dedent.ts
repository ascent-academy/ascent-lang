import type { Span } from '../lexer/token.js';
import { ESCAPES } from '../lexer/escapes.js';

export interface RawChunk {
  raw: string;
  span: Span;
}

export interface DedentError {
  code: string;
  span: Span;
}

export interface DedentResult {
  texts: string[];
  errors: DedentError[];
}

export function dedent(chunks: RawChunk[], margin: number): DedentResult {
  const errors: DedentError[] = [];
  const raws = chunks.map(c => c.raw);

  let atLineStart = false;
  if (raws.length > 0 && raws[0]!.startsWith('\n')) {
    raws[0] = raws[0]!.slice(1);
    atLineStart = true;
  }

  let closingSharesLine = true;
  if (raws.length > 0) {
    const last = raws[raws.length - 1]!;
    const lastNewline = last.lastIndexOf('\n');
    if (lastNewline !== -1 && last.slice(lastNewline + 1).trim() === '') {
      raws[raws.length - 1] = last.slice(0, lastNewline);
      closingSharesLine = false;
    }
  }

  const texts = raws.map((raw, i) => {
    const span = chunks[i]!.span;
    const isLastChunk = i === raws.length - 1;
    const lines = raw.split('\n');
    const dedentedLines = lines.map((line, li) => {
      const isVeryLastLine = isLastChunk && li === lines.length - 1;
      if (isVeryLastLine && closingSharesLine) return line;
      const shouldDedent = li === 0 ? atLineStart : true;
      return shouldDedent ? stripMargin(line, margin, span, errors) : line;
    });
    atLineStart = raw.endsWith('\n');
    return resolveEscapes(dedentedLines.join('\n'), span, errors);
  });

  return { texts, errors };
}

const stripMargin = (line: string, margin: number, span: Span, errors: DedentError[]): string => {
  if (line.trim() === '') {
    return line.length > margin ? line.slice(margin) : '';
  }
  const prefix = line.slice(0, margin);
  if (prefix.length < margin || prefix.trim() !== '') {
    errors.push({ code: 'L0006', span });
    return line;
  }
  return line.slice(margin);
};

const resolveEscapes = (text: string, span: Span, errors: DedentError[]): string => {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    const escaped = ESCAPES.get(text[i] ?? '');
    if (escaped === undefined) {
      errors.push({ code: 'L0001', span });
    } else {
      out += escaped;
    }
  }
  return out;
};
