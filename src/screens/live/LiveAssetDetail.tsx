// Per-asset detail screen — shown when a row on the Live home is clicked.
// Displays one asset's logo, name and balance, and offers Receive / Send.
// Sending is enabled for EVR and every issued asset (asset transfers pay an EVR fee).

import { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, Gift, Info, Landmark, Trash2, Lock } from 'lucide-react';
import { ActivityPager } from '../../components/ActivityPager';
import { TokenIcon } from '../../components/BrandLogo';
import { UntrustedTokenBanner } from '../../components/UntrustedTokenBadge';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { formatAmount, formatListAmount } from '../../services/chain/amounts';
import { notNothing, rowFigure, rowName } from './rowFigure';
import { txAmountDecimals } from './LiveHome';
import { EmptyState } from '../../components/EmptyState';
import { useLiveStore, activeFamily, isRemovableAsset, nativeTickerFor, nativeDecimalsFor, chainDisplayName } from '../../store/liveStore';
import { allPendingSatoriRewards, satoriClaimRowTitle, SATORI_CLAIM_TITLE } from '../../store/satoriRewards';
import { satoriLockText } from '../../store/evmSend';
import { isLegacyAsset, getAssetNote } from '../../services/assetNotes';
import { displaySymbol } from '../../services/displaySymbol';
import { ACTIVITY_PER_PAGE, paginate } from '../../services/activityFeed';
import type { LiveAssetBalance, LiveTransaction } from '../../services/chain/electrumProvider';
import { LiveNav } from './LiveNav';
import { unreadAmount } from './firstLoad';
import { Skeleton } from '../../components/Skeleton';
import { useAssetFiat } from './useFiat';
import { OldPriceNote } from './OldPriceNote';
import { formatFiatValue } from '../../services/fiat';
import { amountToNumber } from '../../services/chain/amounts';
import { stakingRowLabel } from './stakingRowLabel';
import { normalizeAssetName } from '../../services/chain/assetName';
import { FoldNote, isCopy, markWord, notAPayment, unjudgedMark, useFoldRule, type Folded } from './foldedActivity';

interface LiveAssetDetailProps {
  asset: LiveAssetBalance;
  onBack(): void;
  onReceive(): void;
  onSend(): void;
  onSelectTx(txid: string): void;
  /** Open the staking screen for this chain. Provided ONLY for the asset that
   *  can be staked on the ACTIVE chain (SATORI for Satori pool staking on
   *  Base; the native coin on a chain with native staking, e.g. EPIX), and
   *  LiveApp is what decides which. When absent, the Stake action is not
   *  shown, and its absence is the whole gate. */
  onStake?(): void;
  /** Open the Satori reward claims. Provided only for SATORI on Base. */
  onRewards?(): void;
}

/** Human sub-label for an asset row. The chain's own displayName is used rather
 *  than a per-chain ternary, which used to fall through to "EVRmore asset" on
 *  every chain added after Ravencoin. */
function assetSubLabel(asset: LiveAssetBalance, nativeTicker: string, chainName: string): string {
  if (asset.name === nativeTicker) return chainName;
  if (asset.name.includes('SATORI')) return 'Satori Network';
  return `${chainName} asset`;
}

/** Format a whole-unit amount using the asset's declared decimal precision. */
function fmtWithDecimals(amount: number, decimals: number): string {
  if (amount === 0) return '0';
  const maxFractionDigits = Math.max(0, Math.min(decimals, 20));
  return amount.toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits });
}

/** A row's title, which can name an asset of 31 characters, where the row is too narrow for all it says. */
const GIVES_WAY = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;

/** Compact activity row for one of this asset's transactions. */
export function AssetTxRow({
  tx,
  decimals,
  onOpen,
  monikerOf,
  quiet,
}: {
  tx: LiveTransaction;
  decimals: number;
  onOpen(txid: string): void;
  monikerOf?: (valoper: string) => string | undefined;
  /** A folded row (it moved nothing) put back, or one whose token has no
   *  verdict (foldedActivity.tsx): drawn quiet, with why. */
  quiet?: Folded | null;
}) {
  const isIn = tx.direction === 'in';
  // The ticker as it is DRAWN: on an EVM chain `tx.asset` is the token's own
  // symbol, so it is sanitised before it reaches the screen, including where it
  // is laundered through stakingRowLabel's amountText.
  const shownAsset = displaySymbol(tx.asset);
  // Native staking: this asset's own list would otherwise show a delegation as
  // "Sent 0 EPIX", which is the one reading that is actively wrong.
  const staking = tx.staking ? stakingRowLabel(tx.staking, { ticker: shownAsset, decimals, monikerOf }) : null;
  // An asset this wallet made: nobody sent it, and coin was destroyed for it.
  const destroyed = tx.destroyedNative;
  const positiveTone = staking || quiet || destroyed ? false : isIn;
  const arrowIn = staking ? staking.incoming : isIn;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen(tx.txid)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(tx.txid);
        }
      }}
      aria-label={`Open transaction ${tx.txid.slice(0, 10)}`}
      data-testid={`live-tx-row-${tx.txid.slice(0, 8)}`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 10,
        padding: '10px 2px',
        borderBottom: '1px solid var(--border)',
        cursor: 'pointer',
        width: '100%',
        textAlign: 'left',
        opacity: quiet ? 0.6 : undefined,
      }}
    >
      <div
        style={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: positiveTone ? 'var(--success-bg)' : 'var(--card)',
          color: positiveTone ? 'var(--success)' : 'var(--text-dim)',
          flexShrink: 0,
        }}
      >
        {arrowIn ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
      </div>
      <div style={{ flex: `9999 1 ${quiet ? 7 : 4.5}em`, minWidth: 0, maxWidth: 'max-content' }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <span style={GIVES_WAY} {...(staking ? { 'data-testid': `live-tx-staking-${tx.txid}` } : {})}>
            {staking ? staking.title : satoriClaimRowTitle(tx) ?? (destroyed ? `Made ${shownAsset}` : isIn ? 'Received' : 'Sent')}
          </span>
          {tx.status === 'pending' && (
            <span className="chip warning" style={{ fontSize: 9, padding: '1px 5px', flexShrink: 0 }}>pending</span>
          )}
          {quiet && <span className="asset-badge warning" style={{ fontSize: 10 }}>{markWord(quiet)}</span>}
        </div>
        <div
          className="text-dim"
          style={{ fontSize: 10.5, marginTop: 1, overflowWrap: 'anywhere' }}
        >
          {staking
            ? staking.subtitle
            : `${new Date(tx.timestamp).toLocaleDateString()}${destroyed ? ` · ${fmtWithDecimals(destroyed, nativeDecimalsFor())} ${nativeTickerFor()} destroyed` : ''}`}
        </div>
      </div>
      {/* This column gives way first, down to its figure (the coin's name goes under it), and only then the
          left one: the title is cut and the line under it wraps. Where the amount would leave the left one no
          room for the pending mark (4.5em), or a quiet row's longer mark (7em), it takes a line of its own. */}
      <div
        style={{
          flex: '1 0 min-content',
          textAlign: 'right',
          fontSize: 12.5,
          fontWeight: 600,
          color: positiveTone ? 'var(--success)' : 'var(--text)',
        }}
      >
        {staking ? (
          staking.amountText
        ) : (
          <>
            <span style={{ whiteSpace: 'nowrap' }}>{`${isIn ? '+' : '-'}${rowFigure(tx.amount, fmtWithDecimals(tx.amount, txAmountDecimals(tx.asset)))}`}</span>
            {rowName(shownAsset)}
          </>
        )}
      </div>
    </div>
  );
}

export function LiveAssetDetail({ asset, onBack, onReceive, onSend, onSelectTx, onStake, onRewards }: LiveAssetDetailProps) {
  const removeAsset = useLiveStore((s) => s.removeAsset);
  const txs = useLiveStore((s) => s.txs);
  // The coin's row is made up, at 0, where the list is empty.
  const unread = useLiveStore(unreadAmount);
  const stakingStatuses = useLiveStore((s) => s.staking.addressStatuses);
  // Validator names for a native-staking row below, from the same cache the
  // Stake screen fills. Undefined on every chain without it, and a row then
  // names the validator by its shortened operator address.
  const stakeValidators = useLiveStore((s) => s.evmStaking.snapshot?.validators);
  const monikerOf = (valoper: string) => stakeValidators?.find((v) => v.valoper === valoper)?.moniker || undefined;
  const nativeTicker = nativeTickerFor();
  // The caller decides WHICH asset can be staked on this chain (see onStake):
  // re-checking the asset name here would hardcode Satori pool staking and hide
  // the action on every other kind, which is exactly what it used to do.
  const canStake = !!onStake;
  const address = useLiveStore((s) => s.address);
  const rewardsState = useLiveStore((s) => s.satoriRewards);
  const pendingRewards = onRewards && address ? allPendingSatoriRewards(rewardsState, address) : null;
  const lockText =
    onRewards && rewardsState.snapshot?.address === address ? satoriLockText(rewardsState.snapshot.lock) : null;
  // "Staked" header chip when the SATORI address is registered with a
  // pool. Nice-to-have; only meaningful once the staking screen has fetched status.
  const isStaked = canStake && stakingStatuses.some((s) => s.poolAddress);

  // This asset's transactions only (an EVM token by its symbol in any case, but no copy of a vouched one's
  // name and no token's row on the coin's page; a chain asset by its own rule), then one page of them. `paginate` clamps the page itself, so a page that
  // has gone out of range (the list shrank, or a chain switch emptied it)
  // resolves to a valid one rather than rendering blank.
  const isEvm = activeFamily() === 'evm';
  // The asset as it is DRAWN. `asset.name` stays raw for the filter above, the
  // removal call, the data-testid and the icon lookup.
  const shownName = displaySymbol(asset.name);
  const fold = useFoldRule();
  const assetTxs = useMemo(() => {
    const clean = isEvm ? (n: string) => n.toUpperCase() : normalizeAssetName;
    const wanted = clean(asset.name);
    return txs.filter(
      (t) => clean(t.asset) === wanted && (asset.isNative ? !t.contractAddress : !isCopy(t, fold)),
    );
  }, [txs, asset.name, asset.isNative, isEvm, fold]);
  const [page, setPage] = useState(1);
  // Rows that moved nothing are folded as on Home. A token's own list never
  // folds its rows for being unlisted.
  const [showFolded, setShowFolded] = useState(false);
  const isEmpty = (tx: LiveTransaction) => notAPayment(tx, fold) === 'empty';
  const folded = assetTxs.filter(isEmpty).map(() => 'empty' as const);
  const listedTxs = showFolded ? assetTxs : assetTxs.filter((tx) => !isEmpty(tx));
  // Price, value and 24h move, under the Home list's own pricing rule.
  const { unit: unitFiat, change24h, asOf: priceAsOf } = useAssetFiat(asset.name, asset.isNative);
  const change = change24h == null ? null : Math.round(change24h * 10) / 10;
  const pageOfTxs = paginate(listedTxs, page, ACTIVITY_PER_PAGE);

  const handleRemove = () => {
    removeAsset(asset.name);
    onBack();
  };

  return (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>{shownName}</h2>
        {/* Connection state, same dot-only indicator as the rest of the wallet
            (KNOWN_LIMITATIONS item 33). */}
        <SyncStatusPill compact />
      </div>

      <div className="app-content" data-testid="live-asset-detail">
        {!asset.isNative && <UntrustedTokenBanner symbol={asset.name} />}
        {isLegacyAsset(asset.name, nativeTicker) && (
          <div
            className="banner info"
            data-testid="legacy-asset-banner"
            style={{ alignItems: 'flex-start' }}
          >
            <Info size={14} />
            <span style={{ overflowWrap: 'anywhere' }}>{getAssetNote(asset.name, nativeTicker)?.note}</span>
          </div>
        )}

        {/* Asset identity + balance hero */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 5,
            padding: '2px 0 12px',
          }}
        >
          <TokenIcon assetId={asset.name} size={40} />
          {/* Title may wrap (a long asset name breaks onto lines instead of
              overflowing the centered header); the Staked chip stays on its own row. */}
          <div
            style={{
              fontWeight: 700,
              fontSize: 16,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 8,
              maxWidth: '100%',
              wordBreak: 'break-word',
              textAlign: 'center',
            }}
          >
            {shownName}
            {isStaked && (
              <span className="chip" data-testid="live-asset-staked-chip" style={{ fontSize: 10 }}>
                Staked
              </span>
            )}
          </div>
          <div className="text-dim" style={{ fontSize: 12 }}>{assetSubLabel(asset, nativeTicker, chainDisplayName())}</div>
          {lockText && (
            <div
              data-testid="live-asset-lock"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 12px',
                borderRadius: 10,
                maxWidth: '100%',
                color: 'var(--warning)',
                background: 'var(--warning-bg)',
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              <Lock size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
              {lockText}
            </div>
          )}
          {pendingRewards && (
            <button
              type="button"
              onClick={onRewards}
              data-testid="live-asset-rewards-summary"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 2,
                padding: '6px 12px',
                borderRadius: 10,
                maxWidth: '100%',
                color: 'var(--warning)',
                background: 'var(--warning-bg)',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Gift size={13} aria-hidden="true" />
                {pendingRewards.isLowerBound ? 'At least ' : ''}
                {formatListAmount(pendingRewards.totalBase, asset.scale)} SATORI to claim
              </span>
              {pendingRewards.parts.map((part) => (
                <span key={part.kind} style={{ fontSize: 10.5, fontWeight: 500 }}>
                  {SATORI_CLAIM_TITLE[part.kind]}: {formatListAmount(part.amountBase, asset.scale)}
                </span>
              ))}
              {pendingRewards.evrKeyBase > 0n && (
                <span style={{ fontSize: 10.5, fontWeight: 500 }}>
                  Old Evrmore key: {formatListAmount(pendingRewards.evrKeyBase, asset.scale)}
                </span>
              )}
            </button>
          )}
          {(() => {
            // The asset's OWN divisions cap what is shown; `scale` is what the
            // number is stored in. They differ for an asset with divisions < 8.
            const ownDigits = Math.max(0, Math.min(asset.decimals, asset.scale));
            const full = formatAmount(asset.amountBase, asset.scale, { grouping: true, maxFractionDigits: ownDigits });
            // An 18 decimal token would fill two lines of hero type, so the
            // figure stops at 8 places (truncated) and the rest is in the tooltip.
            const shown = notNothing(
              amountToNumber(asset.amountBase, asset.scale),
              formatAmount(asset.amountBase, asset.scale, { grouping: true, maxFractionDigits: Math.min(ownDigits, 8) }),
            );
            if (unread === 'Loading…') return <Skeleton width={160} height={36} style={{ margin: '4px auto' }} />;
            return (
              <div
                className="hero-value"
                data-testid={`live-asset-detail-balance-${asset.name}`}
                title={unread || full === shown ? undefined : `${full} ${shownName}`}
                style={{
                  marginTop: 4,
                  maxWidth: '100%',
                  textAlign: 'center',
                  wordBreak: 'break-word',
                  // A long figure steps down in size so it stays on one line.
                  ...(shown.length > 16 ? { fontSize: 19 } : shown.length > 11 ? { fontSize: 23 } : {}),
                }}
              >
                {unread ?? shown}
                <span style={{ fontSize: 15, fontWeight: 500, marginLeft: 8, color: 'var(--text-dim)' }}>
                  {shownName}
                </span>
              </div>
            );
          })()}
          {/* What it is worth, the unit price and the 24h move: the same three
              facts its row on Home shows, which this screen used to drop. */}
          {unitFiat && !unread && (
            <div className="text-dim" data-testid="live-asset-detail-fiat" style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums', textAlign: 'center' }}>
              <span style={{ fontWeight: 600, color: 'var(--text)' }}>
                {formatFiatValue({ value: amountToNumber(asset.amountBase, asset.scale) * unitFiat.value, currency: unitFiat.currency })}
              </span>
              {` · ${formatFiatValue(unitFiat)} each`}
              {change != null && (
                <span
                  data-testid="live-asset-detail-change"
                  style={{ color: change < 0 ? 'var(--danger)' : change > 0 ? 'var(--success)' : undefined }}
                >
                  {` · ${change > 0 ? '+' : ''}${change.toFixed(1)}% 24h`}
                </span>
              )}
            </div>
          )}
          {unitFiat && <OldPriceNote asOfs={[priceAsOf]} />}
        </div>

        {/* Primary actions */}
        {/* Send before Receive — the same order the Home screen uses. */}
        <div className="actions-row" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="action-round"
            onClick={onSend}
            data-testid="live-asset-detail-send"
          >
            <div className="action-circle">
              <ArrowUpRight size={20} />
            </div>
            Send
          </button>
          <button
            type="button"
            className="action-round"
            onClick={onReceive}
            data-testid="live-asset-detail-receive"
          >
            <div className="action-circle">
              <ArrowDownLeft size={20} />
            </div>
            Receive
          </button>
          {canStake && (
            <button
              type="button"
              className="action-round"
              onClick={onStake}
              data-testid="live-stake-button"
            >
              <div className="action-circle">
                <Landmark size={20} />
              </div>
              Stake
            </button>
          )}
          {onRewards && (
            <button
              type="button"
              className="action-round"
              onClick={onRewards}
              data-testid="live-rewards-button"
            >
              <div className="action-circle" style={{ position: 'relative' }}>
                <Gift size={20} />
                {pendingRewards && (
                  <span className="reward-dot reward-pulse" data-testid="live-rewards-button-dot" aria-label="Rewards to claim" />
                )}
              </div>
              Rewards
            </button>
          )}
        </div>

        {/* EVR and SATORIEVR are never removable (PROTECTED_ASSETS). */}
        {isRemovableAsset(asset.name) && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleRemove}
            data-testid="live-asset-detail-remove"
            style={{ width: '100%', marginTop: 4 }}
          >
            <Trash2 size={13} /> Remove from list
          </button>
        )}

        {/* This asset's activity. PAGED, exactly like the main Activity tab
            (live testing 2026-08-25: no pagination in Activity,
            seen with USDT on EVM BNB; this screen was the
            one that had none, and simply rendered every matching row in one
            unbroken scroll). Same page size, same controls, same "Load older"
            on the last page, because it is the same component. */}
        <div className="section-label" style={{ marginTop: 18 }}>Activity</div>
        <div data-testid="live-asset-activity">
          {assetTxs.length === 0 ? (
            <EmptyState
              icon={<ArrowDownLeft size={20} />}
              title={`No ${shownName} activity yet`}
              description={`Transactions involving ${shownName} will appear here.`}
            />
          ) : (
            <div>
              {folded.length > 0 && (
                <FoldNote
                  folded={folded}
                  showing={showFolded}
                  onToggle={() => {
                    setShowFolded(!showFolded);
                    setPage(1);
                  }}
                />
              )}
              {pageOfTxs.items.map((tx) => (
                <AssetTxRow
                  key={tx.txid}
                  tx={tx}
                  decimals={asset.decimals}
                  onOpen={onSelectTx}
                  monikerOf={monikerOf}
                  quiet={isEmpty(tx) ? 'empty' : unjudgedMark(tx, fold)}
                />
              ))}
            </div>
          )}
          <ActivityPager
            page={pageOfTxs.page}
            totalPages={pageOfTxs.totalPages}
            onPage={setPage}
            idPrefix="asset-activity"
          />
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
