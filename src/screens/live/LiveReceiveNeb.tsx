// Receive screen for a NEB wallet (docs/design/neb-engine.md section 10): the
// one address, QR, copy. Same layout as LiveReceiveTao.tsx.

import { CheckCircle, ChevronLeft } from 'lucide-react';
import { QRCodeView } from '../../components/QRCodeView';
import { CopyButton } from '../../components/CopyButton';
import { TokenIcon } from '../../components/BrandLogo';
import { useLiveStore } from '../../store/liveStore';
import { NEB_CHAIN } from '../../store/nebChain';
import { LiveNav } from './LiveNav';

interface LiveReceiveNebProps {
  onBack(): void;
}

export function LiveReceiveNeb({ onBack }: LiveReceiveNebProps) {
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  const address = activeWallet?.address ?? '';

  if (!address) {
    return (
      <div className="app-frame screen-enter">
        <div className="sub-header">
          <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
            <ChevronLeft size={20} />
          </button>
          <h2>Receive NEB</h2>
          <span />
        </div>
        <div className="app-content">
          <div className="banner danger" data-testid="live-neb-receive-closed">
            Your NEB wallet is not ready yet. Unlock it to receive.
          </div>
        </div>
        <LiveNav />
      </div>
    );
  }

  return (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>Receive</h2>
        <span />
      </div>
      <div className="app-content" data-testid="live-neb-receive">
        <div className="banner info" style={{ marginBottom: 14 }}>
          <CheckCircle size={14} />
          This is your real NEB address.
        </div>

        <div
          data-testid="live-neb-receive-network"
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
          <TokenIcon assetId="NEB" size={26} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>NEB</div>
            <div className="text-dim" style={{ fontSize: 11 }}>{NEB_CHAIN.displayName} network</div>
          </div>
        </div>

        <p className="text-dim" style={{ fontSize: 12, margin: '0 2px 14px', lineHeight: 1.5 }} data-testid="live-neb-receive-note">
          NEB address. One address per account.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
          <div className="qr-card" data-testid="live-neb-receive-qr">
            <QRCodeView value={address} size={180} />
          </div>

          <div className="addr-box" style={{ width: '100%' }} data-testid="live-neb-receive-address">
            <span className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{address}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CopyButton value={address} label="Copy address" size={14} testId="live-neb-receive-copy" />
            <span className="text-dim" style={{ fontSize: 12 }}>Copy address</span>
          </div>
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
