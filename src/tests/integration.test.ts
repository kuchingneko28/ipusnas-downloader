import { describe, expect, it } from 'bun:test';
import { loginUser } from '../api/auth';
import { listShelf, searchBooks } from '../api/client';
import { getSession } from '../core/session';

const email = process.env.IPUSNAS_EMAIL;
const password = process.env.IPUSNAS_PASSWORD;
const enabled = process.env.IPUSNAS_INTEGRATION === '1';
const hasCreds = enabled && email && password;

describe('Real API Integration', () => {
  if (!hasCreds) {
    it.skip('set IPUSNAS_INTEGRATION=1 (plus credentials) to run', () => {});
    return;
  }

  it('logs in', async () => {
    const data = await loginUser(email, password);
    expect(data).toBeDefined();
    expect(data?.access_token).toBeDefined();

    const session = getSession();
    expect(session?.email).toBe(email);
    expect(session?.userToken).toBeDefined();
  }, 30000);

  it('has a registered device session', () => {
    const session = getSession();
    expect(session?.privatePem).toBeDefined();
    expect(session?.attestationToken).toBeDefined();
  });

  it('searches', async () => {
    const books = await searchBooks('prabowo');
    expect(books.length).toBeGreaterThan(0);
  }, 30000);

  it('lists shelf', async () => {
    const shelf = await listShelf();
    expect(Array.isArray(shelf)).toBe(true);
  }, 30000);
});
