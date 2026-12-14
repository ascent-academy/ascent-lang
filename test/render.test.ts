import assert from 'node:assert/strict';
import { renderTerminal } from '../src/errors/render.js';
import { parse } from '../src/parser/index.js';
import { testCapabilities } from './support/test-host.js';

const snippetLines = (src: string): string[] => {
  const [diagnostic] = parse(src, testCapabilities).diagnostics;
  assert.ok(diagnostic !== undefined, 'expected an error');
  const lines = renderTerminal(diagnostic, src, null).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  return lines.slice(2, 4);
};

describe('Terminal rendering', () => {
  it('expands a leading tab and underlines all of the line it starts', () => {
    assert.deepEqual(snippetLines('"""\n    one\n\ttwo\n    """'), ['3 |     two', '  | ^^^^^^^']);
  });

  it('expands a tab inside a line to the next stop and keeps the underline under its span', () => {
    assert.deepEqual(snippetLines('fix\tx = $;'), ['1 | fix x = $;', '  |         ^']);
  });
});
