# Lexer review plan

The changes that came out of the review of `src/lexer/` on 2026-12-12, as a
sequence of small steps. The lexer's two guarantees (total, lossless) hold;
the defects are in string scanning, in how spans are assigned, and in the
messages for the commonest beginner slips. Each step names the defect it
removes and the tests that prove it.

## Conventions

- Steps are committed on the `lexer-review` branch, in order. A step depends
  only on steps before it.
- `npx tsc --noEmit` and `npm test` pass after every commit. `tsc` covers
  `src/` only and the tests run through `tsx` unchecked, so a type-only change
  has no mocha test.
- Tests go in the commit with the code they cover:
  - `test/lexer/lexer.test.ts` - token kinds, values, spans and markers.
  - `test/lexer/invariants.test.ts` - the seeded fuzz test, new in step 1.
  - `test/multiline-strings.test.ts` - multiline strings end to end.
  - `test/snippets/diagnostics/*.asc` - whole programs with a
    `# expect: errors = ...` header.
- Test inputs below are JavaScript string literals. Spans are `[start,end)`
  offsets.
- After editing a `src/errors/*.yml` file, run `npm run generate` and commit
  `src/errors/index.ts` with it.
- Error codes are append-only. The numbers below assume the steps run in
  order; otherwise take the next free code.
- Explanations go in [`src/lexer/README.md`](../src/lexer/README.md), not in
  code comments.
- Every step ends with the same two commits: tick the step here and note
  anything built differently, then bring the docs in line with the code.
  Replace outdated text instead of adding beside it. Skip the docs commit when
  the step makes nothing in the docs wrong.

## Foundations

### [x] 1. Pin the invariants with a fuzz test and position tests

No test asserts a line or column, and the two guarantees are tested by a fixed
list of examples. This step adds the safety net every later step leans on. It
changes no lexer code.

Commits:

1. `test: fuzz the lexer against its invariants` - new
   `test/lexer/invariants.test.ts`: a seeded generator builds 20,000 inputs
   from the fragments `"`, `"""`, `${`, `{`, `}`, `#`, `#[`, `]#`, `\`,
   `\n`, `\r\n`, U+0000, space, tab, `'`, `.`, `..`, letters, digits,
   operators, `é` and `😀`. A failure prints the input with `JSON.stringify`.
2. `test: assert token positions` - line and column cases in
   `test/lexer/lexer.test.ts`.
3. Mark step 1 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "Making changes" names both test files.

Tests:

- For every fuzz input: `tokenize()` does not throw; the joined `text` equals
  the source; there is exactly one `EOF` and it is last; only `ERROR` and
  `EOF` tokens have empty `text`; every token and marker span starts at the
  `line` and `column` recomputed from its `offset`.
- `'fix x\n  = 1'`: `fix` at 1:1, `x` at 1:5, `=` at 2:3, `1` at 2:5.
- `'#[ a\nb ]# x'`: `x` at 2:6.
- `'1\r\n2'`: `2` at 2:1, offset 3.
- `'"😀" x'`: `x` at 1:6, because the emoji takes two columns.
- `'ab'`: span `[0,2)`, end at 1:3.

Done when: the new tests pass against the unchanged lexer in under a second.

Built differently: the position check needs no "inside the source"
qualifier. `advance()` past the end still moves the column by one, so a
position past the end matches the recomputed one.

### [x] 2. Keep the end of input out of band in `Cursor`

`Cursor.peek()` returns `'\0'` past the end, so a real U+0000 in the source
reads as the end of input: inside `"""` it reports a false L0005 and the rest
of the string lexes as code. `Cursor.advance()` also moves past the end, so
`"abc\` yields a span of `[0,6)` on a five-character source.

Commits:

1. `fix: stop Cursor.advance at the end of input` - `advance()` at the end
   returns the end marker and does not move.
2. `fix: use an end marker no character can equal` - `cursor.ts` exports
   `END_OF_INPUT = ''`; `peek()` returns it past the end; `readTrivia`,
   `readStringChunk` and `readMultilineChunk` compare against it.
3. Mark step 2 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "The cursor" describes the end marker.

Tests:

- `'"abc\\'`: no token or marker span ends past offset 5; `EOF` is `[5,5)`.
- `'"""abc\\'`: the same with offset 7.
- `'"a\0b"'`: one `STR_PART_END` whose value holds the U+0000; no markers.
- `'"""a\0b"""'`: one `MSTR_PART_END`; no markers.
- `'# a\0b\n1'`: kinds `LINE_COMMENT`, `WHITESPACE`, `INT_LIT`, `EOF`.
- `'\0'` in code: one L0001.
- Fuzz: no span offset exceeds `src.length`.

Done when: the fuzz test passes with the new invariant.

### [x] 3. Type the error codes

`Marker.code` is a `string`, so a mistyped code compiles and is found only
when `elaborate()` throws. This step touches the parser and checker
signatures as well as the lexer.

Commits:

1. `feat: generate an ErrorCode union` - `scripts/gen-errors.ts` emits
   `export type ErrorCode = 'L0001' | ...` and keys `byCode` by it.
2. `refactor: type error code parameters as ErrorCode` - `Marker.code`,
   `Diagnostic.code`, `Lexer.error`, `TokenStream.report`, `expect` and
   `parseSeparated`, `parseBindTarget`, `DedentError.code`, and whatever
   else `grep -rn "ode: string" src` lists. Remove the runtime typo guard
   in `elaborate()` if the typed `byCode` makes it unreachable.
3. Mark step 3 done in `docs/lexer-review.md`.
4. Update `CLAUDE.md`: the diagnostics section says codes are typed.

Tests:

- New `test/error-codes.test.ts`: every code in `ERRORS` is unique and
  matches `/^[LSNTR]\d{4}$/`.
- No mocha test covers the union itself; `tsc` does.

Done when: changing `'L0008'` to `'L0080'` in `skipBlockComment` fails
`npx tsc --noEmit`, and `npm run generate && git diff --exit-code
src/errors/index.ts` is clean.

Built differently: `byCode` is a `Record<ErrorCode, ErrorEntry>` instead of
a `Map`, whose `get()` would still return `undefined` to the compiler. The
typo guard went with it. `ErrorEntry.code` is an `ErrorCode` too, and
`src/lib.ts` exports the type. `tsc` found two codes the grep missed, both
inferred as `string`: `check()`'s default `code` and a `let code` in
`synth.ts`.

### [x] 4. Make a token's span the source it covers

A token's `span` and `text` disagree in three places, so the README has to
explain a `RawToken`, a `prevEnd` and a `startOverride`:

- The first multiline chunk's span starts after the opening `"""`, while a
  single-line chunk's span includes its `"`. A multiline literal's AST span
  therefore starts three characters late.
- The chunk after a hole excludes the `}` its `text` contains.
- An `ERROR` token's span reaches back to an earlier opener.

After this step a token's span is exactly its extent, and the range a
diagnostic points at lives on the `Marker` alone.

Commits:

1. `refactor: give every mode frame its start position` - the `string` frame
   gains `start`; `nextToken` passes the frame to `readStringChunk` and
   `readMultilineChunk`; the unreachable fallback in `readMultilineChunk`
   goes.
2. `fix: start a string chunk's span at its first character` - a chunk after
   a hole starts at the `}`, the first multiline chunk at its `"""`;
   `startOverride` goes.
3. `refactor: separate a marker's span from its token's` - `error()` splits
   into `report(code, span)` and an `ERROR` token built from its own start.
   L0004, L0005 and L0007 markers start at the opening `"`, `"""` or `${`.
   An unclosed hole at the end of input records its marker and emits no
   zero-width `ERROR` token.
4. `refactor: derive text from span` - `token()` slices `text`; `RawToken`,
   `prevEnd` and `Cursor.sliceRange` go.
5. Mark step 4 done in `docs/lexer-review.md`.
6. Update `src/lexer/README.md`: "The main loop", "Strings" and "Errors" lose
   `RawToken`, `startOverride` and the span-reaches-back paragraph; "Tokens"
   states that `text` is the source at `span`.

Tests:

- `'"Hi ${name}!"'`: spans `[0,6)`, `[6,10)`, `[10,13)`.
- `'fix s = """\n  hello\n  """'`: the `MSTR_PART_END` starts at offset 8,
  1:9.
- `'"a ${b} c\nfix y = 2'`: one marker, L0004, `[0,9)`; the `ERROR` token is
  `[6,9)`.
- `'"hi ${name'`: kinds `STR_PART`, `SLOT`, `EOF`; one marker, L0007,
  `[4,10)`. The existing L0007 test changes with it.
- `'"""a ${b} c'`: one marker, L0005, `[0,11)`; the `ERROR` token is
  `[8,11)`.
- `'fix n: Int = """x""";'` through `parse()`: the T0001 span starts at
  column 14, not 17.
- Fuzz: the first token starts at 0; each token starts where the previous
  one ended; `EOF` ends at `src.length`; every token's `text` equals
  `src.slice(span.start.offset, span.end.offset)`; only `EOF` is zero-width.

Done when: the fuzz test passes with the tiling invariant.

Built differently:

- `startOverride` goes because each chunk reader consumes the delimiter its
  chunk starts at, the opening quotes or the `}`, in `openChunk`.
  `openString` and `closeHole` only push or pop a frame and call
  `nextToken`.
- `readStringChunk` takes its frame from commit 2, not commit 1:
  `noUnusedParameters` rejects it while unused.
- `error(code, start, markerStart = start)` stays beside `report()`: it
  records the marker and returns the `ERROR` token. `skipBlockComment`
  already calls `report()`.
- The fuzz tiling checks land in commit 3, where they first hold, and
  replace step 1's check that only `ERROR` and `EOF` have empty `text`.
- The REPL's token line no longer shows L0007; its diagnostic still prints.

### [x] 5. Put the error code on `ERROR` tokens

The REPL pairs `ERROR` tokens with markers by index, which is right only
while every marker without a token comes last. Steps 7 and 10 break that.

Commits:

1. `refactor: make Token a union with a coded ERROR variant` - the `ERROR`
   variant carries `code: ErrorCode`; `skipBlockComment` becomes
   `readBlockComment` and calls `report()`. `dedentMargin` stays optional on
   the other variant until step 14 removes it.
2. `fix: read the error code off the token in the REPL` - `src/index.ts`
   drops `markerIndex`.
3. Mark step 5 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "Tokens" and "Errors" describe `code`.

Tests:

- `'$'`, `'123abc'`, `'.5'`, `'"abc'`, `'"""abc'`: the first token is an
  `ERROR` with code L0001, L0002, L0003, L0004 and L0005.
- `'1 #[ never closed'`: no `ERROR` token; one marker, L0008.
- Fuzz: every `ERROR` token has a `code`, and a marker with that code has a
  span containing the token's span.

Done when: `printf '$ 1\n' | npx tsx src/index.ts` still prints
`[L0001]  ·  [INT_LIT "1"]`.

Built differently: the variants are named `ErrorToken` and `ValidToken`, and
`ValidKind`, every kind but `ERROR`, types the keyword and symbol tables,
`resolveWord`, `matchSymbol` and `token()`. `token()` returns a `ValidToken`
so `MSTR_PART_END` can spread it. `readBlockComment` returns its own
`BLOCK_COMMENT` token; the `report()` call was already there from step 4.

## Correctness

### [x] 6. Read CRLF as one line break in multiline strings

`readMultilineChunk` copies `\r` into `value` and `dedent()` recognises only
`\n`. The same program gives a different string in a CRLF file: the line
break after the opening `"""` is kept and every line ends in `\r`.

Commits:

1. `fix: read CRLF as one line break in multiline string values` -
   `readMultilineChunk` adds `\n` to `value` for a `\r\n` pair; `text` keeps
   both characters.
2. Mark step 6 done in `docs/lexer-review.md`.
3. Update `src/lexer/README.md`: "Multiline strings" states the rule.

Tests:

- `'"""a\r\nb"""'`: value `'a\nb'`; the joined `text` still equals the
  source.
- `'"""a\rb"""'`: a lone `\r` stays in the value.
- In `test/multiline-strings.test.ts`: the worked example joined with
  `'\r\n'` evaluates to `'Roses are red,\nAscent is small.'`, the same as
  with `'\n'`.

Done when: a program holding `fix s = """`, `  hi`, `  """;` and
`print("${s.length()}");` prints `2` with either line ending. Today the CRLF
file prints `4`.

Built differently: the rule also covers the character after a `\`, so a `\`
before CRLF reads like one before LF. An extra lexer test pins it.

### [x] 7. Give unknown escapes their own error and keep scanning

`"a\qb"` is abandoned at `\q`: `b` lexes as a name and the closing `"` opens
a second, "unterminated" string. The message is L0001's "I don't recognise
'"a\q' here". A bad escape in a `"""` string is found only by the parser, in
a later round than every other lexical error.

Commits:

1. `feat: add L0009 unknown-escape` - `src/errors/lexical.yml`; the
   explanation lists `\n`, `\t`, `\r`, `\"`, `\\` and `\$`. No fix: the
   intended character is a guess.
2. `fix: report an unknown escape and keep scanning the string` - one helper
   validates an escape for both string kinds. The marker spans the `\` and
   the character after it, both stay in `value`, and the token stays a string
   chunk. A `\` before a line break or the end of input is not an escape: a
   single-line string reports L0004 alone, a multiline string reports L0009
   on the `\`.
3. `refactor: drop escape errors from dedent` - `resolveEscapes` passes an
   unknown pair through; `dedent()` reports L0006 only.
4. Mark step 7 done in `docs/lexer-review.md`.
5. Update `src/lexer/README.md`: "Strings" and "Multiline strings" name
   L0009; "Errors" says a marker can sit inside a well-formed token.

Tests:

- `'"a\\qb" + 1'`: kinds `STR_PART_END`, `PLUS`, `INT_LIT`, `EOF`; one
  marker, L0009, `[2,4)`. The existing unknown-escape test changes with it.
- `'"\\q\\w"'`: one string token, two L0009 markers.
- `'"abc\\'`: one marker, L0004, `[0,5)`.
- `'"abc\\\n1'`: one marker, L0004; `1` on line 2 is an `INT_LIT`.
- `'"""a\\qb"""'`: one `MSTR_PART_END`; one marker, L0009, `[4,6)`.
- `'"""a\\\nb"""'`: one marker, L0009, spanning the `\` alone.
- `parse()` of `'fix s = """\n  a\\qb\n  """;\nfix t = $;'` reports L0009
  and L0001 in one call. Today it reports L0001 only.
- New `test/snippets/diagnostics/unknown-escape.asc` expecting L0009.

Done when: a file holding `fix s = "a\qb";` reports one error, underlining
`\q`.

Built differently:

- L0009 has a variant for a lone `\`, the marker on a `\` before a line
  break in a multiline string, so its message doesn't ask what `'\'` stands
  for. The example pair is `"C:\\Users"` and `"C:\Users"`.
- A CRLF after a `\` counts as a line break, as in step 6.
- At the end of input, a multiline string reports L0009 on a trailing `\`
  as well as L0005, reading the rule above literally.
- `resolveEscapes` is now one `replace` call.

### [x] 8. Report a malformed number once, with a fix only when it is certain

`1.5.2` lexes as `1.5` followed by L0003 on `.2`, whose fix "Write '0.2'"
produces `1.50.2`. `xs.5` gets the same error and fix.

Commits:

1. `fix: read a number with a second decimal point as one error` -
   `readNumber` consumes every further `.` and digit run into one L0002
   token. L0002's text in `lexical.yml` stops saying "letters", which is also
   wrong for `1_000`.
2. `fix: report a leading-dot number only where a number can start` -
   `readCode` checks the character before the `.` with `peek(-1)`. After a
   word character, `)`, `]` or `"` the `.` is a `DOT`, and the parser reports
   S0013.
3. Mark step 8 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "Numbers" and the scanner table.

Tests:

- `'1.5.2'`: one `ERROR`, `[0,5)`, L0002; no L0003. `'1.2.3.4'` likewise.
- `'xs.5'`, `'f(x).5'`, `'xs[0].5'`: a `DOT` then an `INT_LIT`; no markers.
- `'.5'`, `'(.5)'`, `'1 + .5'`, `'x = .5'`: L0003 on `.5`, and `elaborate()`
  gives the replacement `0.5`.
- `'0..5'`, `'1.5..2'`, `'3.abs()'`: unchanged.
- `'1_000'`: L0002.
- `parse()` of `'fix xs = [1];\nfix a = xs.5;'` reports S0013.

Done when: a file holding `fix a = 1.5.2;` reports one L0002 and offers no
fix.

Built differently: the `peek(-1)` check is a `followsValue()` helper. The
`parse()` case is the snippet `test/snippets/diagnostics/dot-number.asc`, and
the `DOT` test also covers `'"ab".5'`.

### [x] 9. Consume an unknown character by code point

`readSymbol` advances one UTF-16 unit, so `😀` outside a string becomes two
L0001 errors, each showing half a surrogate pair.

Commits:

1. `fix: consume an unknown character as one code point` - `readSymbol`
   takes both halves of a surrogate pair. Columns still count UTF-16 units.
2. Mark step 9 done in `docs/lexer-review.md`.
3. Skip the docs commit: the README's column rule still holds.

Tests:

- `'😀'`: one `ERROR` with text `'😀'`; one marker, L0001, `[0,2)`; `EOF` at
  1:3.
- `'😀😀'`: two `ERROR` tokens.
- `'"😀"'`: one `STR_PART_END` with value `'😀'`; no markers.

Done when: a file holding `fix x = 😀;` reports one error that prints the
emoji.

Built differently: `readSymbol` calls a `consumeCodePoint()` helper. A lone
surrogate still takes one unit.

### [x] 10. End a single-line string and its holes at the line break

A missing `}` in `print("total: ${total");` gives two errors. The first is
L0004 on `");`, because the `"` inside the open hole starts a new string. The
second is L0007, running to the end of the file. The whitepaper calls a
`"..."` string strictly single-line so that this typo is caught at the end of
its line.

Commits:

1. `fix: end a single-line string and its holes at the line break` - at a
   line break or the end of input, the lexer pops every open single-line
   string and every hole inside one, and records one marker: L0007 for the
   innermost hole it popped, otherwise L0004. Whitespace in such a hole stops
   before the `\n`. A hole in a `"""` string still spans lines, and so is
   never popped here. L0007's explanation in `lexical.yml` stops saying "the
   program ends".
2. Mark step 10 done in `docs/lexer-review.md`.
3. Update `src/lexer/README.md`: "Interpolation" states the rule and drops
   the paragraph on `readEof` emptying the stack.

Tests:

- `'print("total: ${total");\nfix y = 2;'`: one marker, L0007, `[14,24)`;
  line 2 lexes as `KW_FIX`, `SLOT`, `EQUALS`, `INT_LIT`, `SEMICOLON`.
- `'"a ${b\n1'`: one marker, L0007, `[3,6)`; `1` is an `INT_LIT`.
- `'"${ x # c }"\n1'`: one marker, L0007, on line 1; `1` is an `INT_LIT`.
- `'"a ${ "b\n1'`: one marker, L0007.
- `'"abc\n1'`: one marker, L0004.
- `'"${\n 1\n}"'`: L0007. This is valid today.
- `'"""${\n x\n}"""'`: no markers.
- `'"""${ "a\n }"""'`: one marker, L0004, and an `MSTR_PART_END` follows.
- Fuzz still passes.

Done when: a file holding the `print` line above and `fix y = 2;` reports one
error, underlining `${total");`.

Built differently: a line ends before a `\n`, a `\r\n` pair or the end of
input, as `atLineEnd()` already decides for escapes, so neither marker takes
in a CR. `readEof` stops emptying the stack, which did nothing since
`tokenize()` stops at `EOF`. `'"${\n 1\n}"'` gives L0007 and then L0004: after
the break, `}"` is code and its `"` opens a string that never closes. Extra
tests cover whitespace and CRLF before the break, and two nested holes.

## Learner-facing diagnostics

### [x] 11. Explain wrong quotes, invisible spaces and the byte order mark

`'Ann'` gives two L0001 errors whose explanation is about symbols. Curly
quotes pasted from slides do the same. A UTF-8 file saved with a byte order
mark fails at 1:1 on a character nobody can see, as does a non-breaking space
pasted from a web page.

Commits:

1. `feat: report text in the wrong quotes as one error` - new L0010
   `wrong-quotes`, with variants by `startsWith` for `'`, `‘` and `“`. A new
   scanner starts at `'`, `‘`, `’`, `“` or `”` and consumes up to the matching
   closing quote on the same line, or the one character when there is none.
2. `feat: read a leading byte order mark as whitespace` - U+FEFF at offset 0
   is a `WHITESPACE` token that takes no column.
3. `feat: explain a non-breaking space` - an L0001 variant for U+00A0 with
   the fix "replace with a normal space".
4. `chore: remove the unreachable '!' variant of L0001` - `!` lexes as
   `BANG`.
5. Mark step 11 done in `docs/lexer-review.md`.
6. Update `src/lexer/README.md`: the scanner table gains the new scanner;
   "Trivia" mentions the mark.

Tests:

- `"'Ann'"`: one `ERROR`, `[0,5)`, L0010. `parse()` of `"fix name = 'Ann';"`
  reports L0010 once.
- `'“hi”'`: one `ERROR`, `[0,4)`, L0010.
- `elaborate()` gives `"'Ann'"` and `'“hi”'` different explanations.
- `"x = 'a\ny"`: L0010 at `[4,5)`; `a` and `y` are `SLOT` tokens.
- `'"it\'s"'`: no markers.
- `'﻿fix x = 1'`: no markers; the first token is `WHITESPACE`; `fix` is
  at offset 1, 1:1; the joined `text` equals the source.
- `'fix﻿x'`: one L0001.
- `parse()` of `'﻿1 + 1'` has no diagnostics.
- `'fix x = 1'`: one marker, L0001, `[3,4)`; `elaborate()` gives the
  replacement `' '`.
- New `test/snippets/diagnostics/single-quotes.asc` expecting L0010.

Done when: a file saved as UTF-8 with a byte order mark runs.

Built differently: the quote pairs are `WRONG_QUOTES` in a new `quotes.ts`,
where `’` and `”` close themselves. The base L0010 text covers curly quotes in
general, which is what `’` and `”` openers get. L0010 has no fix:
`lexical.yml` says why. The mark is consumed by `Cursor.matchByteOrderMark()`.
The fuzz test gained the curly quotes and U+FEFF as fragments, and its
position check the mark's column rule. The `parse()` case for `'Ann'` is the
snippet.

### [x] 12. Report a name with a non-ASCII letter as one error

`fix počet = 1` reports L0001 on `č` and splits the name into `po` and `et`.
The explanation says Ascent is built from letters, and `č` is one.

Commits:

1. `feat: add L0011 non-ascii-name` - `lexical.yml`; the explanation says a
   name uses `a`-`z`, `A`-`Z`, digits and `_`.
2. `fix: read a word with a non-ASCII letter as one error` - `chars.ts` gains
   a Unicode letter test; `readCode` sends such a letter to `readWord`, which
   consumes the whole word as one L0011 `ERROR`.
3. Mark step 12 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "Words".

Tests:

- `'fix počet = 1'`: kinds `KW_FIX`, `ERROR`, `EQUALS`, `INT_LIT`, `EOF`; one
  marker, L0011, `[4,9)`.
- `'čas'`, `'Über'`, `'x1č2'`: one L0011 covering the whole word.
- `'"počet"'` and `'# počet'`: no markers.
- `'€'`: L0001.
- New `test/snippets/diagnostics/non-ascii-name.asc` expecting L0011.

Done when: a file holding `fix počet = 1;` reports one error, underlining
`počet`.

Built differently: `isUnicodeLetter` tests `\p{L}` on one UTF-16 unit. A
letter outside the Basic Multilingual Plane, like `𝑥`, is still L0001, and a
combining mark still ends a word, so a decomposed `č` (`c` and U+030C) splits
the name as before.

## Architecture

### [x] 14. Finish multiline strings in the lexer

The lexer hands the parser raw multiline chunks and a `dedentMargin`, and
`src/parser/dedent.ts` strips the margin and decodes escapes. L0006 is
therefore raised by the parser, after `parse()` has already returned on any
lexer error, and a tool that calls the lexer alone never sees it.

Commits:

1. `refactor: move dedent.ts into the lexer` - `src/parser/dedent.ts` becomes
   `src/lexer/dedent.ts`; imports only.
2. `refactor: finish multiline strings in the lexer` - the `mstring` frame
   collects its chunk tokens. At the closing `"""` the lexer runs `dedent()`,
   writes the final values into those tokens and records the L0006 markers.
   `dedentMargin` leaves `Token`.
3. `refactor: parse both string kinds with parseStringTemplate` -
   `parseMultilineStringTemplate` goes.
4. Mark step 14 done in `docs/lexer-review.md`.
5. Update `src/lexer/README.md`: rewrite "Multiline strings"; "Tokens" drops
   `dedentMargin`. Update `CLAUDE.md`: the lexer and parser bullets.

Tests:

- `'"""\n    hi\n    """'`: one `MSTR_PART_END` with value `'hi'`. This
  replaces the `dedentMargin` test.
- `'"""\n  a ${x}\n  b\n  """'`: chunk values `'a '` and `'\nb'`.
- `String.raw`-quoted `"""a\nb"""`: value `'a\nb'` with a real line break.
  The existing raw-escape test changes with it.
- `'"""\n    one\n  two\n    """'`: `tokenize()` alone returns an L0006
  marker.
- `parse()` of `'fix s = """\n    one\n  two\n    """;\nfix t = $;'` reports
  L0006 and L0001 in one call.
- `'"""abc'`: L0005; no L0006.
- `test/multiline-strings.test.ts` passes unchanged, and the fuzz test still
  passes.

Done when: `grep -rn dedent src/parser` prints nothing.

Built differently: in commit 2 the parser takes the chunk values as they are,
since `dedentMargin` is gone; commit 3 then removes its function. The lexer
calls `dedent()` from `finishMultiline()`, and `dedent()` itself is
unchanged. The `parse()` case is in `test/lexer/lexer.test.ts`. The docs
commit also moves `dedent.ts`'s comments into the README, since the lexer
keeps its explanations there.

### [x] 15. Point L0006 at the under-indented line

`dedent()` knows only each chunk's span, so L0006 says "this line" while
underlining the string's first line.

Commits:

1. `fix: point L0006 at the under-indented line` - `dedent()` takes each
   chunk's start `Position` and returns one span per offending line.
2. Mark step 15 done in `docs/lexer-review.md`.
3. Skip the docs commit unless the README names the old span.

Tests:

- `'fix s = """\n    one\n  two\n    """;'`: the L0006 span runs from 3:1 to
  3:6.
- Two under-indented lines: two markers, one per line.
- `'"""\n    ${x}\n  two\n    """'`: L0006 on line 3.

Done when: the rendered error shows line 3 of the program above.

Built differently: `dedent()` takes where each of a chunk's lines starts,
which the lexer records as it reads each line break, instead of the chunk's
start. A CRLF pair is one character in the value but two in the source, so
offsets counted along the value would drift. Reading line breaks this way
replaces `readMultilineChar`. An extra test covers a CRLF file. No doc named
the old span, so there is no docs commit.

### [x] 16. Make the margin exact

The margin is a count of the characters before the closing `"""`. Two cases
go wrong without a useful message:

- A closing line indented with a tab over content indented with spaces strips
  one space from each line.
- A closing `"""` on a line with text makes that text's length the margin, so
  every other line gets L0006.

Both rules below are language decisions; see the open questions.

Commits:

1. `fix: strip no margin when the closing delimiter shares its line` - the
   margin is the whitespace before the closing `"""` when that line holds
   nothing else, and empty otherwise.
2. `feat: add L0012 mismatched-indentation` - `lexical.yml`.
3. `fix: require a line's indentation to match the margin exactly` -
   `dedent()` compares each line's prefix with the margin text; a prefix of
   other whitespace characters is L0012 on that line.
4. Mark step 16 done in `docs/lexer-review.md`.
5. Update `src/lexer/README.md`: "Multiline strings" states both rules.

Tests:

- `'"""\n  hello\n  world"""'`: value `'  hello\n  world'`; no markers.
- `'"""\n\thello\n\t"""'`: value `'hello'`.
- `'"""\n\t\thello\n\t"""'`: value `'\thello'`.
- `'"""\n    hello\n\t"""'`: one marker, L0012, on line 2. Today the value is
  silently `'   hello'`.
- A blank line inside the string: still exempt.

Done when: the four programs above behave as listed when run from files.

Built differently: `dedent()` reads the margin from the closing line itself,
so the lexer no longer passes a count. It finds that line before dropping the
line break after the opening `"""`, so `'"""\n  """'` is empty rather than
two spaces. A line whose leading whitespace differs from the margin's is
L0012 even when it is shorter, as with a tab under a margin of spaces; only
whitespace that is merely shorter stays L0006. Extra tests cover both.

### [x] 17. Move `Span` and `Position` out of the lexer

About 25 modules, including the checker and the interpreter, import `Span`
from `src/lexer/token.ts`, and `errors/` and `lexer/` import from each other.
Half of `token.ts` is the syntax-class table, which only a highlighter reads.

Commits:

1. `refactor: move Position and Span to src/span.ts` - every importer;
   `src/lib.ts` exports the same names.
2. `refactor: move syntax classes to src/lexer/syntax-class.ts` -
   `SyntaxClass`, `SYNTAX_CLASSES` and `syntaxClass`.
3. Mark step 17 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: links to `token.ts` for spans and syntax
   classes. Update `CLAUDE.md`: file lists.

Tests:

- No new tests: both commits move code without changing it. The existing
  suite and `tsc` cover them.

Done when: `grep -rn "lexer/token.js" src/check src/interpreter src/errors`
prints nothing.

Built differently: the two new files have no `// Approved` line, since no
one has approved them yet; see open question 5.

### [x] 18. Replace `new Lexer(src).tokenize()` with `tokenize(src)`

A `Lexer` is single-use: a second `tokenize()` call returns only `EOF`.

Commits:

1. `refactor: export tokenize(src) and keep Lexer internal` -
   `src/lexer/index.ts`, `src/parser/index.ts`, `src/index.ts`, `src/lib.ts`
   and the tests. No alias for the old form.
2. Mark step 18 done in `docs/lexer-review.md`.
3. Update `src/lexer/README.md`: "Trying it out" and "The main loop". Update
   `CLAUDE.md` and the header comment of `src/lib.ts`.

Tests:

- `tokenize(src)` called twice returns deep-equal results.
- Every existing lexer test, migrated to `tokenize(src)`.

Done when: `grep -rn "new Lexer" src test` prints nothing.

Built differently: the grep prints one line, `tokenize` itself in
`src/lexer/index.ts`, which is the one place left that makes a `Lexer`.
`src/dbg.ts`, added after this plan, moved to `tokenize(src)` as well.

## Hardening and docs

### [x] 19. Guard the keyword and symbol tables

Adding a keyword touches `TokenKind`, `SYNTAX_CLASSES` and `KEYWORDS`, and
only the second is checked by the compiler. `SYMBOLS` matches longest-first
only because of the order its rows were typed in.

Commits:

1. `refactor: make the keyword tables read-only` - `KEYWORDS` and
   `CONSTRUCTORS` become `ReadonlyMap`.
2. `test: check the lexer tables against each other` - new
   `test/lexer/tables.test.ts`.
3. Mark step 19 done in `docs/lexer-review.md`.
4. Update `src/lexer/README.md`: "Making changes" says the table tests catch
   a missing or misplaced row.

Tests:

- No `SYMBOLS` spelling is a prefix of a later one.
- The kinds in `KEYWORDS` are exactly the kinds classed `keyword`.
- The kinds in `SYMBOLS` are exactly the kinds classed `punctuation`.
- Every `KEYWORDS` and `SYMBOLS` spelling lexes to its own kind.
- No word is in both `KEYWORDS` and `CONSTRUCTORS`.

Done when: moving `['*', 'STAR']` above `['**', 'STAR_STAR']` fails the
suite.

Built differently: `SYNTAX_CLASSES` is now exported, read-only, so the tests
can list every kind with a given class.

### [x] 20. Rename for meaning and name the concepts in the README

Some names say less than they could, two `TokenKind` comments are
inaccurate, and the README never uses the terms a reader would search for.

Commits:

1. `refactor: rename lexer helpers for what they do` - the `c` field becomes
   `cursor`; `isAlpha` and `isAlphaNum`, which accept `_`, become
   `isWordStart` and `isWordChar`.
2. `docs: correct two TokenKind comments` - the `DOT` comment covers field
   access as well as method calls; the `SLOT` comment covers a name starting
   with `_`.
3. `docs: name the standard lexer concepts in the README` - "maximal munch"
   for the `SYMBOLS` order, "lexer modes" for `modeStack`, the out-of-band
   end marker. "Trying it out" leads with `npm run dev`, which prints the
   tokens of every line typed. One paragraph says why the lexer counts
   braces instead of asking the parser: it stays usable without one. Link
   whitepaper §12 for why the lexer is hand-written.
4. Mark step 20 done in `docs/lexer-review.md`.

Tests:

- No new tests: no behaviour changes. Rerun the README's example and paste
  what it prints.

Done when: `grep -n "this\.c\." src/lexer/index.ts` prints nothing, and the
README's example output matches a fresh run.

Built differently: `matchSymbol`'s parameter `c` became `cursor` too.
"Trying it out" still leads with `ascent-dbg lex`, which shows every token
with its position; `npm run dev` follows it, for trying one line at a time.
The link goes to §12 of `docs/ascent-whitepaper.md`, which argues for the
hand-written lexer at more length than the v0.1 whitepaper's §12.

## Open questions

1. Step 10 makes a line break inside a hole of a single-line string an error.
   `"${` + line break + `1` + line break + `}"` is valid today and evaluates
   to `1`. Is that the intended rule?
   Decided 2026-12-14: keep it. A hole that a line break ends gets one L0007,
   and the lexer resumes its string at the hole's `}`, so the closing line
   gets no second error.
2. Step 16: when the closing `"""` shares its line with text, the plan strips
   nothing. Swift makes it an error instead. Which should Ascent do?
   Decided 2026-12-14: Swift's full rule. Both `"""` stand on lines of their
   own: text after the opening one is L0014, text before the closing one is
   L0015, and a string on one line is L0013.
3. Step 16: is a tab-versus-space mismatch a new code (L0012, as planned) or
   a variant of L0006?
   Decided 2026-12-14: keep L0012. Its message names the spaces and tabs of
   the line and of the closing `"""`, and the terminal renderer expands tabs
   so the underline lines up.
4. After step 14 the parser treats `MSTR_PART` and `STR_PART` alike. Should
   the two multiline kinds merge into the single-line ones?
   Decided 2026-12-14: merge them. A match pattern and an import's module
   name still take only a String written with `"`.
5. `token.ts`, `cursor.ts`, `chars.ts` and `keywords.ts` start with an
   `// Approved` line, and this plan edits all four. The lines also ship in
   the npm package. Keep them, renew them per step, or drop them?
   Decided 2026-12-14: drop them. No file in the repository has one now.
