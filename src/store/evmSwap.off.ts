// './evmSwap' in a build without swap (the iPhone app): swapOff() in
// vite.config.ts puts this file in its place. The store's swap actions keep
// their imports and are never reached, because no chain reports `swap: true`
// (see uniswapV3.off.ts) and so no screen offers the action.
import type * as Real from './evmSwap';

const absent = (): never => {
  throw new Error('Swap is not part of this build.');
};

export const SWAP_PLAN_MAX_AGE_MS: typeof Real.SWAP_PLAN_MAX_AGE_MS = 120_000;
export const SWAP_FOLLOW_POLL_MS: typeof Real.SWAP_FOLLOW_POLL_MS = 4_000;
export const SWAP_FOLLOW_MAX_MS: typeof Real.SWAP_FOLLOW_MAX_MS = 180_000;
export const EMPTY_SWAP: Real.SwapState = Object.freeze({ quote: null, quoting: false, plan: null, planning: false, permitAsk: false, error: null });

export class SwapNeedsApprovalError extends Error {}
export class SwapUnreachableError extends Error {}

export const swapNeedsImpactAck: typeof Real.swapNeedsImpactAck = () => true;
export const quoteSwap: typeof Real.quoteSwap = absent;
export const swapAllowanceReady: typeof Real.swapAllowanceReady = absent;
export const swapPermitAvailable: typeof Real.swapPermitAvailable = absent;
export const buildSwapApprovePlan: typeof Real.buildSwapApprovePlan = absent;
export const buildSwapPlan: typeof Real.buildSwapPlan = absent;
