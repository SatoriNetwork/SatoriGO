import { onTestFinished, vi } from 'vitest';

const Real = Intl.NumberFormat;

/** A phone in that language, to whatever asks Intl without naming one: until the test ends. */
export function phoneLanguage(locale: string): void {
  const spy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (locales?: unknown, options?: Intl.NumberFormatOptions) {
    return new Real((locales as string | undefined) ?? locale, options);
  } as never);
  onTestFinished(() => void spy.mockRestore());
}
