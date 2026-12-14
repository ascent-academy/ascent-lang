import assert from 'node:assert/strict';
import { tokenize } from '../../src/lexer/index.js';
import { isTrivia } from '../../src/lexer/token.js';
import { syntaxClass } from '../../src/lexer/syntax-class.js';
import type { TokenKind } from '../../src/lexer/token.js';
import type { Span } from '../../src/span.js';
import { elaborate } from '../../src/errors/elaborate.js';
import { parse } from '../../src/parser/index.js';
import { testCapabilities } from '../support/test-host.js';

// The lexer is lossless, so its raw output carries whitespace/comment trivia.
// These tests care about the significant tokens (what the parser sees, once
// TokenStream has filtered trivia), so the helper drops trivia the same way.
function kinds(src: string): TokenKind[] {
  return tokenize(src).tokens
    .filter((tok) => !isTrivia(tok.kind))
    .map((tok) => tok.kind);
}

// The significant tokens (trivia dropped), for tests that index into them.
function significant(src: string) {
  return tokenize(src).tokens.filter((tok) => !isTrivia(tok.kind));
}

function offsets(span: Span): [number, number] {
  return [span.start.offset, span.end.offset];
}

// Each marker as [code, start, end], and each ERROR token as [start, end].
function errorSpans(src: string) {
  const { tokens, errorMarkers } = tokenize(src);
  return {
    markers: errorMarkers.map((marker) => [marker.code, ...offsets(marker.span)]),
    tokens: tokens.filter((tok) => tok.kind === 'ERROR').map((tok) => offsets(tok.span)),
  };
}

describe('Lexer', () => {
  it('returns the same result when called twice on one source', () => {
    const src = 'fix s = "a ${b} c";\n$';
    assert.deepEqual(tokenize(src), tokenize(src));
  });

  it('tokenizes an empty source as just EOF', () => {
    assert.deepEqual(kinds(''), ['EOF']);
  });

  it('tokenizes integer and float literals', () => {
    assert.deepEqual(kinds('42 3.14'), ['INT_LIT', 'FLOAT_LIT', 'EOF']);
  });

  it('tokenizes a string literal with no interpolation as one STR_PART_END', () => {
    const [tok] = tokenize('"hello"').tokens;
    assert.equal(tok?.kind, 'STR_PART_END');
    assert.equal(tok?.value, 'hello');
  });

  it('tokenizes keywords and slots', () => {
    assert.deepEqual(kinds('fix x = 1'), ['KW_FIX', 'SLOT', 'EQUALS', 'INT_LIT', 'EOF']);
  });

  it('tokenizes built-in constructors and type names', () => {
    assert.deepEqual(kinds('True Int'), ['BOOL_LIT', 'TYPE_NAME', 'EOF']);
  });

  it('tokenizes operators and punctuation', () => {
    assert.deepEqual(kinds('== != <= >= ( ) { }'), [
      'EQ_EQ', 'BANG_EQ', 'LT_EQ', 'GT_EQ', 'LPAREN', 'RPAREN', 'LBRACE', 'RBRACE', 'EOF',
    ]);
  });

  it('tokenizes ** as a single STAR_STAR token, not two STARs', () => {
    assert.deepEqual(kinds('2 ** 3'), ['INT_LIT', 'STAR_STAR', 'INT_LIT', 'EOF']);
  });

  it('tokenizes a lone * as STAR', () => {
    assert.deepEqual(kinds('2 * 3'), ['INT_LIT', 'STAR', 'INT_LIT', 'EOF']);
  });

  it('puts the error code on the ERROR token', () => {
    const codeOfFirst = (src: string) => {
      const [tok] = tokenize(src).tokens;
      return tok?.kind === 'ERROR' ? tok.code : tok?.kind;
    };
    assert.deepEqual(
      ['$', '123abc', '.5', '"abc', '"""abc'].map(codeOfFirst),
      ['L0001', 'L0002', 'L0003', 'L0004', 'L0005'],
    );
  });

  it('reports an error marker for an unrecognised character', () => {
    const { tokens, errorMarkers } = tokenize('$');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.equal(errorMarkers[0]?.code, 'L0001');
  });

  it('reads an unrecognised emoji as one ERROR, not two halves', () => {
    const { tokens } = tokenize('😀');
    assert.deepEqual(tokens.map((tok) => [tok.kind, tok.text]), [['ERROR', '😀'], ['EOF', '']]);
    assert.deepEqual(errorSpans('😀').markers, [['L0001', 0, 2]]);
    assert.deepEqual(tokens[1]?.span.start, { offset: 2, line: 1, column: 3 });
  });

  it('offers a normal space in place of a non-breaking one', () => {
    const src = 'fix x = 1';
    assert.deepEqual(errorSpans(src).markers, [['L0001', 3, 4]]);
    const [marker] = tokenize(src).errorMarkers;
    assert.equal(marker && elaborate(marker, src).fix?.replacement, ' ');
  });

  it('reads each of two emoji as its own ERROR', () => {
    assert.deepEqual(errorSpans('😀😀').tokens, [[0, 2], [2, 4]]);
  });

  it('reads an emoji in a string as text', () => {
    const { tokens, errorMarkers } = tokenize('"😀"');
    assert.equal(tokens[0]?.kind, 'STR_PART_END');
    assert.equal(tokens[0]?.value, '😀');
    assert.deepEqual(errorMarkers, []);
  });

  it('resolves an identifier starting with a keyword to a SLOT', () => {
    assert.deepEqual(kinds('divide'), ['SLOT', 'EOF']);
  });

  it('does not consume a dot into a number when no digit follows', () => {
    assert.deepEqual(kinds('3.method()'), [
      'INT_LIT', 'DOT', 'SLOT', 'LPAREN', 'RPAREN', 'EOF',
    ]);
  });

  it('resolves escape sequences in a string literal', () => {
    const [tok] = tokenize(String.raw`"a\nb\tc\\d\"e"`).tokens;
    assert.equal(tok?.kind, 'STR_PART_END');
    assert.equal(tok?.value, 'a\nb\tc\\d"e');
  });

  it('reports L0009 for an unknown escape, keeps it in the value and scans on', () => {
    assert.deepEqual(kinds('"a\\qb" + 1'), ['STR_PART_END', 'PLUS', 'INT_LIT', 'EOF']);
    assert.deepEqual(errorSpans('"a\\qb" + 1').markers, [['L0009', 2, 4]]);
    assert.equal(significant('"a\\qb" + 1')[0]?.value, 'a\\qb');
  });

  it('reports every unknown escape in a string', () => {
    assert.deepEqual(kinds('"\\q\\w"'), ['STR_PART_END', 'EOF']);
    assert.deepEqual(errorSpans('"\\q\\w"').markers.map(([code]) => code), ['L0009', 'L0009']);
  });

  it('reads a backslash at the end of input as part of an unterminated string', () => {
    assert.deepEqual(errorSpans('"abc\\').markers, [['L0004', 0, 5]]);
  });

  it('reads a backslash before a line break as part of an unterminated string', () => {
    const src = '"abc\\\n1';
    assert.deepEqual(errorSpans(src).markers.map(([code]) => code), ['L0004']);
    const one = significant(src).find((tok) => tok.text === '1');
    assert.deepEqual([one?.kind, one?.span.start.line], ['INT_LIT', 2]);
  });

  it('reports L0004 for a string unterminated at EOF', () => {
    const { tokens, errorMarkers } = tokenize('"abc');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.equal(errorMarkers[0]?.code, 'L0004');
  });

  it('reports L0004 for a string unterminated at a newline', () => {
    const { tokens, errorMarkers } = tokenize('"abc\ndef"');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.equal(errorMarkers[0]?.code, 'L0004');
  });

  it('ends an unterminated string before an LF or CRLF line break', () => {
    for (const src of ['"abc\n1', '"abc\r\n1']) {
      assert.deepEqual(errorSpans(src).markers, [['L0004', 0, 4]]);
      assert.equal(significant(src).at(-2)?.kind, 'INT_LIT');
    }
  });

  it('reports L0002 for a number glued to a letter', () => {
    const { tokens, errorMarkers } = tokenize('123abc');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.equal(errorMarkers[0]?.code, 'L0002');
  });

  it('reads a number with a second decimal point as one L0002', () => {
    for (const src of ['1.5.2', '1.2.3.4']) {
      assert.deepEqual(errorSpans(src), { markers: [['L0002', 0, src.length]], tokens: [[0, src.length]] }, src);
    }
  });

  it('reports L0002 for a number with an underscore', () => {
    assert.deepEqual(errorSpans('1_000').markers.map(([code]) => code), ['L0002']);
  });

  it('reads a dot and digits after a name, ), ] or " as a DOT and a number', () => {
    for (const src of ['xs.5', 'f(x).5', 'xs[0].5', '"ab".5']) {
      assert.deepEqual(kinds(src).slice(-3), ['DOT', 'INT_LIT', 'EOF'], src);
      assert.deepEqual(errorSpans(src).markers, [], src);
    }
  });

  it('reports L0003 with the fix 0.5 where a number can start', () => {
    for (const src of ['.5', '(.5)', '1 + .5', 'x = .5']) {
      const { errorMarkers } = tokenize(src);
      const at = src.indexOf('.5');
      assert.deepEqual(errorSpans(src).markers, [['L0003', at, at + 2]], src);
      assert.equal(elaborate(errorMarkers[0]!, src).fix?.replacement, '0.5', src);
    }
  });

  it('reads two dots after a number as a range', () => {
    assert.deepEqual(kinds('0..5'), ['INT_LIT', 'DOTDOT', 'INT_LIT', 'EOF']);
    assert.deepEqual(kinds('1.5..2'), ['FLOAT_LIT', 'DOTDOT', 'INT_LIT', 'EOF']);
  });

  it('reports L0003 for a leading-dot float', () => {
    const { tokens, errorMarkers } = tokenize('.5');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.equal(errorMarkers[0]?.code, 'L0003');
  });

  it('skips a line comment running to end of line', () => {
    assert.deepEqual(kinds('1 # this is a comment\n2'), ['INT_LIT', 'INT_LIT', 'EOF']);
  });

  it('skips a line comment with nothing after it', () => {
    assert.deepEqual(kinds('1 # trailing comment'), ['INT_LIT', 'EOF']);
  });

  it('skips a whole-line comment', () => {
    assert.deepEqual(kinds('# a whole line\n1'), ['INT_LIT', 'EOF']);
  });

  it('skips a mid-line block comment', () => {
    assert.deepEqual(kinds('1 #[ comment ]# + 2'), ['INT_LIT', 'PLUS', 'INT_LIT', 'EOF']);
  });

  it('skips a block comment spanning multiple lines', () => {
    assert.deepEqual(kinds('1 #[ line one\nline two ]# + 2'), ['INT_LIT', 'PLUS', 'INT_LIT', 'EOF']);
  });

  it('skips a nested block comment', () => {
    assert.deepEqual(kinds('1 #[ outer #[ inner ]# still outer ]# + 2'), [
      'INT_LIT', 'PLUS', 'INT_LIT', 'EOF',
    ]);
  });

  it('reports L0008 for a block comment unterminated at EOF, with no ERROR token', () => {
    const { tokens, errorMarkers } = tokenize('1 #[ never closed');
    assert.deepEqual(tokens.map((tok) => tok.kind), ['INT_LIT', 'WHITESPACE', 'BLOCK_COMMENT', 'EOF']);
    assert.deepEqual(errorMarkers.map((marker) => marker.code), ['L0008']);
  });

  it('reports L0008 for a nested block comment missing its outer close', () => {
    const { errorMarkers } = tokenize('#[ outer #[ inner ]# unclosed');
    assert.equal(errorMarkers[0]?.code, 'L0008');
  });
});

describe('Wrong quotes', () => {
  it('reads text in single quotes as one L0010', () => {
    assert.deepEqual(errorSpans("'Ann'"), { markers: [['L0010', 0, 5]], tokens: [[0, 5]] });
  });

  it('reads text in curly quotes as one L0010', () => {
    for (const src of ['“hi”', '‘hi’', '”hi”', '’hi’']) {
      assert.deepEqual(errorSpans(src), { markers: [['L0010', 0, 4]], tokens: [[0, 4]] }, src);
    }
  });

  it('explains single, curly single and curly double quotes differently', () => {
    const explain = (src: string) => {
      const [marker] = tokenize(src).errorMarkers;
      return marker && elaborate(marker, src).explanation;
    };
    const explanations = ["'Ann'", '‘Ann’', '“Ann”', '”Ann”'].map(explain);
    assert.ok(explanations.every((text) => typeof text === 'string'));
    assert.equal(new Set(explanations).size, 4);
  });

  it('reads a quote with no closing quote on its line as one character', () => {
    const src = "x = 'a\ny";
    assert.deepEqual(errorSpans(src).markers, [['L0010', 4, 5]]);
    assert.deepEqual(
      significant(src).filter((tok) => tok.kind === 'SLOT').map((tok) => tok.text),
      ['x', 'a', 'y'],
    );
  });

  it('leaves an apostrophe inside a "..." string alone', () => {
    assert.deepEqual(errorSpans('"it\'s"').markers, []);
  });
});

describe('Non-ASCII names', () => {
  it('reads a name with a non-ASCII letter as one L0011', () => {
    const src = 'fix počet = 1';
    assert.deepEqual(kinds(src), ['KW_FIX', 'ERROR', 'EQUALS', 'INT_LIT', 'EOF']);
    assert.deepEqual(errorSpans(src).markers, [['L0011', 4, 9]]);
  });

  it('covers the whole word wherever the letter is', () => {
    for (const src of ['čas', 'Über', 'x1č2']) {
      const whole = [0, src.length];
      assert.deepEqual(errorSpans(src), { markers: [['L0011', ...whole]], tokens: [whole] }, src);
    }
  });

  it('leaves non-ASCII letters in a string or a comment alone', () => {
    for (const src of ['"počet"', '# počet']) {
      assert.deepEqual(errorSpans(src).markers, [], src);
    }
  });

  it('still reports a character that is no letter as L0001', () => {
    assert.deepEqual(errorSpans('€').markers, [['L0001', 0, 1]]);
  });
});

describe('Interpolation', () => {
  it('tokenizes a single hole as STR_PART, the hole tokens, then STR_PART_END', () => {
    assert.deepEqual(kinds('"Hi ${name}"'), [
      'STR_PART', 'SLOT', 'STR_PART_END', 'EOF',
    ]);
  });

  it('carries the right text in each chunk around a hole', () => {
    const { tokens } = tokenize('"Hi ${name}!"');
    assert.equal(tokens[0]?.value, 'Hi ');
    assert.equal(tokens[2]?.value, '!');
  });

  it('tokenizes multiple holes in one string', () => {
    assert.deepEqual(kinds('"${a} and ${b}"'), [
      'STR_PART', 'SLOT', 'STR_PART', 'SLOT', 'STR_PART_END', 'EOF',
    ]);
  });

  it('does not close the hole on a brace that belongs to a nested block', () => {
    assert.deepEqual(kinds('"${ if (x) { 1 } else { 2 } }"'), [
      'STR_PART',
      'KW_IF', 'LPAREN', 'SLOT', 'RPAREN', 'LBRACE', 'INT_LIT', 'RBRACE',
      'KW_ELSE', 'LBRACE', 'INT_LIT', 'RBRACE',
      'STR_PART_END', 'EOF',
    ]);
  });

  it('tokenizes a string nested inside a hole', () => {
    assert.deepEqual(kinds('"outer ${ "inner" } end"'), [
      'STR_PART', 'STR_PART_END', 'STR_PART_END', 'EOF',
    ]);
  });

  it('treats a lone $ as a literal character', () => {
    const [tok] = tokenize('"$5"').tokens;
    assert.equal(tok?.kind, 'STR_PART_END');
    assert.equal(tok?.value, '$5');
  });

  it('resolves \\$ to a literal $ so it does not start a hole', () => {
    const [tok] = tokenize(String.raw`"\${literal}"`).tokens;
    assert.equal(tok?.kind, 'STR_PART_END');
    assert.equal(tok?.value, '${literal}');
  });

  it('reports L0007 from the ${ of an interpolation unterminated at EOF', () => {
    assert.deepEqual(kinds('"hi ${name'), ['STR_PART', 'SLOT', 'EOF']);
    assert.deepEqual(errorSpans('"hi ${name').markers, [['L0007', 4, 10]]);
  });

  it('ends a hole in a "..." string at the line break, with one L0007', () => {
    const src = 'print("total: ${total");\nfix y = 2;';
    assert.deepEqual(errorSpans(src).markers, [['L0007', 14, 24]]);
    assert.deepEqual(
      significant(src).filter((tok) => tok.span.start.line === 2).map((tok) => tok.kind),
      ['KW_FIX', 'SLOT', 'EQUALS', 'INT_LIT', 'SEMICOLON', 'EOF'],
    );
  });

  it('ends a hole at the line break whatever it holds', () => {
    const cases: [string, [string, number, number]][] = [
      ['"a ${b\n1', ['L0007', 3, 6]],
      ['"${ x # c }"\n1', ['L0007', 1, 12]],
      ['"a ${ "b\n1', ['L0007', 3, 8]],
      ['"a ${ "b ${ "c\n1', ['L0007', 9, 14]],
      ['"${ a \n1', ['L0007', 1, 6]],
      ['"${a \r\n1', ['L0007', 1, 5]],
    ];
    for (const [src, marker] of cases) {
      assert.deepEqual(errorSpans(src).markers, [marker], src);
      assert.equal(significant(src).at(-2)?.kind, 'INT_LIT', src);
    }
  });

  it('reports one L0007 for a hole that spans lines and resumes the String at its }', () => {
    const src = '"${\n 1\n}"';
    assert.deepEqual(errorSpans(src).markers, [['L0007', 1, 3]]);
    assert.deepEqual(kinds(src), ['STR_PART', 'INT_LIT', 'STR_PART_END', 'EOF']);
  });

  it('counts the braces of a hole a line break ended', () => {
    const src = '"${if (c) {\n  1\n} else {\n  2\n}}"';
    assert.deepEqual(errorSpans(src).markers, [['L0007', 1, 11]]);
    assert.equal(kinds(src).at(-2), 'STR_PART_END');
  });

  it('leaves the } of a String inside the ended hole to that String', () => {
    const src = '"a ${\n  "b ${x}"\n}"';
    assert.deepEqual(errorSpans(src).markers, [['L0007', 3, 5]]);
    assert.deepEqual(kinds(src), ['STR_PART', 'STR_PART', 'SLOT', 'STR_PART_END', 'STR_PART_END', 'EOF']);
  });

  it('reads the } of an ended hole as a brace when no " follows on its line', () => {
    const src = '"a ${\n  1\n}\n"b"';
    assert.deepEqual(errorSpans(src).markers, [['L0007', 3, 5]]);
    assert.deepEqual(kinds(src), ['STR_PART', 'INT_LIT', 'RBRACE', 'STR_PART_END', 'EOF']);
    assert.equal(significant(src).at(-2)?.value, 'b');
  });

  it('resumes a String whose hole a line break ended inside a hole of a """ string', () => {
    const cases: [string, [string, number, number]][] = [
      ['"""\n  ${ "a ${\n  x\n  }" }\n  """', ['L0007', 12, 14]],
      ['"""\n  ${ "a ${ {\n  }\n  }" }\n  """', ['L0007', 12, 16]],
    ];
    for (const [src, marker] of cases) {
      assert.deepEqual(errorSpans(src).markers, [marker], src);
      assert.deepEqual(kinds(src).slice(-3), ['STR_PART_END', 'MSTR_PART_END', 'EOF'], src);
    }
  });
});

describe('Multiline strings', () => {
  it('tokenizes an empty multiline string as one MSTR_PART_END', () => {
    const [tok] = tokenize('"""\n"""').tokens;
    assert.equal(tok?.kind, 'MSTR_PART_END');
    assert.equal(tok?.value, '');
  });

  it('does not treat "" (two quotes) as the start of a multiline string', () => {
    assert.deepEqual(kinds('"" "a"'), ['STR_PART_END', 'STR_PART_END', 'EOF']);
  });

  it('keeps a real newline as ordinary content, not a stop condition', () => {
    const [tok] = tokenize('"""\na\nb\n"""').tokens;
    assert.equal(tok?.kind, 'MSTR_PART_END');
    assert.equal(tok?.value, 'a\nb');
  });

  it('reads CRLF as one line break in the value and keeps both in the text', () => {
    const src = '"""\r\na\r\nb\r\n"""';
    const { tokens } = tokenize(src);
    assert.equal(tokens[0]?.value, 'a\nb');
    assert.equal(tokens.map((tok) => tok.text).join(''), src);
  });

  it('keeps a lone CR in the value', () => {
    const [tok] = tokenize('"""\na\rb\n"""').tokens;
    assert.equal(tok?.value, 'a\rb');
  });

  it('reads a backslash before CRLF like one before LF', () => {
    const [tok] = tokenize('"""\na\\\r\nb\n"""').tokens;
    assert.equal(tok?.value, 'a\\\nb');
  });

  it('strips the margin of the closing """ from the value', () => {
    const [tok] = tokenize('"""\n    hi\n    """').tokens;
    assert.equal(tok?.kind, 'MSTR_PART_END');
    assert.equal(tok?.value, 'hi');
  });

  it('reports L0013 for a multiline string that starts and ends on one line', () => {
    assert.deepEqual(errorSpans('"""hello"""').markers, [['L0013', 0, 11]]);
    assert.deepEqual(errorSpans('""""""').markers, [['L0013', 0, 6]]);
  });

  it('reports L0014 on the text after the opening """', () => {
    assert.deepEqual(errorSpans('"""Roses \n  are\n  """').markers, [['L0014', 3, 8]]);
    assert.deepEqual(errorSpans('"""  ${x}\n"""').markers, [['L0014', 5, 9]]);
  });

  it('reports L0015 from the text before the closing """ to its end', () => {
    assert.deepEqual(errorSpans('"""\n  hello\n  world"""').markers, [['L0015', 14, 22]]);
    assert.deepEqual(errorSpans('"""\n  ${\n  x }"""').markers, [['L0015', 11, 17]]);
  });

  it('reports L0014 and L0015 for text on both delimiter lines', () => {
    assert.deepEqual(errorSpans('"""a\nb"""').markers, [['L0014', 3, 4], ['L0015', 5, 9]]);
  });

  it('allows spaces and tabs after the opening """ and leaves them out of the value', () => {
    for (const src of ['""" \t\n  hi\n  """', '"""  \r\n  hi\r\n  """']) {
      assert.equal(tokenize(src).tokens[0]?.value, 'hi', src);
      assert.deepEqual(errorSpans(src).markers, [], src);
    }
    assert.equal(tokenize('"""  \n  """').tokens[0]?.value, '');
  });

  it('drops a closing line of only whitespace right after the opening """', () => {
    assert.equal(tokenize('"""\n  """').tokens[0]?.value, '');
  });

  it('strips a margin of tabs', () => {
    assert.equal(tokenize('"""\n\thello\n\t"""').tokens[0]?.value, 'hello');
    assert.equal(tokenize('"""\n\t\thello\n\t"""').tokens[0]?.value, '\thello');
  });

  it('reports L0012 for a line indented with other whitespace than the margin', () => {
    for (const src of ['"""\n    hello\n\t"""', '"""\n\thello\n    """']) {
      const { errorMarkers } = tokenize(src);
      assert.deepEqual(errorMarkers.map((marker) => [marker.code, marker.span.start.line]), [['L0012', 2]], src);
    }
  });

  it('names the spaces and tabs of the line and of the margin in L0012', () => {
    const cases: [string, Record<string, string>][] = [
      ['"""\n\thello\n    """', { line: 'a tab', margin: '4 spaces' }],
      ['"""\n    hello\n\t"""', { line: '4 spaces', margin: 'a tab' }],
      ['"""\n\t\thello\n  """', { line: '2 tabs', margin: '2 spaces' }],
      ['"""\n  \t  hello\n\t  """', { line: '2 spaces, a tab and then 2 spaces', margin: 'a tab and then 2 spaces' }],
      ['"""\n hello\n  """', { line: 'an unusual space', margin: '2 spaces' }],
    ];
    for (const [src, data] of cases) {
      assert.deepEqual(tokenize(src).errorMarkers.map((marker) => marker.data), [data], src);
    }
  });

  it('still exempts a blank line from the margin', () => {
    const src = '"""\n\tone\n\n\ttwo\n\t"""';
    assert.equal(tokenize(src).tokens[0]?.value, 'one\n\ntwo');
    assert.deepEqual(errorSpans(src).markers, []);
  });

  it('strips the margin from each chunk around a hole', () => {
    const chunks = significant('"""\n  a ${x}\n  b\n  """').filter((tok) => tok.kind.startsWith('MSTR'));
    assert.deepEqual(chunks.map((tok) => tok.value), ['a ', '\nb']);
  });

  it('points L0006 at the whole under-indented line', () => {
    const [marker] = tokenize('fix s = """\n    one\n  two\n    """;').errorMarkers;
    assert.deepEqual(
      [marker?.code, marker?.span.start.line, marker?.span.start.column, marker?.span.end.line, marker?.span.end.column],
      ['L0006', 3, 1, 3, 6],
    );
  });

  it('reports each under-indented line on its own', () => {
    const { errorMarkers } = tokenize('"""\n    one\n  two\n  three\n    """');
    assert.deepEqual(errorMarkers.map((marker) => [marker.code, marker.span.start.line]), [['L0006', 3], ['L0006', 4]]);
  });

  it('finds the under-indented line after a hole', () => {
    const { errorMarkers } = tokenize('"""\n    ${x}\n  two\n    """');
    assert.deepEqual(errorMarkers.map((marker) => [marker.code, marker.span.start.line]), [['L0006', 3]]);
  });

  it('counts a CRLF pair as two characters in the span of an under-indented line', () => {
    assert.deepEqual(errorSpans('"""\r\n    one\r\n  two\r\n    """').markers, [['L0006', 14, 19]]);
  });

  it('reports L0006 from tokenize() alone', () => {
    const { errorMarkers } = tokenize('"""\n    one\n  two\n    """');
    assert.deepEqual(errorMarkers.map((marker) => marker.code), ['L0006']);
  });

  it('reports L0006 together with the other lexical errors', () => {
    const src = 'fix s = """\n    one\n  two\n    """;\nfix t = $;';
    const codes = parse(src, testCapabilities).diagnostics.map((diagnostic) => diagnostic.code);
    assert.deepEqual(codes, ['L0006', 'L0001']);
  });

  it('tokenizes a hole inside a multiline string like a single-line one', () => {
    assert.deepEqual(kinds('"""\nhi ${name}\n"""'), ['MSTR_PART', 'SLOT', 'MSTR_PART_END', 'EOF']);
  });

  it('resolves escapes in the value', () => {
    const [tok] = tokenize('"""\na\\nb\n"""').tokens;
    assert.equal(tok?.kind, 'MSTR_PART_END');
    assert.equal(tok?.value, 'a\nb');
  });

  it('reports L0009 for an unknown escape in a multiline string', () => {
    assert.deepEqual(kinds('"""\na\\qb\n"""'), ['MSTR_PART_END', 'EOF']);
    assert.deepEqual(errorSpans('"""\na\\qb\n"""').markers, [['L0009', 5, 7]]);
  });

  it('reports L0009 on a backslash before a line break in a multiline string', () => {
    assert.deepEqual(errorSpans('"""\na\\\nb\n"""').markers, [['L0009', 5, 6]]);
  });

  it('lets a hole in a multiline string span lines', () => {
    const src = '"""\n${\n x\n}\n"""';
    assert.deepEqual(errorSpans(src).markers, []);
    assert.deepEqual(kinds(src), ['MSTR_PART', 'SLOT', 'MSTR_PART_END', 'EOF']);
  });

  it('ends a "..." string in a multiline hole at the line break, not the hole', () => {
    const src = '"""\n${ "a\n }\n"""';
    assert.deepEqual(errorSpans(src).markers, [['L0004', 7, 9]]);
    assert.deepEqual(kinds(src), ['MSTR_PART', 'ERROR', 'MSTR_PART_END', 'EOF']);
  });

  it('reports L0005 and no L0006 for a multiline string unterminated at EOF', () => {
    const { tokens } = tokenize('"""abc');
    assert.equal(tokens[0]?.kind, 'ERROR');
    assert.deepEqual(errorSpans('"""abc').markers, [['L0005', 0, 6]]);
  });
});

describe('Trivia', () => {
  it('reads a leading byte order mark as whitespace that takes no column', () => {
    const src = '\uFEFFfix x = 1';
    const { tokens, errorMarkers } = tokenize(src);
    assert.deepEqual(errorMarkers, []);
    assert.equal(tokens[0]?.kind, 'WHITESPACE');
    const fix = tokens.find((tok) => tok.kind === 'KW_FIX');
    assert.deepEqual(fix?.span.start, { offset: 1, line: 1, column: 1 });
    assert.equal(tokens.map((tok) => tok.text).join(''), src);
  });

  it('reports a byte order mark anywhere else as L0001', () => {
    assert.deepEqual(errorSpans('fix\uFEFFx').markers, [['L0001', 3, 4]]);
  });

  it('parses a program that starts with a byte order mark', () => {
    assert.deepEqual(parse('\uFEFF1 + 1', testCapabilities).diagnostics, []);
  });

  it('emits a whitespace run as a single WHITESPACE token', () => {
    const raw = tokenize('1  \t 2').tokens.map((tok) => tok.kind);
    assert.deepEqual(raw, ['INT_LIT', 'WHITESPACE', 'INT_LIT', 'EOF']);
  });

  it('emits a line comment as a LINE_COMMENT token, the newline separately', () => {
    const raw = tokenize('1 # note\n2').tokens.map((tok) => tok.kind);
    assert.deepEqual(raw, [
      'INT_LIT', 'WHITESPACE', 'LINE_COMMENT', 'WHITESPACE', 'INT_LIT', 'EOF',
    ]);
  });

  it('emits a block comment as a single BLOCK_COMMENT token', () => {
    const raw = tokenize('1 #[ a #[ b ]# c ]# 2').tokens.map((tok) => tok.kind);
    assert.deepEqual(raw, [
      'INT_LIT', 'WHITESPACE', 'BLOCK_COMMENT', 'WHITESPACE', 'INT_LIT', 'EOF',
    ]);
  });

  it('carries the raw text of a comment in both value and text', () => {
    const [, , comment] = tokenize('1 # hello').tokens;
    assert.equal(comment?.kind, 'LINE_COMMENT');
    assert.equal(comment?.text, '# hello');
    assert.equal(comment?.value, '# hello');
  });
});

describe('Positions', () => {
  // `line:column` of the first token whose text is `text`.
  function lineColumnOf(src: string, text: string): string {
    const start = tokenize(src).tokens.find((tok) => tok.text === text)?.span.start;
    return `${start?.line}:${start?.column}`;
  }

  it('counts lines and columns from 1', () => {
    const src = 'fix x\n  = 1';
    assert.deepEqual(
      ['fix', 'x', '=', '1'].map((text) => lineColumnOf(src, text)),
      ['1:1', '1:5', '2:3', '2:5'],
    );
  });

  it('counts the line breaks inside a block comment', () => {
    assert.equal(lineColumnOf('#[ a\nb ]# x', 'x'), '2:6');
  });

  it('starts a new line after CRLF', () => {
    const two = tokenize('1\r\n2').tokens.find((tok) => tok.text === '2');
    assert.deepEqual(two?.span.start, { offset: 3, line: 2, column: 1 });
  });

  it('counts an emoji as two columns', () => {
    assert.equal(lineColumnOf('"😀" x', 'x'), '1:6');
  });

  it('ends a span just after its last character', () => {
    const [tok] = tokenize('ab').tokens;
    assert.deepEqual(tok?.span, {
      start: { offset: 0, line: 1, column: 1 },
      end: { offset: 2, line: 1, column: 3 },
    });
  });
});

describe('Spans', () => {
  it('starts each string chunk at its first character', () => {
    assert.deepEqual(
      significant('"Hi ${name}!"').map((tok) => offsets(tok.span)),
      [[0, 6], [6, 10], [10, 13], [13, 13]],
    );
  });

  it('starts the first multiline chunk at its opening quotes', () => {
    const chunk = significant('fix s = """\n  hello\n  """').find((tok) => tok.kind === 'MSTR_PART_END');
    assert.deepEqual(chunk?.span.start, { offset: 8, line: 1, column: 9 });
  });

  it('starts an unclosed string\'s marker at its opening quote', () => {
    assert.deepEqual(errorSpans('"a ${b} c\nfix y = 2'), { markers: [['L0004', 0, 9]], tokens: [[6, 9]] });
  });

  it('starts an unclosed multiline string\'s marker at its opening quotes', () => {
    assert.deepEqual(errorSpans('"""a ${b} c'), { markers: [['L0005', 0, 11]], tokens: [[8, 11]] });
  });
});

describe('End of input', () => {
  function endOf(src: string) {
    const { tokens, errorMarkers } = tokenize(src);
    const eof = tokens.at(-1)!.span;
    return {
      furthestEnd: Math.max(...[...tokens, ...errorMarkers].map((item) => item.span.end.offset)),
      eof: [eof.start.offset, eof.end.offset],
    };
  }

  it('keeps a string ending in a backslash inside the source', () => {
    assert.deepEqual(endOf('"abc\\'), { furthestEnd: 5, eof: [5, 5] });
  });

  it('keeps a multiline string ending in a backslash inside the source', () => {
    assert.deepEqual(endOf('"""abc\\'), { furthestEnd: 7, eof: [7, 7] });
  });

  it('reads U+0000 in a string as text', () => {
    const { tokens, errorMarkers } = tokenize('"a\0b"');
    assert.deepEqual(tokens.map((tok) => [tok.kind, tok.value]), [['STR_PART_END', 'a\0b'], ['EOF', '']]);
    assert.deepEqual(errorMarkers, []);
  });

  it('reads U+0000 in a multiline string as text', () => {
    const { tokens, errorMarkers } = tokenize('"""\na\0b\n"""');
    assert.deepEqual(tokens.map((tok) => tok.kind), ['MSTR_PART_END', 'EOF']);
    assert.deepEqual(errorMarkers, []);
  });

  it('reads U+0000 in a line comment as part of the comment', () => {
    const raw = tokenize('# a\0b\n1').tokens.map((tok) => tok.kind);
    assert.deepEqual(raw, ['LINE_COMMENT', 'WHITESPACE', 'INT_LIT', 'EOF']);
  });

  it('reports U+0000 in code as an unrecognised character', () => {
    const { errorMarkers } = tokenize('\0');
    assert.deepEqual(errorMarkers.map((marker) => marker.code), ['L0001']);
  });
});

describe('Losslessness', () => {
  // Concatenating every token's raw `text` must reproduce the source exactly,
  // for any input — well-formed, malformed, or interpolated.
  const sources = [
    '',
    '   ',
    '\n\n',
    'fix x = 1 + 2',
    '  fix x = 1   # trailing\n',
    '1 #[ block ]# 2',
    '"hello world"',
    String.raw`"a\nb\tc\\d\"e"`,
    '"Hi ${name}!"',
    '"${a} and ${b}"',
    '"${ if (x) { 1 } else { 2 } }"',
    '"outer ${ "inner" } end"',
    '"""\n  multi\n  line\n  """',
    '"""\nhi ${who}\n"""',
    // Error-producing inputs: the lexer must still cover every character.
    '$',
    '.5',
    '123abc',
    '"unterminated',
    '"abc\ndef"',
    '"""hi ${who}"""',
    String.raw`"\q"`,
    '"hi ${name',
    '"""abc',
    '1 #[ never closed',
    'ünïcödé $ €',
  ];

  for (const src of sources) {
    it(`reconstructs ${JSON.stringify(src)} from token text`, () => {
      const { tokens } = tokenize(src);
      assert.equal(tokens.map((tok) => tok.text).join(''), src);
      assert.equal(tokens[tokens.length - 1]?.kind, 'EOF');
    });
  }
});

describe('Syntax classes', () => {
  it('classes keywords, including the operator keywords, as keyword', () => {
    for (const src of ['fix', 'if', 'program', 'match', 'div', 'mod', 'and', 'or', 'not']) {
      const [tok] = tokenize(src).tokens;
      assert.equal(syntaxClass(tok!.kind), 'keyword', src);
    }
  });

  it('classes type names and the built-in constructors as type', () => {
    assert.equal(syntaxClass('TYPE_NAME'), 'type');
    for (const src of ['Int', 'True', 'False', 'None', 'Done']) {
      const [tok] = tokenize(src).tokens;
      assert.equal(syntaxClass(tok!.kind), 'type', src);
    }
  });

  it('classes numbers and every string chunk as literal', () => {
    for (const kind of ['INT_LIT', 'FLOAT_LIT', 'STR_PART', 'STR_PART_END', 'MSTR_PART', 'MSTR_PART_END'] as const) {
      assert.equal(syntaxClass(kind), 'literal', kind);
    }
  });

  it('classes operators and delimiters as punctuation', () => {
    const punct: TokenKind[] = [
      'PLUS', 'MINUS', 'STAR', 'STAR_STAR', 'SLASH', 'EQ_EQ', 'BANG_EQ', 'BANG',
      'LT', 'LT_EQ', 'GT', 'GT_EQ', 'ARROW', 'FAT_ARROW', 'DOT', 'DOTDOT', 'COMMA',
      'SEMICOLON', 'COLON', 'EQUALS', 'QUESTION', 'QUESTION_QUESTION', 'PIPE',
      'LPAREN', 'RPAREN', 'LBRACE', 'RBRACE', 'LBRACKET', 'RBRACKET',
    ];
    for (const kind of punct) assert.equal(syntaxClass(kind), 'punctuation', kind);
  });

  it('classes comments as comment and a slot as plain', () => {
    assert.equal(syntaxClass('LINE_COMMENT'), 'comment');
    assert.equal(syntaxClass('BLOCK_COMMENT'), 'comment');
    assert.equal(syntaxClass('SLOT'), 'plain');
  });

  it('classes ERROR as error and renders no class for WHITESPACE / EOF', () => {
    assert.equal(syntaxClass('ERROR'), 'error');
    assert.equal(syntaxClass('WHITESPACE'), null);
    assert.equal(syntaxClass('EOF'), null);
  });

  it('assigns every token of a real program a class (only trivia go unclassed)', () => {
    const src = 'fix n: Int = 3.5 * (a + b);   # note\nprint("x=${n}")';
    for (const tok of tokenize(src).tokens) {
      const cls = syntaxClass(tok.kind);
      if (tok.kind === 'WHITESPACE' || tok.kind === 'EOF') assert.equal(cls, null, tok.kind);
      else assert.notEqual(cls, null, tok.kind);
    }
  });
});
