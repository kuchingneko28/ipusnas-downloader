/** Plain-text and JSON result rendering for non-interactive use. */

import { style } from './terminal';

export function printJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function indent(index: number, total: number): string {
  return String(index + 1).padStart(String(total).length) + '.';
}

export interface BookRow {
  book_title: string;
  author_name?: string;
  borrowed?: boolean;
}

export function printBookList(books: BookRow[]): void {
  const lines = books.map((book, index) => {
    const author = book.author_name ? ` — ${book.author_name}` : '';
    const borrowed = book.borrowed ? ` ${style.green('[borrowed]')}` : '';
    return `${style.dim(indent(index, books.length))} ${book.book_title}${author}${borrowed}`;
  });
  process.stdout.write(lines.join('\n') + '\n');
}

export interface ShelfRow {
  book_title?: string;
  book_id?: string;
  book_author?: string;
  borrow_end_date?: string;
}

export function printShelfList(books: ShelfRow[]): void {
  const lines = books.map((book, index) => {
    const title = book.book_title || book.book_id || 'Untitled';
    const author = book.book_author ? ` — ${book.book_author}` : '';
    const due = book.borrow_end_date
      ? ` ${style.dim(`(returns ${book.borrow_end_date.slice(0, 10)})`)}`
      : '';
    return `${style.dim(indent(index, books.length))} ${title}${author}${due}`;
  });
  process.stdout.write(lines.join('\n') + '\n');
}
