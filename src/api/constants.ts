/** Shared API host. Override for testing or a mirror. */
export const BASE_URL = (process.env.IPUSNAS_BASE_URL || 'https://backend-ipusnas.perpusnas.go.id').replace(
  /\/+$/,
  '',
);
