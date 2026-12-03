import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { generateP256KeyPair, type JwkPublicKey } from '../core/crypto';

/**
 * Hermetic config: the real config module reads ./config.json from the cwd,
 * which would make tests depend on a live login session. Mock it before
 * importing the module under test.
 */
interface FakeSession {
  deviceId: string;
  userToken?: string;
  privatePem?: string;
  publicJwk?: JwkPublicKey;
  attestationToken?: string;
  attestationRefreshToken?: string;
  user?: { access_token: string; refresh_token?: string; id: string };
}

let session: FakeSession | null = null;
const saveCalls: unknown[] = [];

mock.module('../core/session', () => ({
  getSession: () => session,
  saveSession: (data: unknown) => {
    saveCalls.push(data);
  },
}));

const { searchBooks, listShelf, listAllShelf, getSecureBorrowKey, borrowBook, returnBook } =
  await import('../api/client');

type Route = (url: string) => Response | Promise<Response>;

const requests: { url: string; init?: RequestInit }[] = [];
let route: Route = () => new Response('{}');
const originalFetch = global.fetch;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeAll(() => {
  global.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input.toString();
    requests.push({ url, init });
    return route(url);
  }) as unknown as typeof global.fetch;
});

afterAll(() => {
  global.fetch = originalFetch;
  mock.restore();
});

beforeEach(() => {
  requests.length = 0;
  saveCalls.length = 0;
  session = null;
  route = () => new Response('{}');
});

function headersOf(index: number): Record<string, string> {
  return (requests[index].init?.headers as Record<string, string>) || {};
}

describe('API client', () => {
  it('searches with auth header and query params', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    route = (url) =>
      url.includes('search-book')
        ? json({ data: [{ id: '1', book_title: 'Test', author_name: 'Author', cover_url: '' }] })
        : json({}, 500);

    const results = await searchBooks('test', 10, 5);
    expect(results).toHaveLength(1);
    expect(results[0].book_title).toBe('Test');

    expect(requests[0].url).toContain('q=test');
    expect(requests[0].url).toContain('limit=10');
    expect(requests[0].url).toContain('offset=5');
    expect(headersOf(0).Authorization).toBe('Bearer tok1');
  });

  it('lists the shelf', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    route = (url) => (url.includes('book-borrow-shelf') ? json({ data: [] }) : json({}, 500));

    const shelf = await listShelf();
    expect(shelf).toEqual([]);
    expect(requests[0].url).toContain('book-borrow-shelf');
  });

  it('pages through the whole shelf', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    let calls = 0;
    route = (url) => {
      if (!url.includes('book-borrow-shelf')) return json({}, 500);
      calls += 1;
      const offset = Number(new URL(url).searchParams.get('offset'));
      const data =
        offset === 0
          ? [
              { id: 'b1', book_id: 'b1', book_title: 'One' },
              { id: 'b2', book_id: 'b2', book_title: 'Two' },
            ]
          : offset === 2
            ? [{ id: 'b3', book_id: 'b3', book_title: 'Three' }]
            : [];
      return json({ data });
    };

    const shelf = await listAllShelf(2);

    expect(shelf.map((item) => item.book_title)).toEqual(['One', 'Two', 'Three']);
    expect(calls).toBe(2);
  });

  it('refreshes the user token on 401 and retries once', async () => {
    session = {
      deviceId: 'd1',
      userToken: 'old',
      user: { access_token: 'old', refresh_token: 'rt1', id: 'u1' },
    };
    let searchCalls = 0;
    route = (url) => {
      if (url.includes('refresh-token')) {
        return json({ data: { access_token: 'new', refresh_token: 'rt2', id: 'u1' } });
      }
      if (url.includes('search-book')) {
        searchCalls += 1;
        return searchCalls === 1
          ? json({}, 401)
          : json({ data: [{ id: '1', book_title: 'Retried', author_name: 'Author', cover_url: '' }] });
      }
      return json({}, 500);
    };

    const results = await searchBooks('test');
    expect(results[0].book_title).toBe('Retried');
    expect(requests).toHaveLength(3); // search(401), refresh, search(retry)
    expect(headersOf(2).Authorization).toBe('Bearer new');
    expect(saveCalls[0]).toMatchObject({ userToken: 'new' });
  });

  it('posts to the trust endpoint with signed PoP headers', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    session = { deviceId: 'd1', userToken: 'tok1', privatePem, publicJwk };
    route = (url) =>
      url.includes('secure_borrowkey')
        ? json({ data: { payload: 'PP2.x', url_file: 'https://cdn/book.zip' } })
        : json({}, 500);

    const access = await getSecureBorrowKey('book-1', 'device-tok', 'borrow-1', 'epustaka-1');
    expect(access.url_file).toBe('https://cdn/book.zip');

    expect(headersOf(0).Authorization).toBe('Bearer device-tok');
    expect(headersOf(0)['X-User-Authorization']).toBe('Bearer tok1');
    expect(headersOf(0)['X-Device-Signature']).toBeTruthy();
    expect(headersOf(0)['X-Body-SHA256']).toMatch(/^[0-9a-f]{64}$/);
    const body = JSON.parse(String(requests[0].init?.body));
    expect(body.book_id).toBe('book-1');
    expect(body.borrow_id).toBe('borrow-1');
    expect(body.epustaka_id).toBe('epustaka-1');
    expect(body.type).toBe('borrow');
  });

  it('rejects when no device PoP key is registered', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' }; // no privatePem/publicJwk
    route = () => json({}, 200);

    await expect(getSecureBorrowKey('book-1', 'device-tok')).rejects.toThrow(/No device PoP key registered/);
    expect(requests).toHaveLength(0); // guard fires before any fetch
  });

  it('refreshes an invalid user token before retrying a trust call', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    session = {
      deviceId: 'd1',
      userToken: 'old-user',
      privatePem,
      publicJwk,
      attestationToken: 'device-token',
      user: { access_token: 'old-user', refresh_token: 'user-refresh', id: 'u1' },
    };
    let keyCalls = 0;
    route = (url) => {
      if (url.includes('secure_borrowkey')) {
        keyCalls += 1;
        return keyCalls === 1
          ? json({ code: 'Invalid User Token', status: 401, message: 'Authentication failed' }, 401)
          : json({ data: { payload: 'PP2.x' } });
      }
      if (url.includes('/api/auth/refresh-token')) {
        return json({ data: { access_token: 'new-user', refresh_token: 'user-refresh-2', id: 'u1' } });
      }
      return json({}, 500);
    };

    const access = await getSecureBorrowKey('book-1', 'device-token');
    expect(access.payload).toBe('PP2.x');
    expect(requests).toHaveLength(3); // key(401), user refresh, key(retry)
    expect(headersOf(2).Authorization).toBe('Bearer device-token');
    expect(headersOf(2)['X-User-Authorization']).toBe('Bearer new-user');
  });

  it('refreshes the device token on a trust 401 and retries', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    session = {
      deviceId: 'd1',
      userToken: 'tok1',
      privatePem,
      publicJwk,
      attestationToken: 'old-device-token',
      attestationRefreshToken: 'dr1',
    };
    let keyCalls = 0;
    route = (url) => {
      if (url.includes('secure_borrowkey')) {
        keyCalls += 1;
        return keyCalls === 1 ? json({}, 401) : json({ data: { payload: 'PP2.x' } });
      }
      if (url.includes('/trust/api/token/refresh')) {
        return json({ data: { access_token: 'device-2', refresh_token: 'dr2' } });
      }
      return json({}, 500);
    };

    const access = await getSecureBorrowKey('book-1', 'device-tok');
    expect(access.payload).toBe('PP2.x');
    expect(requests).toHaveLength(3); // key(401), refresh, key(retry)
    expect(headersOf(2).Authorization).toBe('Bearer device-2');
  });

  it('coalesces concurrent 401 refreshes into one token request', async () => {
    session = {
      deviceId: 'd1',
      userToken: 'old',
      user: { access_token: 'old', refresh_token: 'rt1', id: 'u1' },
    };
    let refreshCalls = 0;
    route = (url) => {
      if (url.includes('/api/auth/refresh-token')) {
        refreshCalls += 1;
        return json({ data: { access_token: 'new', refresh_token: 'rt2', id: 'u1' } });
      }

      const auth = (requests.at(-1)?.init?.headers as Record<string, string> | undefined)?.Authorization;
      if (auth === 'Bearer old') return json({ message: 'expired' }, 401);
      if (url.includes('search-book')) {
        return json({ data: [{ id: '1', book_title: 'One', author_name: 'A' }] });
      }
      if (url.includes('book-borrow-shelf')) return json({ data: [] });
      return json({}, 500);
    };

    const [books, shelf] = await Promise.all([searchBooks('x'), listShelf()]);

    expect(books[0].book_title).toBe('One');
    expect(shelf).toEqual([]);
    expect(refreshCalls).toBe(1);
    expect(saveCalls).toHaveLength(1);
    expect(headersOf(requests.length - 1).Authorization).toBe('Bearer new');
  });

  it('returns the book detail when borrowing', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
      'base64url',
    );
    session = {
      deviceId: 'd1',
      userToken: 'tok1',
      privatePem,
      publicJwk,
      attestationToken: `header.${payload}.signature`,
      user: { access_token: 'tok1', id: 'u1' },
    };
    route = (url) => {
      if (url.includes('book-detail')) {
        return json({ data: { book_title: 'Detail Title', catalog_info: { organization_id: 'org' } } });
      }
      if (url.includes('epustaka-borrow')) {
        return json({ data: [{ id: 'e1', organization_id: 'org' }] });
      }
      if (url.includes('/api/webhook/profile')) {
        return json({ data: { id: 'u1', email: 'test@example.com', name: 'Test' } });
      }
      if (url.includes('/trust/api/access')) return json({ data: {} });
      return json({}, 500);
    };

    const detail = await borrowBook('book-1');

    expect(detail.book_title).toBe('Detail Title');
    expect(requests.some((request) => request.url.endsWith('/trust/api/access'))).toBe(true);
  });

  it('throws on a non-OK search response', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    route = () => json({ message: 'boom' }, 500);

    await expect(searchBooks('test')).rejects.toThrow(/API request failed/);
  });

  it('throws an API error when the trust endpoint reports failure', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    session = { deviceId: 'd1', userToken: 'tok1', privatePem, publicJwk };
    route = () => json({ success: false, message: 'nope' });

    await expect(getSecureBorrowKey('book-1', 'device-tok')).rejects.toThrow(/API error/);
  });

  it('wraps network failures on trust posts', async () => {
    const { privatePem, publicJwk } = generateP256KeyPair();
    session = { deviceId: 'd1', userToken: 'tok1', privatePem, publicJwk };
    route = () => {
      throw new TypeError('fetch failed');
    };

    await expect(getSecureBorrowKey('book-1', 'device-tok')).rejects.toThrow(/Network error/);
  });

  it('returns a book with PUT and borrow_book_id', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    route = (url) =>
      url.includes('/api/webhook/book-return') ? json({ data: { message: 'ok' } }) : json({}, 500);

    await returnBook('borrow-1');

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain('/api/webhook/book-return');
    expect(requests[0].init?.method).toBe('PUT');
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ borrow_book_id: 'borrow-1' });
    expect(headersOf(0).Authorization).toBe('Bearer tok1');
  });

  it('refreshes the user token before retrying a return', async () => {
    session = {
      deviceId: 'd1',
      userToken: 'old',
      user: { access_token: 'old', refresh_token: 'rt1', id: 'u1' },
    };
    let returnCalls = 0;
    route = (url) => {
      if (url.includes('/api/webhook/book-return')) {
        returnCalls += 1;
        return returnCalls === 1 ? json({}, 401) : json({ data: { message: 'ok' } });
      }
      if (url.includes('/api/auth/refresh-token')) {
        return json({ data: { access_token: 'new', refresh_token: 'rt2', id: 'u1' } });
      }
      return json({}, 500);
    };

    await returnBook('borrow-1');

    expect(requests).toHaveLength(3); // return(401), refresh, return(retry)
    expect(headersOf(2).Authorization).toBe('Bearer new');
    expect(JSON.parse(String(requests[2].init?.body))).toEqual({ borrow_book_id: 'borrow-1' });
  });

  it('throws when returning a book fails', async () => {
    session = { deviceId: 'd1', userToken: 'tok1' };
    route = () => json({ message: 'Not Found' }, 404);

    await expect(returnBook('borrow-1')).rejects.toThrow(/Return failed \(404\): Not Found/);
  });
});
