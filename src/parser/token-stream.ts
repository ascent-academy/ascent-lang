import type { Token, TokenKind } from '../lexer/token.js';
import type { Span } from '../span.js';
import type { ErrorCode } from '../errors/index.js';
import type { Marker, RelatedMarker } from '../errors/marker.js';
import { isTrivia } from '../lexer/token.js';

export class TokenStream {
  private readonly tokens: Token[];
  private pos: number = 0;

  public readonly errors: Marker[] = [];

  public constructor(tokens: Token[]) {
    this.tokens = tokens.filter(tok => !isTrivia(tok.kind));
  }

  public peek(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1]!;
  }

  public advance(): Token {
    return this.tokens[this.pos++] ?? this.tokens[this.tokens.length - 1]!;
  }

  public peekNext(): Token {
    return this.tokens[this.pos + 1] ?? this.tokens[this.tokens.length - 1]!;
  }

  public report(code: ErrorCode, span: Span, related?: RelatedMarker[]): void {
    const marker: Marker = { code, span };
    if (related !== undefined && related.length > 0) marker.related = related;
    this.errors.push(marker);
  }

  public expect(kind: TokenKind, code: ErrorCode, related?: RelatedMarker[]): Token | null {
    const tok = this.peek();
    if (tok.kind !== kind) {
      this.report(code, tok.span, related);
      return null;
    }
    return this.advance();
  }

  private static readonly STMT_START_KINDS: ReadonlySet<TokenKind> = new Set(['KW_FIX', 'KW_MUT', 'KW_WHILE', 'KW_FOR']);

  private synchronize(sep: TokenKind, close: TokenKind, stopAt?: TokenKind): void {
    while (this.peek().kind !== sep && this.peek().kind !== close && this.peek().kind !== 'EOF') {
      if (stopAt !== undefined && this.peek().kind === stopAt) return;
      if (TokenStream.STMT_START_KINDS.has(this.peek().kind)) return;
      this.advance();
    }
  }

  public parseSeparated<T>(
    parseItem: () => T | null,
    sep: TokenKind,
    close: TokenKind,
    closeCode: ErrorCode,
    recover = false,
    openSpan: Span | null = null,
    stopAt?: TokenKind,
  ): { items: T[]; close: Token } | null {
    const items: T[] = [];
    const atStop = (): boolean => stopAt !== undefined && this.peek().kind === stopAt;
    let stopped = atStop();
    if (this.peek().kind !== close && !stopped) {
      for (; ;) {
        const item = parseItem();
        if (item === null) {
          if (!recover) return null;
          this.synchronize(sep, close, stopAt);
          if (this.peek().kind === close || this.peek().kind === 'EOF') break;
          if (atStop()) { stopped = true; break; }
          if (this.peek().kind === sep) {
            this.advance();
            if (this.peek().kind === close) break;
            if (atStop()) { stopped = true; break; }
          }
          continue;
        }
        items.push(item);
        if (this.peek().kind !== sep) break;
        this.advance();
        if (this.peek().kind === close || this.peek().kind === 'EOF') break;
        if (atStop()) { stopped = true; break; }
      }
    }
    if (stopped) return { items, close: this.peek() };
    const related: RelatedMarker[] = openSpan !== null ? [{ role: 'opener', span: openSpan }] : [];
    const closeTok = this.expect(close, closeCode, related);
    if (closeTok === null) return null;
    return { items, close: closeTok };
  }
}
