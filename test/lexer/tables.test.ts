import assert from 'node:assert/strict';
import { tokenize } from '../../src/lexer/index.js';
import { CONSTRUCTORS, KEYWORDS } from '../../src/lexer/keywords.js';
import { SYMBOLS } from '../../src/lexer/symbols.js';
import { SYNTAX_CLASSES } from '../../src/lexer/syntax-class.js';
import type { SyntaxClass } from '../../src/lexer/syntax-class.js';
import { isTrivia } from '../../src/lexer/token.js';
import type { TokenKind } from '../../src/lexer/token.js';

const kindsClassed = (syntaxClass: SyntaxClass): TokenKind[] => (
  Object.entries(SYNTAX_CLASSES)
    .filter(([, cls]) => cls === syntaxClass)
    .map(([kind]) => kind as TokenKind)
    .sort()
);

const lexOne = (spelling: string): [TokenKind, string][] => (
  tokenize(spelling).tokens
    .filter((tok) => !isTrivia(tok.kind) && tok.kind !== 'EOF')
    .map((tok) => [tok.kind, tok.text])
);

describe('Lexer tables', () => {
  it('lists no symbol after a shorter symbol it starts with', () => {
    const shadowed = SYMBOLS.flatMap(([later], index) => (
      SYMBOLS.slice(0, index).some(([earlier]) => later.startsWith(earlier)) ? [later] : []
    ));
    assert.deepEqual(shadowed, []);
  });

  it('maps keywords to exactly the kinds classed keyword', () => {
    assert.deepEqual([...KEYWORDS.values()].sort(), kindsClassed('keyword'));
  });

  it('maps symbols to exactly the kinds classed punctuation', () => {
    assert.deepEqual(SYMBOLS.map(([, kind]) => kind).sort(), kindsClassed('punctuation'));
  });

  it('lexes every keyword and symbol to its own kind', () => {
    for (const [spelling, kind] of [...KEYWORDS, ...SYMBOLS]) {
      assert.deepEqual(lexOne(spelling), [[kind, spelling]], spelling);
    }
  });

  it('keeps keywords and constructors apart', () => {
    assert.deepEqual([...KEYWORDS.keys()].filter((word) => CONSTRUCTORS.has(word)), []);
  });
});
