/** Content format of a shelf item. */
export type ContentType = 'pdf' | 'epub';

/** Options shared by catalogue and shelf commands. */
export interface CliOptions {
  concurrent?: number;
  type?: string;
  /** Re-download and overwrite books that already exist on disk. */
  force?: boolean;
}

export interface LoginOptions {
  email?: string;
  password?: string;
}

export interface SearchOptions extends CliOptions {
  limit?: string;
  offset?: string;
  all?: boolean;
}

export type DownloadOptions = CliOptions;

/** `shelf` options; `list` switches it into a non-interactive listing mode. */
export interface ShelfOptions extends CliOptions {
  list?: boolean;
  /** Pick a borrowed book to return instead of downloading. */
  return?: boolean;
}
