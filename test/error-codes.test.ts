import assert from 'node:assert/strict';
import { ERRORS } from '../src/errors/index.js';

describe('Error codes', () => {
  const codes = ERRORS.map((entry) => entry.code);

  it('are unique', () => {
    assert.deepEqual(codes.filter((code, index) => codes.indexOf(code) !== index), []);
  });

  it('are a category letter and four digits', () => {
    assert.deepEqual(codes.filter((code) => !/^[LSNTR]\d{4}$/.test(code)), []);
  });
});
