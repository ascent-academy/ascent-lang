import type { Span } from '../lexer/token.js';
import type { ErrorCode } from './index.js';

// A raw error a stage records as it runs: just a code and enough data for
// elaborate.ts to render the message later from the error's .yml row.
export interface Marker {
  code: ErrorCode;
  span: Span;
  related?: RelatedMarker[];
  // Named values a stage knows but the source can't reconstruct — chiefly the
  // type names in a type error ('Int', 'String'). Interpolated into the
  // message/explanation as {key}. Kept as strings so the checker never holds a
  // sentence, only the words that fill the blanks.
  data?: Record<string, string>;
}

// A supporting span attached to a marker — e.g. the earlier declaration a
// "can't reassign" error refers back to. `role` ("declaration") picks the
// span's label from the error's .yml row.
export interface RelatedMarker {
  role: string;
  span: Span;
}
