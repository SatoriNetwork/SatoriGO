// Live transaction detail — opened from a LiveHome activity row. Shows the
// direction, asset, amount, status, block height, fee (senders only) and the
// full txid, plus a "View on explorer" link that resolves the active chain's
// explorer URL template ({txid} placeholder) and opens it in a new tab. Every
// chain family has one: UTXO (per-ticker defaults), EVM (the chain's own
// explorerTxUrl), Monero (xmrchain.net, the hash only), Zcash
// (zcashexplorer.app) and Bittensor (taostats.io extrinsic page).

import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronLeft, Clock, ExternalLink, XCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { useLiveStore, nativeTickerFor, nativeDecimalsFor, isNativeAssetId, activeFamily, activeEvmChain } from '../../store/liveStore';
import { LiveNav } from './LiveNav';
import { stakingRowLabel, validatorName } from './stakingRowLabel';
import { satoriClaimRowTitle } from '../../store/satoriRewards';
import { displaySymbol } from '../../services/displaySymbol';
import { markWord, notAPayment, rowMark, useFoldRule } from './foldedActivity';
import { notNothing } from './rowFigure';
import { addCoins } from '../../services/chain/coinFigures';

interface LiveTxDetailProps {
  txid: string;
  onBack(): void;
}

/** `maxDecimals` is the CHAIN's, never a fixed 8: Monero has 12, an EVM
 *  native coin 18, and a fixed 8 rounded a 12-decimal XMR amount away. */
function fmtAmount(amount: number, maxDecimals: number): string {
  if (amount === 0) return '0';
  if (amount >= 1000) return amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return notNothing(amount, amount.toLocaleString('en-US', { maximumFractionDigits: Math.min(20, Math.max(0, maxDecimals)) }));
}

/** What the detail screen says in place of a counterparty a chain does not
 *  reveal. Monero's ring signatures and stealth addresses hide the other side
 *  of every transaction by design, so there is nothing to show or to copy. */
export const MONERO_COUNTERPARTY_NOTE = 'Not visible. Monero hides the other party by design.';

/**
 * Resolve a usable explorer URL for `txid`, or '' when this chain has none.
 *
 * SECURITY: only http/https templates are honoured, so a `javascript:`/`data:`
 * template (however it got set) can never reach window.open.
 *
 * The empty return matters: a chain with no known explorer (its default template
 * is '') must NOT fall back to the Evrmore one, which would open a foreign
 * chain's txid on Evrmore's explorer and show "not found" at best. Callers MUST
 * treat '' as "hide the explorer affordance".
 */
export function resolveExplorerUrl(template: string, txid: string): string {
  const usable = !!template && template.includes('{txid}') && /^https?:\/\//i.test(template.trim());
  // No usable template means NO explorer for this chain. It must never fall back
  // to another chain's URL (it used to fall back to Evrmore's), because that
  // resolves a foreign txid on the wrong explorer and reads as "not found".
  // A local placeholder id (e.g. Zcash's `unrecognised:<sha256>` for a tx it
  // could not parse) is not a chain hash, so no explorer can resolve it.
  if (txid.includes(':')) return '';
  return usable ? template.replace('{txid}', encodeURIComponent(txid)) : '';
}

export function LiveTxDetail({ txid, onBack }: LiveTxDetailProps) {
  const tx = useLiveStore((s) => s.txs.find((t) => t.txid === txid));
  const explorerUrlTemplate = useLiveStore((s) => s.explorerUrlTemplate);
  // The fee is always paid in the active chain's native coin (EVR or RVN).
  const nativeTicker = nativeTickerFor();
  // Native staking (Epix and any future cosmos/evm chain). Null for every other
  // transaction, and everything below then renders exactly as it did before.
  const evm = useLiveStore((s) => s.evm);
  const stakeSnapshot = useLiveStore((s) => s.evmStaking.snapshot);
  const stakeChain = activeEvmChain({ evm });
  const monikerOf = (valoper: string) =>
    stakeSnapshot?.validators.find((v) => v.valoper === valoper)?.moniker || undefined;
  // The asset as it is DRAWN: on an EVM chain `tx.asset` is a symbol its own
  // author chose (services/displaySymbol.ts).
  const shownAsset = displaySymbol(tx?.asset ?? '');
  // The native coin's precision comes from its chain (12 on Monero, 18 on an
  // EVM chain, 8 on a UTXO chain); an issued asset keeps the 8 it always had.
  const maxDecimals = tx && isNativeAssetId(tx.asset) ? nativeDecimalsFor() : 8;
  const isMonero = activeFamily() === 'monero';
  const fold = useFoldRule();
  const stakingInfo = tx?.staking;
  const claimTitle = tx ? satoriClaimRowTitle(tx) : null;
  const staking =
    stakingInfo && stakeChain
      ? stakingRowLabel(stakingInfo, {
          ticker: stakeChain.nativeTicker,
          decimals: stakeChain.nativeDecimals,
          monikerOf,
        })
      : null;

  const header = (
    <div className="sub-header">
      <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
        <ChevronLeft size={20} />
      </button>
      <h2>Transaction</h2>
      {/* Connection state, same dot-only indicator as the rest of the wallet
          (KNOWN_LIMITATIONS item 33). */}
      <SyncStatusPill compact />
    </div>
  );

  if (!tx) {
    return (
      <div className="app-frame screen-enter">
        {header}
        <div className="app-content" data-testid="live-tx-detail">
          <EmptyState
            icon={<XCircle size={20} />}
            title="Transaction not found"
            description="This transaction is no longer in your recent activity."
          />
          <Button block variant="secondary" onClick={onBack} style={{ marginTop: 12 }}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  const incoming = tx.direction === 'in';
  // On the Bitcoin kind and on Zcash a sent row of the coin is what left the wallet, the fee inside it, as
  // the top and Activity say. "Amount" is what went to the other side: nought when it was this wallet, and
  // then there is no such row. The other families keep the fee apart already.
  const holdsFee =
    !incoming && isNativeAssetId(tx.asset) && (activeFamily() === 'utxo' || activeFamily() === 'zcash');
  const amount = holdsFee ? addCoins(tx.amount, -tx.feeEvr) : tx.amount;
  const onlyFee = holdsFee && tx.feeEvr > 0 && amount === 0;
  // Somebody else's token log (foldedActivity.tsx): never "Sent" or "Received",
  // and no address offered to copy.
  const notOurs = notAPayment(tx, fold);
  const mark = rowMark(tx, fold);
  // A token with no verdict is no more vouched for than an unlisted one.
  const unvouched = mark === 'unlisted' || mark === 'unchecked' ? mark : null;
  // An asset this wallet made: nobody sent it, coin was destroyed for it, and the fee was ours.
  const destroyed = tx.destroyedNative;
  // A staking transaction is the user's own bookkeeping, never a payment from a
  // stranger: neutral tone both ways, with the arrow saying which direction the
  // coins moved (out to the module, back for a claim).
  const arrowIn = staking ? staking.incoming : incoming;
  const statusChip = tx.status === 'confirmed' ? 'success' : 'warning';
  const heroTone = notOurs ? 'warning' : statusChip === 'success' ? (staking || destroyed || unvouched ? 'neutral' : incoming ? 'success' : 'neutral') : statusChip;
  const icon = notOurs ? (
      <AlertTriangle size={26} />
    ) : tx.status === 'pending' ? (
      <Clock size={26} />
    ) : arrowIn ? (
      <ArrowDownLeft size={26} />
    ) : (
      <ArrowUpRight size={26} />
    );

  // '' when this chain ships no explorer; drives whether the link renders.
  // An EVM chain links through its OWN explorerTxUrl: the user-editable
  // template's storage slot is not chain-scoped for EVM targets, so it could
  // hold another chain's explorer. Only the txid is ever put in the URL (on
  // Monero that is the public tx hash, never a key or any private data).
  const explorerUrl = resolveExplorerUrl(
    activeFamily() === 'evm' && stakeChain?.explorerTxUrl ? stakeChain.explorerTxUrl : explorerUrlTemplate,
    tx.txid,
  );

  return (
    <div className="app-frame screen-enter">
      {header}
      <div className="app-content" data-testid="live-tx-detail">
        {/* Hero: direction icon + signed amount + status */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 0 16px' }}>
          <span className={`row-icon ${heroTone}`} style={{ width: 54, height: 54, borderRadius: 18 }}>
            {icon}
          </span>
          <div className="hero-value tnum" style={{ fontSize: 24, marginTop: 10, textAlign: 'center', overflowWrap: 'anywhere', maxWidth: '100%' }} data-testid="live-tx-amount">
            {staking
              ? staking.amountText === ''
                ? staking.title
                : staking.amountText
              : `${notOurs ? '' : incoming ? '+' : '−'}${fmtAmount(tx.amount, maxDecimals)} ${shownAsset}`}
          </div>
          <span className={`chip ${statusChip}`} style={{ marginTop: 9 }} data-testid="live-tx-status">
            {tx.status}
          </span>
        </div>

        {notOurs && (
          <div className="banner warning" style={{ marginBottom: 12, alignItems: 'flex-start' }} data-testid="live-tx-not-payment">
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              {notOurs === 'empty'
                ? 'Nothing moved: anyone can put a row like this in your history, so do not copy its address.'
                : 'An unlisted token can show a payment you never made, so do not copy this address.'}
            </span>
          </div>
        )}

        <div className="card">
          <div className="summary-table">
            {!notOurs && (
              <div className="sum-row">
                <span className="sum-key">{staking || claimTitle || destroyed ? 'Action' : 'Direction'}</span>
                <span className="sum-val" data-testid={staking ? `live-tx-staking-${tx.txid}` : undefined}>
                  {staking ? staking.title : claimTitle ?? (destroyed ? 'Made' : incoming ? 'Received' : 'Sent')}
                </span>
              </div>
            )}
            <div className="sum-row">
              <span className="sum-key">Asset</span>
              <span className="sum-val">
                {shownAsset}
                {unvouched && (
                  <span className="asset-badge warning" style={{ fontSize: 10, marginLeft: 6 }} data-testid="live-tx-copy">
                    {markWord(unvouched)}
                  </span>
                )}
              </span>
            </div>
            {/* A claim carries no amount: the chain pays whatever accrued, so
                the row is absent rather than showing a 0 that is not true. */}
            {(!staking || staking.amountText !== '') && !onlyFee && (
              <div className="sum-row">
                <span className="sum-key">Amount</span>
                <span className="sum-val tnum">
                  {staking ? staking.amountText : `${fmtAmount(amount, maxDecimals)} ${shownAsset}`}
                </span>
              </div>
            )}
            {/* The FULL operator address, never only the moniker: a moniker is a
                name the validator chose for itself and two can share one, the
                address cannot be spoofed. Same rule as the review step. */}
            {stakingInfo && (
              <div className="sum-row">
                <span className="sum-key">{stakingInfo.validatorDst ? 'From validator' : 'Validator'}</span>
                <span
                  className="sum-val mono"
                  data-testid="live-tx-staking-validator"
                  style={{ fontSize: 11, wordBreak: 'break-all', textAlign: 'right' }}
                >
                  {validatorName(stakingInfo.validator, monikerOf)}
                  <br />
                  {stakingInfo.validator}
                </span>
              </div>
            )}
            {stakingInfo?.validatorDst && (
              <div className="sum-row">
                <span className="sum-key">To validator</span>
                <span
                  className="sum-val mono"
                  data-testid="live-tx-staking-validator-dst"
                  style={{ fontSize: 11, wordBreak: 'break-all', textAlign: 'right' }}
                >
                  {validatorName(stakingInfo.validatorDst, monikerOf)}
                  <br />
                  {stakingInfo.validatorDst}
                </span>
              </div>
            )}
            <div className="sum-row">
              <span className="sum-key">Date</span>
              <span className="sum-val">
                {new Date(tx.timestamp).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'medium',
                })}
              </span>
            </div>
            {destroyed ? (
              <div className="sum-row">
                <span className="sum-key">Destroyed for good</span>
                <span className="sum-val tnum">{fmtAmount(destroyed, nativeDecimalsFor())} {nativeTicker}</span>
              </div>
            ) : (
              <div className="sum-row">
                <span className="sum-key">{notOurs ? 'Address' : incoming ? 'From' : 'To'}</span>
                {tx.counterparty ? (
                  <span className="sum-val mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                    {`${tx.counterparty.slice(0, 10)}…${tx.counterparty.slice(-6)}`}
                    {!notOurs && <CopyButton value={tx.counterparty} label="Copy address" size={12} />}
                  </span>
                ) : isMonero ? (
                  // Readable, not truncated, and NOT copyable: there is no
                  // address behind it.
                  <span className="sum-val text-dim" data-testid="live-tx-counterparty-private" style={{ fontSize: 11, textAlign: 'right' }}>
                    {MONERO_COUNTERPARTY_NOTE}
                  </span>
                ) : (
                  <span className="sum-val mono" style={{ fontSize: 11 }}>n/a</span>
                )}
              </div>
            )}
            {(!incoming || destroyed) && tx.feeEvr > 0 && (
              <div className="sum-row">
                <span className="sum-key">Network fee</span>
                <span className="sum-val tnum">{fmtAmount(tx.feeEvr, nativeDecimalsFor())} {nativeTicker}</span>
              </div>
            )}
            {tx.blockHeight !== undefined && (
              <div className="sum-row">
                <span className="sum-key">Block height</span>
                <span className="sum-val tnum">{tx.blockHeight.toLocaleString('en-US')}</span>
              </div>
            )}
          </div>
        </div>

        {/* Full txid — monospace + copyable */}
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-label" style={{ marginTop: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Transaction ID</span>
            <CopyButton value={tx.txid} label="Copy transaction id" size={12} testId="live-tx-copy-txid" />
          </div>
          <span
            className="mono"
            data-testid="live-tx-txid"
            style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)' }}
          >
            {tx.txid}
          </span>
        </div>

        {/* Hidden entirely on a chain with no known explorer: an inert or
            wrong-chain link is worse than no link at all. */}
        {explorerUrl !== '' && (
          <div style={{ marginTop: 12, textAlign: 'center' }}>
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="link"
              data-testid="live-tx-explorer"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}
            >
              <ExternalLink size={13} />
              View on explorer
            </a>
          </div>
        )}
      </div>
      <LiveNav />
    </div>
  );
}
