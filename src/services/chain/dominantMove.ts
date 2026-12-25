// What a transaction's row is about, said once for one address's read (electrumProvider.ts) and for the wallet's
// rows put together (mergeTransactions): the asset that moved, the one that moved most where several did, and the
// coin only where no asset moved. An asset's count and the coin's are no measure of each other: one token moved
// is the row, however much coin paid its fee.

/** `[name, net]` of the asset in `assets` that moved most, or `otherwise` where none did. */
export function dominantMove(assets: Iterable<[string, number]>, otherwise: [string, number]): [string, number] {
  let row = otherwise;
  let most = 1e-9;
  for (const [name, net] of assets) {
    if (Math.abs(net) > most) {
      row = [name, net];
      most = Math.abs(net);
    }
  }
  return row;
}
