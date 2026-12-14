import type { Cursor } from './cursor.js';
import type { ValidKind } from './token.js';

// Longest first, so '**' is tried before '*'.
export const SYMBOLS: ReadonlyArray<readonly [string, ValidKind]> = [
  ['**', 'STAR_STAR'],
  ['->', 'ARROW'],
  ['=>', 'FAT_ARROW'],
  ['==', 'EQ_EQ'],
  ['!=', 'BANG_EQ'],
  ['<=', 'LT_EQ'],
  ['>=', 'GT_EQ'],
  ['..', 'DOTDOT'],
  ['??', 'QUESTION_QUESTION'],
  ['+', 'PLUS'],
  ['-', 'MINUS'],
  ['*', 'STAR'],
  ['/', 'SLASH'],
  ['=', 'EQUALS'],
  ['!', 'BANG'],
  ['<', 'LT'],
  ['>', 'GT'],
  ['.', 'DOT'],
  [':', 'COLON'],
  [',', 'COMMA'],
  [';', 'SEMICOLON'],
  ['(', 'LPAREN'],
  [')', 'RPAREN'],
  ['{', 'LBRACE'],
  ['}', 'RBRACE'],
  ['[', 'LBRACKET'],
  [']', 'RBRACKET'],
  ['?', 'QUESTION'],
  ['|', 'PIPE'],
];

export const matchSymbol = (cursor: Cursor): ValidKind | null => {
  for (const [symbol, kind] of SYMBOLS) {
    if (cursor.match(symbol)) {
      return kind;
    }
  }
  return null;
};
