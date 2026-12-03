/** Rows per statement for bulk writes: keeps IN lists and INSERTs bounded. */
export const WRITE_CHUNK_SIZE = 1_000;

/** Splits `items` into consecutive slices of at most `size`. */
export function chunks<T>(items: readonly T[], size = WRITE_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
