/** Parse a positive CLI timeout in seconds, falling back when invalid. */
export function timeoutSeconds(value: string | undefined, fallback: number): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}
