/**
 * The promise's answer, or `fallback()` when it has not answered in `ms`: a safety net for a read that may
 * never return, not flow control. The late answer is dropped. A rejection passes through unchanged.
 */
export async function withDeadline<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback()), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
