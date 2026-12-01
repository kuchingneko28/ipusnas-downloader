/**
 * Extract a book UUID from a URL or a bare ID.
 */
const BOOK_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function extractBookId(input: string): string {
  const match = input.trim().match(BOOK_ID);
  if (!match) throw new Error('Invalid book ID or URL (UUID not found).');
  return match[0];
}
