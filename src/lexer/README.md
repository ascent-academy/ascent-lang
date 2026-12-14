# Lexer

The lexer turns Ascent source text into tokens for the parser. It is the
first stage of the pipeline, and it is written by hand rather than generated,
for the reasons in [whitepaper
§12](../../docs/ascent-whitepaper.md#12-implementation--build-path):

```text
source -> lexer -> tokens -> parser -> typechecker -> interpreter
```

## Contents

1. [Trying it out](#trying-it-out)
2. [Tokens](#tokens)
3. [The cursor](#the-cursor)
4. [The main loop](#the-main-loop)
5. [Trivia](#trivia)
6. [Numbers, words and symbols](#numbers-words-and-symbols)
7. [Strings](#strings)
8. [Interpolation](#interpolation)
9. [Multiline strings](#multiline-strings)
10. [Errors](#errors)
11. [Making changes](#making-changes)

## Trying it out

`ascent-dbg lex` lists a file's tokens. From the repository root, run it from
the sources with `tsx`:

```bash
echo 'fix total = price * 2;' > example.asc
npx tsx src/dbg.ts lex example.asc
```

```text
1:1   KW_FIX      "fix"
1:4   WHITESPACE  " "
1:5   SLOT        "total"
1:10  WHITESPACE  " "
1:11  EQUALS      "="
1:12  WHITESPACE  " "
1:13  SLOT        "price"
1:18  WHITESPACE  " "
1:19  STAR        "*"
1:20  WHITESPACE  " "
1:21  INT_LIT     "2"
1:22  SEMICOLON   ";"
1:23  WHITESPACE  "\n"
2:1   EOF         ""
```

Each line gives where a token starts, its kind and its `text`. A string
piece also shows its decoded `value`, and an `ERROR` token its `code`. Any
errors follow on stderr, and the command then exits with 1. Edit
`example.asc` to try other input.

To try one line at a time, `npm run dev` starts the REPL. It prints the
tokens of every line typed, leaving out trivia, then the line's tree and
result:

```text
> 1 + 2;
[INT_LIT "1"]  ·  [PLUS "+"]  ·  [INT_LIT "2"]  ·  [SEMICOLON ";"]
Binary +: Int
├─ Lit 1: Int
└─ Lit 2: Int
=> 3
```

Two guarantees shape everything below:

- **Total:** every input tokenizes. Bad input becomes an `ERROR` token and
  lexing continues; the lexer never throws.
- **Lossless:** joining every token's `text` reproduces the source exactly,
  whitespace and comments included.

## Tokens

A `Token` ([`token.ts`](token.ts)) has four fields:

- `kind` - a `TokenKind`, such as `SLOT` (a binding name) or `INT_LIT`.
  `TokenKind` describes every kind in a one-line comment.
- `value` - what the parser reads.
- `text` - the source at `span`.
- `span` - where the token sits: a start and an exclusive end `Position`
  ([`span.ts`](../span.ts)). A `Position` has a 0-based `offset` into the
  source and a 1-based `line` and `column`.

`value` and `text` are the same except for strings, whose `value` is
decoded, and `ERROR` tokens, whose `value` is empty. An `ERROR` token also
carries the `code` of its error ([Errors](#errors)).

## The cursor

`Cursor` ([`cursor.ts`](cursor.ts)) is the only code that reads the source.
It moves forward one character at a time, tracking line and column:

- `peek(n)` looks `n` characters ahead. Past the end it returns
  `END_OF_INPUT`, the empty string. No character equals it, so the end
  marker is out of band: a U+0000 in the source is an ordinary character.
- `advance()` consumes one character and returns it. At the end it returns
  `END_OF_INPUT` and does not move, so no span reaches past the source.
- `match(str)` consumes `str` only if it comes next, and reports whether it
  did.
- `mark()` returns the current `Position`; `spanFrom(start)` makes a `Span`
  from a mark to here.

Every scanner follows one pattern: `mark()` the start, consume characters,
then build the token from that start with `token()`
([The main loop](#the-main-loop)).

Columns count UTF-16 code units, not characters: an emoji advances the
column by 2. This matches the default position encoding of the Language
Server Protocol and is deliberate, not a bug. The one exception is a byte
order mark at the start of the source, which `matchByteOrderMark()` consumes
without moving the column ([Trivia](#trivia)).

## The main loop

`tokenize(src)` makes a `Lexer` for the source and calls its `nextToken()`
until it returns `EOF`. A `Lexer` reads its source once, so the module keeps
the class to itself. Each call scans one token and builds it with
`token(kind, start)`, which takes the `span` from `start` to the cursor and
the `text` from the source at that span. Each token starts where the previous
one ended, so the tokens cover the source without gaps or overlaps. That is
what makes the lexer lossless.

[`index.ts`](index.ts) holds all the scanners. `nextToken()` picks one in
four steps:

1. Inside the text of a string, scan the next piece of it
   ([Interpolation](#interpolation)). This comes before trivia because a
   space or `#` in string text is text.
2. Otherwise, at a line break in a hole of a `"..."` string, end the string
   ([Interpolation](#interpolation)).
3. Otherwise, if whitespace or a comment comes next, scan it
   ([Trivia](#trivia)).
4. Otherwise, `readCode()` picks a scanner by the next character:

| Next input               | Scanner                | Result                         |
| ------------------------ | ---------------------- | ------------------------------ |
| end of input             | `readEof`              | `EOF`                          |
| digit                    | `readNumber`           | `INT_LIT` or `FLOAT_LIT`       |
| letter or `_`            | `readWord`             | a keyword, `SLOT`, `TYPE_NAME` |
| leading `.` then a digit | `readLeadingDotNumber` | error L0003                    |
| `"`                      | `openString`           | string tokens                  |
| `'` or a curly quote     | `readWrongQuotes`      | error L0010                    |
| `}` of an ended hole     | `closeAbandonedHole`   | string tokens or `RBRACE`      |
| `}` that closes a hole   | `closeHole`            | the rest of the string         |
| anything else            | `readSymbol`           | an operator or punctuation     |

## Trivia

Whitespace, line comments (`# ...`) and block comments (`#[ ... ]#`, which
nest) become `WHITESPACE`, `LINE_COMMENT` and `BLOCK_COMMENT` tokens rather
than being skipped. Keeping them lets a syntax highlighter colour the whole
source from the tokens alone, using `syntaxClass`
([`syntax-class.ts`](syntax-class.ts)).

Some editors save UTF-8 with a byte order mark, U+FEFF, as the first
character. There it is a `WHITESPACE` token that takes no column, so
positions match what the editor shows. Anywhere else it is L0001.

The parser never sees trivia: `TokenStream`
([`../parser/token-stream.ts`](../parser/token-stream.ts)) drops it with
`isTrivia()`.

## Numbers, words and symbols

**Numbers.** `readNumber` reads digits, then a `.` and more digits, but only
when a digit follows the `.`. That check keeps `3.abs()` a method call and
`0..n` a range. A number running into letters or `_`, like `1.5x` or
`1_000`, or into a second `.` and digits, like `1.5.2`, is one `ERROR` token
(L0002).

A `.` and a digit with no number before them are a leading `.` only where a
number can start. `followsValue()` checks the character before the `.`:
after a word character, `)`, `]` or `"`, the `.` is a `DOT`, so `xs.5` is a
`DOT` and a `5`, and the parser asks for a method name (S0013). Elsewhere, as
in `x = .5`, it is L0003, whose fix, `0.5`, is then unambiguous.

**Words.** `readWord` reads letters, digits and `_`, where a letter is any
Unicode letter. A name uses only `a`-`z` and `A`-`Z`, so a word with any
other letter, like `počet`, is one `ERROR` (L0011). Otherwise `resolveWord`
([`keywords.ts`](keywords.ts)) classifies the word:

- Uppercase first letter: `True`, `False`, `None` and `Done` are literals;
  anything else is a `TYPE_NAME`.
- Otherwise: a keyword such as `fix` or `if`, or else a `SLOT`.

**Symbols.** `matchSymbol` ([`symbols.ts`](symbols.ts)) tries each entry of
`SYMBOLS` in order. Longer symbols come first, so `**` wins over `*`: the
lexer takes the longest symbol that matches, the rule known as maximal munch.
A character that matches no entry is an `ERROR` (L0001).

## Strings

A string is not a single token. The lexer cuts it at each `${` hole, so the
parser can put the hole's expression between the pieces:

- `STR_PART` - text up to a `${`.
- `STR_PART_END` - text up to the closing `"`.

`"hello"` has no holes, so it is one `STR_PART_END` with the value `hello`.

Text in other quotes, `'...'` or curly ones, is not a string.
`readWrongQuotes` reads it as one `ERROR` (L0010), up to the closing quote
that `WRONG_QUOTES` ([`quotes.ts`](quotes.ts)) pairs with the opening one, if
that is on the same line, and otherwise only the opening quote.

Each piece starts at its first character: the opening `"` for the first
piece, and the `}` that closed the hole before it for the others.
`openChunk` consumes that character before the piece's text.

Escapes ([`escapes.ts`](escapes.ts)) are decoded into `value`; `text` keeps
them as written. `\$` stands for a plain `$`, so `\${` is text, not a hole.
`readEscape` checks each escape: a pair that is no escape, like `\q`, is
L0009 on those two characters, both stay in `value`, and the string goes on.
A line break or the end of input before the closing `"` is L0004, even right
after a `\`. [Interpolation](#interpolation) covers a string inside a hole.

## Interpolation

A space or `#` is text inside a string but code inside a `${ }` hole. The
lexer tracks where it is with `modeStack`, a stack of what are usually
called lexer modes:

- `string` - in the text of a `"..."` string.
- `mstring` - in the text of a `"""..."""` string.
- `interp` - in the code of a `${ }` hole.

With an empty stack or `interp` on top, the lexer reads ordinary code. Here
is `"Hi ${name}!"` step by step:

1. `openString` pushes `string`.
2. `readStringChunk` consumes `"`, reads `Hi `, consumes `${`, pushes
   `interp` and returns a `STR_PART`.
3. With `interp` on top, `name` lexes as ordinary code: a `SLOT`.
4. `closeHole` pops `interp` and goes back to the string.
5. `readStringChunk` consumes `}`, reads `!`, consumes `"`, pops `string`
   and returns a `STR_PART_END`.

The tokens it produces:

```text
STR_PART      value="Hi "   text="\"Hi ${"
SLOT          value="name"  text="name"
STR_PART_END  value="!"     text="}!\""
EOF           value=""      text=""
```

The closing `}` gets no token of its own: it starts the next piece of the
string.

A hole may contain braces, as in `"${ if (x) { 1 } else { 2 } }"`.
`interp.depth` counts them, and only a `}` at depth 0 closes the hole. Since
modes stack, a hole may also contain a string with holes of its own.

The lexer counts braces itself instead of asking the parser where a hole
ends. That keeps it usable without a parser: a highlighter or
`ascent-dbg lex` gets every token of a file that does not parse.

A `"..."` string ends on its line, and so do its holes. At a line break or
the end of input, `popSingleLineStrings` pops modes until the innermost open
string is a `"""` string or none is left. The lexer records one marker: L0007
from the `${` of the innermost hole it popped, otherwise L0004 from the
opening `"`. In `print("total: ${total");` the `"` after `total` opens a
string inside the hole, and the line break ends both with one L0007 on
`${total");`. Whitespace in such a hole stops before the break.

A line break in the hole's own code, as in `print("Total: ${` followed by a
line break, usually means its `}` comes on a later line. `endHoleAtLineEnd`
keeps the ended hole as `abandonedHole`, and braces in the code that
follows count toward it. At its `}`, if a `"` follows on that line,
`closeAbandonedHole` puts the string back, so `}");` reads as the string's
last piece instead of a second error. Otherwise that `}` is an `RBRACE`.

A hole in a `"""` string spans lines like any code. One still open at the
end of input is L0007, from `readEof`.

## Multiline strings

`"""..."""` strings work the same way, with `mstring` mode, and give the same
`STR_PART` and `STR_PART_END` tokens. While `readMultilineChunk` scans a
piece, its text stays raw:

- Line breaks are text. A CRLF pair is one `\n`, so a file saved with
  Windows line endings gives the same string; `text` keeps both characters,
  and a lone `\r` stays as it is.
- Escapes stay as written. A `\` and the character after it are still read
  as a pair, so an escaped `"` or `$` cannot end the string or open a hole.
- `readEscape` still checks each pair, so a pair that is no escape is L0009,
  as in a `"..."` string. Since a line break is text here, a `\` right
  before one is L0009 on the `\` alone.

The `mstring` mode keeps every piece it returns. At the closing `"""`,
`finishMultiline` passes them to `dedent()` ([`dedent.ts`](dedent.ts)) and
writes each piece's final `value` back into its token. The parser then reads
a multiline string like any other.

As in Swift, both `"""` stand on lines of their own. `checkDelimiterLines`,
also in `dedent.ts`, reads the string's source and reports text beside
either:

- L0013 when the string starts and ends on one line, as in `"""hi"""`,
  instead of L0014 and L0015.
- L0014 on the text after the opening `"""`. Spaces and tabs there are
  allowed.
- L0015 from the first character on the closing line that is not a space or
  tab to the end of the `"""`.

The margin is the whitespace before the closing `"""`. For

```ascent
fix s = """
  hello
  """
```

the margin is two spaces, and the one `STR_PART_END` has the value `hello`.
`dedent()` applies these rules:

- The text is the lines between the two `"""` lines. The line break that
  ends the opening line and the one that starts the closing line are not
  part of it, so `"""`, a line break and `  """` make an empty string.
- Every line must start with exactly the margin, and loses it.
- A blank line loses whatever whitespace it has, up to the margin's length.
- A line whose leading whitespace is only a shorter start of the margin is
  L0006. One whose whitespace differs from the margin's, such as a tab where
  the margin has spaces, is L0012, whatever its length.
- Escapes are decoded last, which is what tells a real line break from a
  `\n` escape. A pair that is no escape stays as written.

A missing closing `"""` is L0005, spanning from the opening `"""`, and the
string is not dedented.

## Errors

On bad input the lexer records a `Marker` (`{ code, span }`) in
`errorMarkers` and carries on. The bad characters usually become an `ERROR`
token with the same `code`, so a tool that reads only the tokens, such as the
REPL, can still name the error. Some markers have no `ERROR` token:

- An unclosed block comment (L0008) stays a `BLOCK_COMMENT`.
- An unknown escape (L0009) sits inside a well-formed string piece.
- A line indented wrongly (L0006, L0012) and text beside a `"""` (L0013,
  L0014, L0015) sit inside well-formed multiline pieces.
- An unclosed `${` (L0007) gets no token of its own: its characters already
  belong to earlier tokens. A string piece left open inside it is an `ERROR`
  with code L0007.

A marker is a code and a location. An L0012 marker also carries `data`, the
words that name the spaces and tabs of the line and of the margin, such as
`a tab` and `4 spaces`. The messages users read live in
[`../errors/lexical.yml`](../errors/lexical.yml), and `elaborate()`
([`../errors/elaborate.ts`](../errors/elaborate.ts)) fills them in.
`parse()` ([`../parser/index.ts`](../parser/index.ts)) elaborates lexer
markers and stops before parsing if there are any.

A marker's `span` is what the message points at, so it can start before its
`ERROR` token. L0004, L0005 and L0007 start at the opening `"`, `"""` or
`${`. For `"a ${b} c` followed by a line break, L0004 spans `"a ${b} c`,
while the `ERROR` token spans only `} c`, the piece the lexer was reading.

## Making changes

To add a keyword:

1. Add a `KW_*` kind, with its comment, to `TokenKind` in `token.ts`.
2. Add the kind to `SYNTAX_CLASSES` in `syntax-class.ts`. TypeScript
   requires an entry for every kind.
3. Add its spelling to `KEYWORDS` in `keywords.ts`.

To add an operator, do steps 1 and 2, then add its spelling to `SYMBOLS` in
`symbols.ts`, above any shorter symbol it starts with.

The tests live in three files, and `npm test` runs them with the rest of the
suite:

- [`test/lexer/lexer.test.ts`](../../test/lexer/lexer.test.ts) checks token
  kinds, values, spans and markers for hand-picked inputs.
- [`test/lexer/invariants.test.ts`](../../test/lexer/invariants.test.ts)
  checks the two guarantees and the line and column of every span start on
  20,000 generated inputs, and prints any input that breaks them.
- [`test/lexer/tables.test.ts`](../../test/lexer/tables.test.ts) checks the
  tables against each other. It fails when a keyword or operator kind has no
  row in `KEYWORDS` or `SYMBOLS`, or when a symbol sits below a shorter one it
  starts with.
