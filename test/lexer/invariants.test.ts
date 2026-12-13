import assert from 'node:assert/strict';
import { tokenize } from '../../src/lexer/index.js';
import type { LexResult } from '../../src/lexer/index.js';
import type { Token } from '../../src/lexer/token.js';
import type { Position, Span } from '../../src/span.js';
import type { Marker } from '../../src/errors/marker.js';

const SEED = 20261212;
const INPUT_COUNT = 20_000;
const MAX_FRAGMENTS = 20;

const FRAGMENTS = [
  '"', '"""', '${', '{', '}', '#', '#[', ']#', '\\', '\n', '\r\n', '\0', ' ', '\t', "'", '.', '..',
  'a', 'x', 'T', '_', 'fix', '0', '7', '42',
  '+', '-', '*', '**', '/', '=', '==', '!', '!=', '<', '>=', '->', '?', '??', '|', ':', ',', ';',
  '(', ')', '[', ']',
  'é', '😀', '‘', '’', '“', '”', '\uFEFF',
];

// mulberry32
const createRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const generateInputs = (): string[] => {
  const random = createRandom(SEED);
  const pick = (count: number): number => Math.floor(random() * count);
  return Array.from({ length: INPUT_COUNT }, () => (
    Array.from({ length: pick(MAX_FRAGMENTS + 1) }, () => FRAGMENTS[pick(FRAGMENTS.length)]).join('')
  ));
};

const positionAt = (src: string, offset: number): Position => {
  const before = src.slice(0, offset);
  const lineStart = before.lastIndexOf('\n') + 1;
  const byteOrderMark = lineStart === 0 && before.startsWith('\uFEFF') ? 1 : 0;
  return {
    offset,
    line: before.split('\n').length,
    column: offset - lineStart + 1 - byteOrderMark,
  };
};

const tokenizeWithLabel = (src: string, label: string): LexResult => {
  let result: LexResult = { tokens: [], errorMarkers: [] };
  assert.doesNotThrow(() => {
    result = tokenize(src);
  }, label);
  return result;
};

const assertTiling = (src: string, tokens: Token[], label: string): void => {
  const starts = tokens.map((tok) => tok.span.start.offset);
  const ends = tokens.map((tok) => tok.span.end.offset);
  assert.deepEqual(starts, [0, ...ends.slice(0, -1)], `${label}: token starts`);
  assert.equal(ends.at(-1), src.length, `${label}: EOF end`);

  const zeroWidthKinds = tokens
    .filter((tok) => tok.span.start.offset === tok.span.end.offset && tok.kind !== 'EOF')
    .map((tok) => tok.kind);
  assert.deepEqual(zeroWidthKinds, [], `${label}: zero-width kinds`);

  const misplacedKinds = tokens
    .filter((tok) => tok.text !== src.slice(tok.span.start.offset, tok.span.end.offset))
    .map((tok) => tok.kind);
  assert.deepEqual(misplacedKinds, [], `${label}: kinds whose text is not their span`);
};

const contains = (outer: Span, inner: Span): boolean => (
  outer.start.offset <= inner.start.offset && inner.end.offset <= outer.end.offset
);

const assertErrorCodes = (tokens: Token[], markers: Marker[], label: string): void => {
  const uncovered = tokens.flatMap((tok) => (
    tok.kind === 'ERROR' && !markers.some((marker) => marker.code === tok.code && contains(marker.span, tok.span))
      ? [tok.span.start.offset]
      : []
  ));
  assert.deepEqual(uncovered, [], `${label}: ERROR tokens with no marker of their code around them`);
};

const assertInvariants = (src: string): void => {
  const label = JSON.stringify(src);
  const { tokens, errorMarkers } = tokenizeWithLabel(src, label);

  assert.equal(tokens.map((tok) => tok.text).join(''), src, `${label}: joined text`);

  const eofIndexes = tokens.flatMap((tok, index) => (tok.kind === 'EOF' ? [index] : []));
  assert.deepEqual(eofIndexes, [tokens.length - 1], `${label}: EOF indexes`);

  assertTiling(src, tokens, label);
  assertErrorCodes(tokens, errorMarkers, label);

  for (const { span: { start, end } } of [...tokens, ...errorMarkers]) {
    assert.ok(start.offset <= src.length && end.offset <= src.length, `${label}: span past the end`);
    assert.deepEqual(start, positionAt(src, start.offset), `${label}: position`);
  }
};

describe('Lexer invariants', () => {
  it(`hold for ${INPUT_COUNT} generated inputs`, () => {
    for (const src of generateInputs()) {
      assertInvariants(src);
    }
  });
});
