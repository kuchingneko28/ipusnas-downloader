/**
 * iPusnas API Types
 */

export interface LoginData {
  access_token: string;
  refresh_token?: string;
  email?: string;
  name?: string;
  id: string;
}

export interface LoginResponse {
  success: boolean;
  data?: LoginData;
  message?: string;
}

export interface Book {
  id: string;
  book_title: string;
  author_name?: string;
}

export interface BookDetail {
  book_title?: string;
  book_author?: string;
  catalog_info?: { organization_id?: string };
}

export interface ShelfItem {
  id: string;
  book_id: string;
  book_title: string;
  book_author?: string;
  borrow_end_date?: string;
  epustaka_id?: string;
  url_file?: string;
  using_drm?: boolean;
  file_ext?: string;
  borrow_key?: string | null;
}

export interface Profile {
  id: string;
  email: string;
  name: string;
}

export interface Epustaka {
  id: string;
  organization_id: string;
}

export interface AccessData {
  payload?: string;
  url_file?: string;
  file_url?: string;
  password?: string;
}

export interface BorrowPayload {
  book_id: string;
  user_id: string;
  epustaka_id: string;
  organization_id: string;
  school_id: string;
  ts: number;
}
