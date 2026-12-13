# Parser

The parser turns the lexer's tokens into a syntax tree, a `Program`, for the
typechecker. It is the second stage of the pipeline:

```text
source -> lexer -> tokens -> parser -> typechecker -> interpreter
```

## Contents

1. [Trying it out](#trying-it-out)
2. [The syntax tree](#the-syntax-tree)
3. [The token stream](#the-token-stream)
4. [Programs](#programs)
5. [Statements](#statements)
6. [Expressions](#expressions)
7. [Types](#types)
8. [Strings](#strings)
9. [Errors](#errors)
10. [The typed tree](#the-typed-tree)
11. [Making changes](#making-changes)

## Trying it out

Save this as `parse.js` in the repository root:

```js
import { Lexer } from './src/lexer/index.js';
import { parseTokens } from './src/parser/index.js';
import { formatStmt } from './src/parser/printer.js';

const source = 'fix total = 1 + price * 2';
const { tokens } = new Lexer(source).tokenize();
const { program, errorMarkers } = parseTokens(tokens);

for (const stmt of program?.stmts ?? []) {
  console.log(formatStmt(stmt));
}
console.log('errors:', errorMarkers);
```

Run it with `tsx`, which loads the TypeScript sources directly:

```bash
npx tsx parse.js
```

```text
Fix total
└─ Binary +
   ├─ Lit 1
   └─ Binary *
      ├─ Slot price
      └─ Lit 2
errors: []
```

`formatStmt` ([`printer.ts`](printer.ts)) draws a statement as a tree. The
`*` sits below the `+` because it binds tighter
([Expressions](#expressions)). Change `source` to try other input.

`parseTokens()` ([`index.ts`](index.ts)) only parses. `parse()` runs the
whole front end: lexer, parser and typechecker.

## The syntax tree

[`ast.ts`](ast.ts) defines the tree. A `Program` holds `Statement`s, which
hold `Expr`s and `TypeExpr`s. Each node has a `span`, the source it covers:
from the start of its first token to the end of its last. A one-line comment
above each node shows the syntax it stands for.

The tree records what was written, not whether it makes sense. `Red{}`, a
`match` without an `else`, or `1 + "a"` all parse; the typechecker rejects
them.

## The token stream

`TokenStream` ([`token-stream.ts`](token-stream.ts)) is the only code that
moves through the tokens. Its constructor drops trivia
([lexer README](../lexer/README.md#trivia)), so the parser sees only
significant tokens, ending in `EOF`:

- `peek()` returns the next token and `peekNext()` the one after it.
  `advance()` consumes the next token and returns it. Past the end, all three
  return the `EOF`.
- `report(code, span)` records an error `Marker` in `errors`.
- `expect(kind, code)` consumes the next token if it is of `kind`. Otherwise
  it reports `code` at that token and returns `null`.
- `parseSeparated()` parses a list ([Lists](#lists)).

Each grammar rule is a free function, a production, that takes the stream:
`parseStmt(ts)`, `parseExpr(ts)` and so on. A production consumes the tokens
of one node and returns it, or reports an error and returns `null`. A caller
that gets `null` returns `null` too, without reporting again, so each failure
is reported once, where it happened ([Errors](#errors)).

A production whose first token the caller has already consumed takes that
token as an argument, as `parseCall(ts, callee)` does, so the node's span can
start there.

### Lists

`parseSeparated(parseItem, sep, close, closeCode)` parses
`item (sep item)* close`. The list may be empty and may end with a `sep`. It
returns the items and the `close` token, whose span ends the enclosing node.
Every comma-separated list uses it, and so does every list of statements.

Three optional arguments change it:

- `recover` - after an item fails, skip ahead and go on
  ([Errors](#errors)). Only statement lists set it.
- `openSpan` - the span of the opening `(`, `[` or `{`. A missing `close`
  error points back at it as the `opener`.
- `stopAt` - a token kind that also ends the list, without being consumed.
  Only the top level uses it, with `program` ([Programs](#programs)). It ends
  the list only where an item could start, so `fix a = 1 program (...)` still
  needs a `;` after the `1`.

A `sep` right before `EOF` ends the list, so an unclosed group gets the
missing `close` error rather than a demand for one more item.

## Programs

`parseProgram` ([`index.ts`](index.ts)) reads the file as one list of
statements separated by `;`. A file has one of two shapes:

- A bare list of statements. The last one's value is the program's output.
- The same list followed by `program (inputs) { body }`, which gives the
  program typed inputs:

  ```ascent
  fix greeting = "Hello";
  program (name: String) {
    "${greeting}, ${name}!"
  }
  ```

Both shapes give the same `Program`. `stmts` holds the statements before
`program` followed by those of the body, and `bodyStart` is the index where
the body starts: 1 above, and 0 for a bare program. The inputs, `args`, are in
scope only from `bodyStart` on.

The rules for the form:

- An input's type is `Int`, `Float`, `Bool` or `String` (`parseParam` in
  [`type-expr.ts`](type-expr.ts)); anything else is S0012.
- `program ()` is S0028: a program without inputs takes the bare shape.
- An empty body is S0029.
- Nothing may follow the body's `}` (S0030).

Imports come first: an `import` after any other top-level statement is
S0043, and one inside a block is S0042 (`parseBlock`).

## Statements

`parseStmt` ([`stmt.ts`](stmt.ts)) picks a production by the next token:

| Next tokens      | Production      | Node           |
| ---------------- | --------------- | -------------- |
| `import`         | `parseImport`   | `import`       |
| `void`           | `parseVoid`     | `void`         |
| `fix`, `mut`     | `parseDecl`     | `fix`, `mut`   |
| `while`          | `parseWhile`    | `while`        |
| `for`            | `parseFor`      | `for`          |
| `type`           | `parseTypeDecl` | `typeDecl`     |
| a name, then `=` | `parseAssign`   | `assign`       |
| anything else    | `parseExpr`     | `expr`         |

`peekNext()` exists for the `assign` row: `x = 1` and `x + 1` start with the
same token.

`while` and `for` are statements: a loop that runs zero times has no last
value to give. `if` and `match` are expressions, reached from `parseAtom`,
but they live in `stmt.ts` with the other braced constructs.

**Blocks.** `parseBlock` parses `{ stmt; stmt }`, with an optional `;` after
the last statement. A block's value is that of its last statement. A block is
only ever a body: of an `if`, `while` or `for`, of a function after `=>`, of
a `match` arm after `->`, or of `program`. A `{` where a value belongs is
S0044.

**Conditions and bodies.** `if` and `while` put their condition in
parentheses (`parseCond`). A `for` loop's iterable and a `match` subject take
none: the `{` after them ends them, since it is no operator. Every `if`,
`else` and loop body is a block, even for one statement (S0009). `else if` is
an `if` node in the `else` branch.

**Bindings.** `fix` and `mut` share `parseDecl`. Their target, like a `for`
loop's variable, is a `BindTarget` (`parseBindTarget`): a name, or a record
pattern that destructures the value:

```ascent
fix Point{ x, y: top } = p;
for Point{ x } in points { print(x.toString()) }
```

A field binds a local of its own name (`x`) or a new one (`y: top` binds
`top`). Only a name takes a type annotation, as a pattern names its type.
Whether a pattern can fail to match is the checker's question (T0034), and so
is whether an assigned name is `mut` (N0002).

**`void`** takes a whole expression: `void x + 1` discards `x + 1`.

**Type declarations.** `parseTypeDecl` reads both forms into one list of
variants:

```ascent
type User = { name: String, age: Int };
type Shape = Circle{ radius: Float } | Square{ side: Float } | Dot;
```

The record form is one variant, tagged with the type's name. In the union
form a leading `|` is allowed, and a variant without braces, like `Dot`, has
no fields.

**Empty braces.** A name with no fields is written without braces. Empty
braces are S0023 in a type declaration, a record pattern and a variant
pattern; the checker reports the same for a construction such as `Red{}`.

**Imports.** `import { a, b } from "mod"` brings in names, and
`import mod from "mod"` binds the whole module. The module is a plain string:
one with a `${ }` hole is S0041.

### Match

`parseMatch` reads `match subject { pattern -> body, ... }`. Arms are
separated by commas, and an arm's body is a block or an expression.
`parsePattern` reads one of:

| Pattern                            | Node             | Matches                           |
| ---------------------------------- | ---------------- | --------------------------------- |
| `else`                             | `elsePattern`    | anything                          |
| `None`                             | `nonePattern`    | an absent Optional                |
| a lowercase name                   | `bindingPattern` | a present Optional, binding it    |
| `Tag` or `Tag{ field, field: x }`  | `variantPattern` | a variant, binding its fields     |
| `1`, `-2.5`, `True`, `"text"`      | `litPattern`     | that constant                     |

A string with a `${ }` hole is no constant, so it is no pattern (S0035).

## Expressions

[`expr.ts`](expr.ts) is a Pratt parser. `parseExpr(ts, minBp)` reads one
operand with `parseAtom`, then loops: while the next token is an operator
whose binding power is at least `minBp`, it consumes the operator, parses the
right operand, and joins both sides into the new left side.

Binding power says how tightly an operator holds its operands. `BP` gives
each tier a number; higher binds tighter:

| Power | Operators                                                 | Grouping  |
| ----- | --------------------------------------------------------- | --------- |
| 10    | `.name`, `.name()`, `[i]`, `(args)`, `**`, prefix `-`     | `**` right |
| 9     | `*`, `/`, `div`, `mod`                                    | left      |
| 8     | `+`, `-`                                                  | left      |
| 7     | `..`                                                      | left      |
| 6     | `??`                                                      | right     |
| 5     | `==`, `!=`, `<`, `<=`, `>`, `>=`                          | none      |
| 4     | prefix `not`                                              |           |
| 3     | `and`                                                     | left      |
| 2     | `or`                                                      | left      |
| 1     | `with`                                                    |           |

The right operand is parsed with `minBp` one above the operator's power, so
a second operator of the same power is left to the loop: `1 + 2 + 3` is
`(1 + 2) + 3`. A right-grouping operator parses its right operand at its own
power instead, so `2 ** 3 ** 2` is `2 ** (3 ** 2)`. Comparisons do not group:
a second one beside the first, as in `a < b < c`, is S0005.

Some consequences of the table:

- `-2 ** 2` is `-(2 ** 2)`, and `-a.b()` is `-(a.b())`.
- `**` shares power 10 with the postfix operators so that its right operand
  takes a postfix chain: `2 ** a.b()` is `2 ** (a.b())`.
- `a+1..b-1` is `(a+1)..(b-1)`. `a..b..c` parses as `(a..b)..c`, and the
  checker rejects a Range as a bound (T0020).
- `not a == b` is `not (a == b)`.
- `with` binds loosest, so its base is the whole expression to its left.

The loop finds operators in three tables:

- `INFIX_OPS` - the operators that build a `binary` node. A new one is a new
  row.
- `POSTFIX_OPS` - `.`, `[` and `(`, read by `parseDotAccess`, `parseIndex`
  and `parseApply`.
- `PREFIX_OPS` - `-` and `not`, read in `parseAtom`.

`..`, `??` and `with` build nodes of their own, `range`, `coalesce` and
`with`, so the loop matches them by hand.

### Atoms

`parseAtom` reads everything that starts an expression:

- A literal, a string ([Strings](#strings)) or a list `[a, b]`.
- `( expr )`, which adds no node.
- A name: a `slot`. With `(args)` after it, a `call`; with `!(args)`, an
  `asyncCall`.
- An uppercase name: `Name{ field: value }` is a `construct`, and a bare
  `Name` is a `construct` with `braces: false`. The checker decides whether
  `Name` is a variant without fields.
- Prefix `-` and `not`.
- A keyword form: `if`, `match`, `fn`, `async fn`, `await`, `return`,
  `abort` or `try`.

Anything else is S0004.

**Calls.** A name followed by `(` is a `call`. Any other value followed by `(`
is an `apply`, as in `adder(3)(4)` or `fns[0](x)`. After a `.`, a name
followed by `(` is a `methodCall`, and a name alone a `fieldAccess`.

**Keyword forms.** `return`, `abort` and `try` take a whole expression, so
`return a + b` returns `a + b`. A `return` right before `;`, `}`, `)`, `]`,
`,` or the end of the file returns nothing. `try x else e -> other` ends its
subject at `else`, which is no operator. `await` takes its operand at power
10: `await x.foo()` is `await (x.foo())`, while `await a ?? b` is
`(await a) ?? b`.

**Functions.** In `fn(x: Int): Int => body`, the return type after `:` is
required (S0024), and so is the `=>` before the body (S0026). The body is a
block or an expression; `parseFnBody` wraps an expression in a one-statement
block, so later stages see one shape. `async` must be followed by `fn`
(S0037).

**Updates.** `parseWith` reads `base with path = value` or
`base with { path = value, ... }`. A path starts with a field name or an
`[index]` and goes on with `.field` and `[index]` steps, as in
`users[3].address.city`. In the braceless form the value runs to the end of
the expression, so several updates need the braces. Empty braces are S0033.

## Types

`parseTypeExpr` ([`type-expr.ts`](type-expr.ts)) reads a type annotation in
two levels:

1. `parsePostfixType` reads a base type, then any number of `?`, each
   wrapping what came before in an `OptionalType`.
2. `parseTypeExpr` reads one postfix type, then optionally `orfail` and a
   second postfix type, which makes a `ResultType`.

So `?` binds tighter than `orfail`: `Int orfail E?` is `Int orfail (E?)`, and
an optional Result needs parentheses, `(Int orfail E)?`. There is one
`orfail` at most; a second one ends the type, and whatever expected the type
to end there reports the error.

The base types are the `TypeExpr` nodes in `ast.ts`, plus `( T )`, which
only groups and adds no node. `Done` lexes as `DONE_LIT`, not `TYPE_NAME`, so
it is admitted by hand and becomes a `TypeName`. Whether a `TypeName` names a
real type is decided later, by formation
([`../check/formation.ts`](../check/formation.ts)).

`String??` lexes as one `??` token, which a type counts as two `?`. A
repeated `?` nests `OptionalType` nodes rather than collapsing them, so
formation can report the redundant `?` (T0047).

A function type puts `->` before its result, where a function value puts `:`.
A function parameter takes any type (`parseFnParam`), a program input only
the four listed in [Programs](#programs) (`parseParam`).

## Strings

The lexer cuts a string at each `${` hole
([lexer README](../lexer/README.md#strings)). `parseStringTemplate` puts it
back together:

- A lone `STR_PART_END` is a string without holes: a `literal`.
- Otherwise string pieces and hole expressions alternate, ending in a
  `STR_PART_END`: a `template` of `text` and `hole` parts.

The lexer decides where a hole ends, so the hole's expression must end there
too. If the token after it is no string piece, as in `"${ 1 2 }"`, that is
S0014.

`parseMultilineStringTemplate` does the same for `"""..."""` strings, whose
pieces are raw. Their margin is known only at the last piece, from
`MSTR_PART_END`'s `dedentMargin`, so the parser collects every piece first
and then passes them all to `dedent()` ([`dedent.ts`](dedent.ts)):

1. A line break right after the opening `"""` is dropped. Text on the
   opening `"""`'s line stays as written.
2. The closing `"""`'s line is dropped when it holds only whitespace.
3. Every other line loses `margin` characters from its start. A blank line
   loses what whitespace it has, up to `margin`. A line indented less than
   `margin` is L0006.
4. Escapes are decoded last, so step 3 cannot mistake a `\n` escape for a
   line break.

```ascent
fix s = """
  hello
    world
  """;
```

gives `"hello\n  world"`.

## Errors

A production that meets a wrong token reports a `Marker` with an S code and
returns `null`, and so does every production above it, up to the nearest
list of statements. There the parser recovers: `parseSeparated` skips tokens
up to the next `;`, the list's closing token, the end of the file, `program`
at the top level, or a keyword that starts a statement (`STMT_START_KINDS`:
`fix`, `mut`, `while`, `for`), then parses on. One pass so reports an error
for each broken statement:

```text
fix a = ; fix b = (1 + 2
```

gives S0004 at the first `;` and S0001 at the end of the file, and a
`program` with no statements. So check `errorMarkers`, not only `program`.
`parse()` returns no program if there is any marker, so the typechecker only
sees trees without errors.

Recovery has two limits:

- Only lists of statements recover: the top level and blocks. A broken
  argument, list element or field fails its whole statement.
- A missing `;` between statements is not recovered:
  `fix a = 1 fix b = 2` stops the parse with S0006, and `program` is `null`.

A few errors leave the tree well formed, so the production reports them and
carries on: S0023, S0029, S0042 and S0043.

As in the lexer, a marker is only a code, a span and sometimes `related`
spans. The messages live in
[`../errors/syntactic.yml`](../errors/syntactic.yml), and `elaborate()` fills
them in.

## The typed tree

[`typed-ast.ts`](typed-ast.ts) defines the tree that the typechecker builds
from the parser's and the interpreter runs. Every typed expression adds
`type`, its `AscentType`; a literal keeps `valueType` for its kind, so the two
names do not clash. The other fields carry what the interpreter cannot work
out without types:

- `slotType` (`fix`, `mut`, `assign`), `declaredType` (construction fields
  and `with` updates) and `returnType` (`return`, `try`) are the types a value
  is converted into, such as `Int` into `Float`.
- Construction fields come in the type's declaration order, not source
  order.
- `captures` lists the outer names a function's body uses. The closure
  copies them when it is made.
- `call.module` is set for a stdlib function, whichever import form named it.
- `try.returnType` is `null` at the top level, where a failure has no
  function to return from and stops the program instead. `propagateType` is
  the type of the `None` or `Failure` that a failure returns.
- `elemType` on a `for` is the type of each element.
- `match` arms keep the untyped `Pattern`.
- `typeDecl`, `import` and the field types of patterns and declarations are
  kept for the printers; the interpreter ignores them.

`formatTypedStmt` ([`typed-printer.ts`](typed-printer.ts)) draws a typed
statement with each node's type.

## Making changes

To add a statement:

1. Add its node to `Statement` in `ast.ts`, with its syntax comment, and its
   typed node to `TypedStatement` in `typed-ast.ts`.
2. Write its production in `stmt.ts` and dispatch to it from `parseStmt`.
3. If a keyword starts it, add that keyword to `STMT_START_KINDS` in
   `token-stream.ts`, so recovery can resume there.
4. Handle the node in `printer.ts`, `typed-printer.ts`, the checker and the
   interpreter.

To add a binary operator, add its token
([lexer README](../lexer/README.md#making-changes)), its symbol to
`ArithmeticOp`, `ComparisonOp` or `BooleanOp` in `ast.ts`, and a row to
`INFIX_OPS` in `expr.ts`.

To add a syntax error, add an S code to `../errors/syntactic.yml` and run
`npm run generate`. Codes are append-only: retire one with `retired: true`
rather than delete or reuse it.

The parser has no test file of its own. Each feature's syntax is tested with
the rest of the feature, as in
[`test/match.test.ts`](../../test/match.test.ts), and whole programs with
their expected errors sit in
[`test/snippets/diagnostics/`](../../test/snippets/diagnostics/).
