import assert from 'node:assert/strict';
import { parse } from '../src/parser/index.js';
import { executeProgram } from '../src/interpreter.js';
import { testHost, testCapabilities } from './support/test-host.js';

// Runs a program expected to typecheck and evaluate cleanly, returning the
// String value of its last statement.
async function evalStr(src: string): Promise<string> {
  const { program, diagnostics } = parse(src, testCapabilities);
  assert.deepEqual(diagnostics, [], `unexpected errors: ${diagnostics.map(d => d.code).join(', ')}`);
  assert.ok(program !== null, 'expected the program to typecheck');
  const result = await executeProgram(program, testHost());
  assert.equal(result.kind, 'ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  assert.equal(result.value.type, 'String');
  return (result.value as { type: 'String'; value: string }).value;
}

function errorCodes(src: string): string[] {
  return parse(src, testCapabilities).diagnostics.map(d => d.code);
}

describe('Multiline strings (end-to-end)', () => {
  const workedExample = [
    'fix color = "red";',
    'fix poem = """',
    '    Roses are ${color},',
    '    Ascent is small.',
    '    """;',
    'poem',
  ];

  it('matches design.md\'s own worked example exactly', async () => {
    assert.equal(await evalStr(workedExample.join('\n')), 'Roses are red,\nAscent is small.');
  });

  it('reads the worked example the same with CRLF line endings', async () => {
    assert.equal(await evalStr(workedExample.join('\r\n')), 'Roses are red,\nAscent is small.');
  });

  it('leaves content at margin 0 (closing """ flush left) untouched', async () => {
    const src = [
      '"""',
      'line one',
      'line two',
      '"""',
    ].join('\n');
    assert.equal(await evalStr(src), 'line one\nline two');
  });

  it('exempts a blank line in the middle from the indentation requirement', async () => {
    const src = [
      '"""',
      '    para one',
      '',
      '    para two',
      '    """',
    ].join('\n');
    assert.equal(await evalStr(src), 'para one\n\npara two');
  });

  it('preserves extra indentation beyond the common margin', async () => {
    const src = [
      '"""',
      '    outer',
      '      inner',
      '    """',
    ].join('\n');
    assert.equal(await evalStr(src), 'outer\n  inner');
  });

  it('reports text on either delimiter line, and a string on one line once', () => {
    assert.deepEqual(errorCodes('fix s = """hello\nworld""";'), ['L0014', 'L0015']);
    assert.deepEqual(errorCodes('fix s = """hello""";'), ['L0013']);
  });

  it('resolves escapes after dedent, including \\${ and \\"""', async () => {
    const src = [
      '"""',
      '    literal \\${x} and \\""" done',
      '    """',
    ].join('\n');
    assert.equal(await evalStr(src), 'literal ${x} and """ done');
  });

  it('evaluates a hole inside a multiline string', async () => {
    const src = [
      'fix age = 21;',
      '"""',
      '    age: ${age}',
      '    """',
    ].join('\n');
    assert.equal(await evalStr(src), 'age: 21');
  });

  it('evaluates a nested multiline string inside a hole', async () => {
    const src = [
      '"""',
      '    outer ${',
      '    """',
      '    inner',
      '    """',
      '    } end',
      '    """',
    ].join('\n');
    assert.equal(await evalStr(src), 'outer inner end');
  });

  it('reports L0006 when a line has less indentation than the closing """', async () => {
    const src = [
      '"""',
      '    line one',
      '  line two',
      '    """',
    ].join('\n');
    assert.deepEqual(errorCodes(src), ['L0006']);
  });

  it('says in L0012 what the line and the closing """ are indented with', () => {
    const [diagnostic] = parse('"""\n    line one\n\tline two\n    """', testCapabilities).diagnostics;
    assert.equal(diagnostic?.message, 'This line is indented with a tab, but the closing """ is indented with 4 spaces.');
  });

  it('points a type error at the opening """ of a multiline string', () => {
    const [diagnostic] = parse('fix n: Int = """\n  x\n  """;', testCapabilities).diagnostics;
    assert.equal(diagnostic?.code, 'T0001');
    assert.equal(diagnostic?.span.start.column, 14);
  });

  it('reports an unknown escape together with the other lexical errors', () => {
    assert.deepEqual(errorCodes('fix s = """\n  a\\qb\n  """;\nfix t = $;'), ['L0009', 'L0001']);
  });

  it('does not take a multiline String as a match pattern or a module name', () => {
    assert.deepEqual(errorCodes('match "b" {\n  """\n  b\n  """ -> 1,\n  else -> 0\n};'), ['S0035']);
    assert.deepEqual(errorCodes('import { min } from """\n  math\n  """;'), ['S0041']);
  });

  it('reports L0005 for a multiline string unterminated at EOF', async () => {
    assert.deepEqual(errorCodes('"""abc'), ['L0005']);
  });
});
