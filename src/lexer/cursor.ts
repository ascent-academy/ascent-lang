// Approved

import type { Position, Span } from '../span.js';

export const END_OF_INPUT = '';

const BYTE_ORDER_MARK = '\uFEFF';

export class Cursor {
  private src: string;
  private pos: number = 0;
  private line: number = 1;
  private col: number = 1;

  public constructor(src: string) {
    this.src = src;
  }

  public peek(offset = 0): string {
    return this.src[this.pos + offset] ?? END_OF_INPUT;
  }

  public advance(): string {
    if (this.atEnd()) {
      return END_OF_INPUT;
    }
    const ch = this.peek();
    this.pos++;
    if (ch === '\n') {
      this.line++;
      this.col = 1;
    } else {
      this.col++;
    }
    return ch;
  }

  public matchByteOrderMark(): boolean {
    if (this.pos !== 0 || this.peek() !== BYTE_ORDER_MARK) {
      return false;
    }
    this.pos++;
    return true;
  }

  public atEnd(): boolean {
    return this.pos >= this.src.length;
  }

  public mark(): Position {
    return { offset: this.pos, line: this.line, column: this.col };
  }

  public spanFrom(start: Position): Span {
    return { start, end: this.mark() };
  }

  public match(str: string): boolean {
    if (!this.src.startsWith(str, this.pos)) {
      return false;
    }
    for (let i = 0; i < str.length; i++) {
      this.advance();
    }
    return true;
  }

  public slice(start: Position): string {
    return this.src.slice(start.offset, this.pos);
  }
}
