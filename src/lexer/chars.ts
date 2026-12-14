// Approved

export const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

export const isWordStart = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';

export const isWordChar = (ch: string): boolean => isWordStart(ch) || isDigit(ch);

export const isUnicodeLetter = (ch: string): boolean => /\p{L}/u.test(ch);

export const isUpper = (ch: string): boolean => ch >= 'A' && ch <= 'Z';

export const isWhitespace = (ch: string): boolean => (
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
);
