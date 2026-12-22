// './uniswapV3' in a build without swap (the iPhone app): swapOff() in
// vite.config.ts puts this file in its place, so the build carries no router
// address and no swap encoder. With no deployment for any chain, every chain
// reports `swap: false` (store/evmChains.ts) and the Swap action is never shown.
export function uniswapV3For(_chainKey: string): null {
  return null;
}
