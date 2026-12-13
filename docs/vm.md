# Ascent - the VM · typed bytecode and a path to a JIT

> **Design note (proposal, not yet built).** 2026-12-13. Companion to the
> whitepaper, chiefly §12 (implementation & build path), which already commits
> to a Rust bytecode VM compiled to WASM and to a native CLI. This note fills in
> what §12 leaves open: the shape of the instruction set, value representation,
> memory management, fuel, and where a JIT fits. The aim is a VM that is
> readable enough to teach from, follows current practice, and stays close
> enough to machine code to be fast and to JIT later.

---

## 1. Why the three goals don't conflict here

In a dynamically typed language, speed comes from speculation: inline caches,
hidden classes, and deoptimization when a guess about types turns out wrong.
That machinery is large and opaque, which is why fast VMs are usually hard to
teach from. Ascent's checker already knows every type, so none of it is needed.
The simple design is also the fast one.

What the language already gives a VM:

- **A typed tree.** `TypedProgram` carries an `AscentType` on every node, so
  every instruction can be type-specific and the VM never checks a type at run
  time. The `Int <: Float` widening, which `subtype()` in
  [`src/types/types.ts`](../src/types/types.ts) returns as the `'intToFloat'`
  coercion, becomes one explicit conversion instruction.
- **Capture by value** (§5). A closure is a function plus copied values. Lua
  and clox need "upvalues" so closures can share a live variable; Ascent does
  not. Shared state is `Ref<T>`, a value like any other.
- **A trapping 64-bit `Int`** (§4). Natively that is `checked_add`: an add and
  a branch on the overflow flag.
- **Nominal records with fixed fields** (§6). A field access compiles to a slot
  index.
- **Two tiers of failure** (§9). Bugs crash and expected failures are values,
  so the VM needs no exception unwinding. `return` is a jump.

## 2. What the tree walker pays today

| Today | In the VM |
|---|---|
| Every `evaluateExpr` is `async`, so each AST node costs a Promise ([`interpreter.ts:62`](../src/interpreter.ts#L62)) | A synchronous dispatch loop that suspends by saving its position (§4.5) |
| `Int` is a `bigint` plus a range check on every operation ([`arithmetic.ts:23`](../src/interpreter/arithmetic.ts#L23)) | A native `i64` with `checked_*` |
| Names are looked up in a `Map`, walking parent scopes ([`env.ts:28`](../src/interpreter/env.ts#L28)) | A register number fixed at compile time |
| Record fields live in a `Map<string, RuntimeValue>` ([`values.ts:27`](../src/interpreter/values.ts#L27)) | A field slot number fixed at compile time |
| `return` throws a `ReturnSignal` ([`interpreter.ts:39`](../src/interpreter.ts#L39)) | A jump |

## 3. Prior art to lean on

- **Lua 5** - the register VM this design follows, for instruction format and
  register allocation.
- **WebAssembly** - a typed, validated instruction set. The model for the
  verifier and for typed locals.
- **Cranelift** - the Rust code generator behind Wasmtime. The native JIT
  backend.
- **Koka (Perceus) and Lean 4** - reference counting with in-place reuse of
  immutable data.
- **v86** - generates WASM at run time, as a JIT inside the browser.
- **Crafting Interpreters (clox)** - the stack VM most readers know, and the
  baseline this design departs from.

## 4. The design

### 4.1 Typed, register-based bytecode

Each function call gets a frame of numbered registers. Each local gets a fixed
register; temporaries come from a counter that resets after every statement
(Lua's approach). Instructions name their operand types.

```ascent
fix price = 3;
fix tax = 1.5;
fix total = price * 2 + tax;
```

```text
; illustrative - opcode names are not final
LOAD_I64    r0, #3
LOAD_F64    r1, #1.5
MUL_I64     r3, r0, #2     ; R0001 on overflow
I64_TO_F64  r3, r3         ; the Int -> Float widening, made visible
ADD_F64     r2, r3, r1     ; R0004 if not finite
```

Because the type is in the instruction, a JIT can translate `ADD_I64 r2, r0,
r1` almost one-for-one:

```asm
; illustrative x86-64
mov  rax, [frame+0]
add  rax, [frame+8]
jo   trap_r0001
mov  [frame+16], rax
```

**Rejected: a stack VM** (clox, the JVM, WASM). It is slightly simpler to
compile to, but it runs more instructions per expression, and its disassembly
reads less like the machine code a learner meets next (principle 4). A stack VM
with a statically known stack depth JITs fine, so this is a choice for
interpreter speed and for teaching, not for the JIT.

### 4.2 Debug info in side tables

Each function carries two tables beside its code: instruction to source span,
and register to local name. The instruction stream stays compact, runtime
errors keep the exact span a `RuntimeError` carries today, and a crash can show
local values, as §9 asks ("a precise message, location, and locals").

### 4.3 Values

The interpreter uses a plain Rust `enum Value`: `i64`, `f64`, `bool`, and heap
values behind `Rc`. It is safe, readable Rust. Since every instruction is
typed, each match on the tag always takes the same arm, and branch prediction
absorbs most of the cost.

**Rejected: NaN-boxing.** A full 64-bit `Int` does not fit in a NaN payload.
**Deferred: untagged 64-bit registers** with a per-function map of which
registers hold references. Faster, but it needs unsafe Rust or a handle heap.
That is the JIT's representation (§5), not the interpreter's.

### 4.4 Memory: reference counting with copy-on-write

Heap values are reference counted. `Rc::make_mut` updates a value in place when
nothing else holds it and copies it when something does, so
`xs = xs.append(v)` in a loop runs at mutable speed with unchanged semantics.
The persistent collections from §12 still make the shared case cheap. This may
settle the "builder escape" left open under Collections in
[`ascent-frontiers.md`](ascent-frontiers.md).

Immutable values cannot form cycles, with two exceptions. A closure that refers
to itself compiles to a "current closure" instruction instead of capturing a
copy of itself, so it creates no cycle. `Ref<T>` (not built yet) can; see §8.

### 4.5 Fuel, recursion depth, and suspension

Fuel is charged at loop back-edges and at function entry: one decrement and one
branch each, enough to stop any infinite loop or runaway recursion. This
answers the "fuel granularity" question open in [`host.md`](host.md) §9 and
feeds its `Limits.fuel` (§4.3 there).

Frames live on a stack the VM manages, not on the Rust stack. Deep recursion
then hits a VM limit that can be reported as a diagnostic, instead of the raw
`RangeError` that `host.md` §4.3 describes.

The same points, plus `await`, are where the VM can stop: for the stepper, for
the scheduler, or to wait on a Host capability. Stopping means saving the
current instruction and returning from the run loop; the driver resumes it
later. This replaces today's Promise-per-node plumbing. The `Host` interface
(`host.md` §4.2) does not change.

## 5. The JIT (later, and only if measured)

- **No speculation means no deoptimization.** Interpreted frames and compiled
  frames only meet at calls, so compiled code can keep raw `i64`/`f64` in
  machine registers while the interpreter keeps `enum Value`.
- **Debugging stays in the interpreter.** While stepping, time travel, or a
  breakpoint is active, code runs interpreted, as in the JVM and V8. Learners
  read the interpreter; the JIT is never part of the lesson.
- **Native CLI:** Cranelift compiles hot functions from bytecode.
- **Browser:** code running as WASM cannot emit machine code. Instead, generate
  a WASM module for each hot function and let the browser compile it.
- **One code generator, two uses.** The browser JIT is §12's planned
  compile-to-WASM backend, applied to hot functions at run time instead of to
  the whole program ahead of time.
- Fuel and pause points survive in compiled code as the same counter and
  branch.

## 6. Keeping it teachable

- **One instruction table generates everything about instructions:** the opcode
  enum, the disassembler, the verifier's rules, and the reference doc. This is
  the pattern [`scripts/gen-errors.ts`](../scripts/gen-errors.ts) already uses
  for `src/errors/*.yml`. Target: about 50-70 instructions.
- **A `:bytecode` REPL meta-command**, beside the `:type` that §13 plans, shows
  what a line compiles to. Neither command exists yet.
- **A verifier**, like WASM validation, checks every register's type at every
  instruction. It runs in tests and debug builds, so a compiler bug fails
  immediately instead of producing a wrong answer.
- **The tree walker stays** as the reference semantics and the first teaching
  artifact; [`agenda/stage1.md`](../agenda/stage1.md) already teaches "tree
  walker before bytecode". Every snippet in
  [`test/snippets/`](../test/snippets/) that expects a value or a runtime error
  runs through both, and the results must match.

## 7. Build order

1. Instruction table, disassembler, verifier.
2. A compiler from `TypedProgram` (TypeScript) to a serialized bytecode file.
   The file format is the boundary between today's frontend and the VM.
3. The Rust VM, built for WASM and native. Run `test/snippets/` through it
   until every value and R-code matches the tree walker.
4. Fuel, stepping, and VM-scheduled async.
5. Measure on [`ascent-aoc-2023/`](../ascent-aoc-2023/) and
   [`test-programs/`](../test-programs/). Build a JIT only if the numbers call
   for one.

Step 2 departs from §12's "one Rust core": the frontend stays in TypeScript
until it is ported, so the VM can start first. To keep §12 as written, port
the frontend before step 2 and drop the file format.

## 8. Costs and open decisions

Costs accepted:

- Two implementations of the semantics, the tree walker and the VM, kept in
  step by the shared snippet suite.
- With step 2, a versioned bytecode format becomes a contract, and the
  toolchain spans two languages until the frontend port.
- A register compiler is a little more work than a stack compiler.

Open:

- **Frontend boundary.** Serialized bytecode from TypeScript first, or the
  Rust frontend first (§7).
- **`Ref<T>` cycles.** A cycle collector, weak references, or accepting leaks
  that end with the program. Needs an answer before `Ref<T>` ships.
- **Instruction encoding.** Fixed 32-bit words, as in Lua, are easy to decode
  and to read in a hex dump; variable length is denser.
- **Unboxed collections.** Static types allow `List<Int>` to store `i64`
  directly instead of `Value`s, at the cost of one more representation.
- **Dispatch.** A plain `match` loop first; threaded dispatch and
  superinstructions only after profiling.
