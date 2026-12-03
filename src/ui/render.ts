/** Plain-text and JSON result rendering for non-interactive use. */

import { style, writeLine } from './terminal';

export function printJson(value: unknown): void {
  writeLine(process.stdout, JSON.stringify(value, null, 2));
}

function indent(index: number, total: number): string {
  return String(index + 1).padStart(String(total).length) + '.';
}

export interface TableColumn {
  header: string;
  align?: 'left' | 'right';
}

export interface TableRow {
  cells: string[];
}

/** Render an aligned plain-text table with a dim header. */
export function renderTable(columns: TableColumn[], rows: TableRow[]): string {
  const widths = columns.map((column, index) =>
    Math.max(column.header.length, ...rows.map((row) => (row.cells[index] ?? '').length)),
  );

  const formatRow = (cells: string[]): string =>
    cells
      .map((cell, index) => {
        const width = widths[index];
        return columns[index]?.align === 'right' ? cell.padStart(width) : cell.padEnd(width);
      })
      .join('  ')
      .trimEnd();

  const header = formatRow(columns.map((column) => column.header));
  const body = rows.map((row) => formatRow(row.cells));
  return [style.dim(header), ...body].join('\n');
}

export interface BookRow {
  book_title: string;
  author_name?: string;
  borrowed?: boolean;
}

/** Numbered book list shared by `search` and non-interactive output. */
export function printBookList(books: BookRow[]): void {
  const lines = books.map((book, index) => {
    const author = book.author_name ? ` — ${book.author_name}` : '';
    const borrowed = book.borrowed ? ` ${style.green('[borrowed]')}` : '';
    return `${style.dim(indent(index, books.length))} ${book.book_title}${author}${borrowed}`;
  });
  writeLine(process.stdout, lines.join('\n'));
}

export interface ShelfRow {
  book_title?: string;
  book_id?: string;
  book_author?: string;
  file_ext?: string;
  borrow_end_date?: string;
}

/** Aligned shelf listing used by `shelf --list`. */
export function printShelfList(books: ShelfRow[]): void {
  const table = renderTable(
    [{ header: '#', align: 'right' }, { header: 'TYPE' }, { header: 'TITLE' }, { header: 'RETURNS' }],
    books.map((book, index) => {
      const title = book.book_title || book.book_id || 'Untitled';
      const author = book.book_author ? ` — ${book.book_author}` : '';
      return {
        cells: [
          String(index + 1),
          (book.file_ext || 'unknown').toUpperCase(),
          `${title}${author}`,
          (book.borrow_end_date || '').slice(0, 10),
        ],
      };
    }),
  );
  writeLine(process.stdout, table);
}
