// What Settings says an exported history holds. Not "all" while older transactions may still be
// listed: an EVM account's history source is asked a page at a time.

/** Rows in one page of an EVM history source. A shorter list had nothing cut from it. */
const SOURCE_PAGE_ROWS = 100;

export function exportNote(count: number, evm: boolean, canLoadOlder: boolean | null): string {
  if (count === 0) return 'No transactions yet. Exports a header-only CSV file.';
  if (evm && canLoadOlder !== false && count >= SOURCE_PAGE_ROWS) {
    return `Download the ${count} transactions listed so far as a CSV file. For older ones, first press Load older at the end of Activity.`;
  }
  return `Download all ${count} transaction${count === 1 ? '' : 's'} as a CSV file.`;
}
