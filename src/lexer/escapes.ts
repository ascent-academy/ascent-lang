// design.md §4. '\$' writes a literal '$', so '\${' does not open a hole.
export const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
  ['"', '"'],
  ['\\', '\\'],
  ['$', '$'],
]);
