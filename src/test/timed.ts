/** What `act` gave, and how long it took in seconds. */
export async function timed<T>(act: () => Promise<T>): Promise<[T, number]> {
  const from = performance.now();
  const gave = await act();
  return [gave, Math.round((performance.now() - from) / 10) / 100];
}
