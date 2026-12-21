import { useMemo, useState } from 'react';
import { QRCodeView } from '../../components/QRCodeView';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { CopyButton } from '../../components/CopyButton';
import { Button } from '../../components/Button';
import { TokenIcon } from '../../components/BrandLogo';
import { useLiveStore, nativeTickerFor, assetsSupported, chainDisplayName, activeFamily, type ReceiveAddress } from '../../store/liveStore';
import { ChevronLeft, Plus } from 'lucide-react';
import { LiveNav } from './LiveNav';

// The chain name comes from chainParams via chainDisplayName(); this screen used
// to keep its own hand-maintained ticker table, which silently went stale every
// time a chain was added.

interface LiveReceiveProps {
  onBack(): void;
  /** Kept for call-site compatibility; the receive address is chain-wide, so the
   *  screen no longer branches on a specific asset. */
  initialAsset?: string;
}

/** Middle-truncate an address for the compact picker rows. */
function shortAddr(address: string): string {
  return address.length > 22 ? `${address.slice(0, 10)}…${address.slice(-8)}` : address;
}

const offered = (a: ReceiveAddress) => !a.change && !a.legacy;

export function LiveReceive({ onBack }: LiveReceiveProps) {
  const address = useLiveStore((s) => s.address);
  // Change-chain and legacy addresses are counted and spendable but never offered here.
  const allAddresses = useLiveStore((s) => s.addresses);
  const addresses = useMemo(() => allAddresses.filter(offered), [allAddresses]);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const addReceiveAddress = useLiveStore((s) => s.addReceiveAddress);

  // The active chain's native ticker (EVR / RVN / BTGS) and full network name.
  // Every asset on an asset-capable chain shares ONE receive address, so the
  // screen shows the network, not a per-asset picker.
  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  const nativeTicker = nativeTickerFor();
  const networkName = chainDisplayName();
  // Whether the active chain has an asset protocol at all — gates whether the
  // helper text below mentions "or any {chain} asset". Capability-driven, never
  // a hardcoded ticker check, so a future plain chain needs no edit here.
  const canHoldAssets = assetsSupported();

  // The active wallet's kind gates the add-address affordance: only seed wallets
  // can derive more addresses (a pk / Satori wallet has one fixed address). An
  // EVM account is ALSO single-address by design (one key, one address on
  // every EVM chain, see the EVM engine design notes §1), so it is excluded here
  // too rather than opening a form the store would just refuse.
  const isSeedWallet = activeWallet?.kind === 'seed' && activeFamily() !== 'evm';

  // Which derived address the QR / copy row shows. Default = primary (index 0);
  // falls back to the primary when the selection is stale (e.g. wallet switch).
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selected = addresses.find((a) => a.index === selectedIndex);
  const shownAddress = selected?.address ?? address;
  const shownIndex = selected?.index ?? 0;

  const [addrError, setAddrError] = useState('');
  const [addrBusy, setAddrBusy] = useState(false);

  const handleNewAddress = async () => {
    if (addrBusy) return;
    setAddrError('');
    setAddrBusy(true);
    const res = await addReceiveAddress();
    setAddrBusy(false);
    if (!res.ok) {
      setAddrError(res.error ?? 'Could not add a new address.');
      return;
    }
    // Select the freshly derived address (always the last one offered).
    const list = useLiveStore.getState().addresses.filter(offered);
    const last = list[list.length - 1];
    if (last) setSelectedIndex(last.index);
  };

  // On a chain with an asset protocol, one address receives the native coin
  // AND every asset on it. On a plain chain (no asset protocol, e.g. Bitcoin
  // Gold) only the native coin can ever land here, so the copy must not
  // mention assets that cannot exist.
  const helper = canHoldAssets
    ? `Send ${nativeTicker} or any ${networkName} asset here. Every asset shares this address.`
    : `Send ${nativeTicker} to this address.`;

  return (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>Receive</h2>
        {/* Connection state, same dot-only indicator as the rest of the wallet
            (KNOWN_LIMITATIONS item 33). */}
        <SyncStatusPill compact />
      </div>
      <div className="app-content" data-testid="live-receive">
        {/* Network header: which chain this address is on. Assets are not listed
            here, because every asset on the chain shares this one address. */}
        <div
          data-testid="live-receive-network"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 12px',
            marginBottom: 12,
            borderRadius: 'var(--r-md)',
            background: 'var(--card)',
            border: '1px solid var(--border)',
          }}
        >
          <TokenIcon assetId={nativeTicker} size={26} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{nativeTicker}</div>
            <div className="text-dim" style={{ fontSize: 11 }}>{networkName} network</div>
          </div>
        </div>

        <p className="text-dim" style={{ fontSize: 12, margin: '0 2px 10px', lineHeight: 1.45 }}>
          {helper}
        </p>

        {/* Address picker — only when the wallet has derived MORE than one. */}
        {addresses.length > 1 && (
          <div
            data-testid="live-receive-address-picker"
            style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}
          >
            {addresses.map((a) => {
              const isActive = a.index === shownIndex;
              return (
                <button
                  key={a.index}
                  type="button"
                  onClick={() => setSelectedIndex(a.index)}
                  data-testid={`live-receive-addr-${a.index}`}
                  aria-pressed={isActive}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    borderRadius: 'var(--r-md)',
                    cursor: 'pointer',
                    fontSize: 11.5,
                    textAlign: 'left',
                    background: isActive ? 'var(--accent-soft)' : 'var(--card)',
                    color: isActive ? 'var(--accent-text)' : 'var(--text-dim)',
                    border: isActive
                      ? '1px solid color-mix(in srgb, var(--accent) 45%, transparent)'
                      : '1px solid var(--border)',
                    transition: 'all 0.15s',
                  }}
                >
                  <span style={{ fontWeight: 700, flexShrink: 0 }}>#{a.index}</span>
                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {shortAddr(a.address)}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Sized so the address AND its copy control clear the tab bar in the
            400x600 popup without scrolling (the copy row used to sit under it). */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <div className="qr-card" data-testid="live-receive-qr">
            <QRCodeView value={shownAddress} size={148} />
          </div>

          <div className="addr-box" style={{ width: '100%' }} data-testid="live-receive-address">
            <span className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{shownAddress}</span>
          </div>

          {/* THE action of this screen, so a button and not a grey caption (1.6.7). */}
          <CopyButton value={shownAddress} label="Copy address" text="Copy address" size={14} testId="live-receive-copy" />

          {/* New address — seed wallets only (pk wallets have one fixed address). */}
          {isSeedWallet && (
            <div style={{ width: '100%' }}>
              <Button
                variant="secondary"
                size="sm"
                block
                icon={<Plus size={14} />}
                loading={addrBusy}
                onClick={() => void handleNewAddress()}
                data-testid="live-receive-new-address"
              >
                New address
              </Button>
              {addrError && (
                <span
                  role="alert"
                  data-testid="live-receive-address-error"
                  style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 6 }}
                >
                  {addrError}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
