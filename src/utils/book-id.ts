/**
 * Extract a book UUID from a URL or a bare ID.
 */
const BOOK_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Return the first UUID found, or null when the input is a title. */
export function tryExtractBookId(input: string): string | null {
  const match = input.trim().match(BOOK_ID);
  return match ? match[0] : null;
}

export function extractBookId(input: string): string {
  const id = tryExtractBookId(input);
  if (!id) throw new Error('Invalid book ID or URL (UUID not found).');
  return id;
}
