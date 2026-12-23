// One shared wallet on Evrmore: its name, where to receive, what it holds, who must sign, its members' keys, and
// hiding it. Its payments are not built here: they hang in the one place marked below.

import { useState, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { TextField } from '../../../components/TextField';
import type { Group } from '../../../services/chain/multisig';
import { useGroupList, type GroupRow } from '../../../store/groupList';
import { Banner, Frame, Row } from '../safe/parts';
import { leftOutWords } from '../leftOut';
import { holdsWords, nameOf, NEVER_PAY, NOT_KEPT, NOT_TOLD } from './groups';

/** What a shared wallet's payments are opened with (store/groupPayments.ts, open()). */
export interface PaymentsOf {
  group: Group;
  /** The addresses of this person's shared wallets that can never pay out. */
  neverPayInto: string[];
}

interface Props {
  row: GroupRow;
  onBack(): void;
  /** Draws the shared wallet's payments. Called only for one that is the person's own and can pay out. */
  payments?: (of: PaymentsOf) => ReactNode;
}

const MONO = { fontSize: 11, overflowWrap: 'anywhere' } as const;

export function LiveGroup({ row, onBack, payments }: Props) {
  const keep = useGroupList((s) => s.keep);
  const rename = useGroupList((s) => s.rename);
  const hide = useGroupList((s) => s.hide);
  const loading = useGroupList((s) => s.loading);
  const neverPayInto = useGroupList((s) => [...s.rows, ...s.added, ...s.hidden].filter((r) => r.unpayable).map((r) => r.address).join(' '));
  const [mode, setMode] = useState<'shown' | 'naming' | 'hiding'>('shown');
  const [name, setName] = useState('');
  const title = row.mine ? nameOf(row) : 'Not on your list';
  const leftOut = leftOutWords(row.balance?.leftOut.length ?? 0);

  const save = () => {
    setMode('shown');
    void rename(row.address, name);
  };

  return (
    <Frame
      title={title}
      onBack={onBack}
      right={
        row.mine ? (
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setName(row.name ?? '');
              setMode('naming');
            }}
            aria-label="Change the name"
            data-testid="live-group-rename"
          >
            <Pencil size={16} />
          </button>
        ) : undefined
      }
    >
      <div data-testid="live-group">
        {!row.mine && (
          <Banner tone="warning" testId="live-group-not-kept">
            {NOT_KEPT}
            <span style={{ display: 'block', marginTop: 8 }}>
              <Button size="sm" onClick={() => void keep(row.address)} data-testid="live-group-keep">Keep on my list</Button>
            </span>
          </Banner>
        )}
        {row.unpayable && <Banner tone="danger" testId="live-group-never-pay">{NEVER_PAY}</Banner>}
        {row.mine && row.unpublished && <Banner tone="info" testId="live-group-not-told">{NOT_TOLD}</Banner>}

        {mode === 'naming' && (
          <div className="card" style={{ marginBottom: 12 }}>
            <TextField
              label="Name (kept on this phone only)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Family"
              testId="live-group-name-input"
              autoComplete="off"
              autoFocus
              maxLength={40}
              onKeyDown={(e) => {
                if (e.key === 'Enter') save();
                if (e.key === 'Escape') setMode('shown');
              }}
            />
            <div style={{ display: 'flex', gap: 9 }}>
              <Button size="sm" variant="secondary" onClick={() => setMode('shown')} data-testid="live-group-name-cancel">Cancel</Button>
              <Button size="sm" onClick={save} data-testid="live-group-name-save">Save name</Button>
            </div>
          </div>
        )}

        {row.receiveAt && (
          <>
            <div className="section-label">Receive at</div>
            <div className="card solid" style={{ marginBottom: 12 }}>
              <div className="mono" style={{ ...MONO, fontSize: 12, marginBottom: 10 }} data-testid="live-group-address">{row.receiveAt}</div>
              <CopyButton value={row.receiveAt} label="Copy the shared wallet's address" text="Copy address" testId="live-group-copy-address" />
              <div className="text-faint" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
                EVR and Evrmore assets only. What is sent here can be spent only when enough members sign.
              </div>
            </div>
          </>
        )}

        <div className="card solid" style={{ marginBottom: 12 }}>
          <div className="summary-table">
            <Row label="Must sign">
              {row.threshold} of {row.pubkeys.length} members, for every payment
            </Row>
            {row.mine && (
              <Row label="Holds">
                <span data-testid="live-group-holds">{row.unpayable ? 'Not read: nothing in it can be spent.' : holdsWords(row.balance, loading)}</span>
              </Row>
            )}
          </div>
          {leftOut && (
            <div style={{ fontSize: 12, lineHeight: 1.5, marginTop: 8, color: 'var(--warning)' }} data-testid="live-group-left-out">
              {leftOut}
            </div>
          )}
        </div>

        {/* The one place its payments hang: those that wait, a new one, what was sent (store/groupPayments.ts). */}
        {row.mine && row.group && (
          <div data-testid="live-group-payments">
            {payments?.({ group: row.group, neverPayInto: neverPayInto ? neverPayInto.split(' ') : [] })}
          </div>
        )}

        <div className="section-label">Members' keys ({row.pubkeys.length})</div>
        <div className="card solid" style={{ marginBottom: 12 }}>
          {row.pubkeys.map((key) => (
            <div key={key} data-testid="live-group-member" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{row.myKeys.includes(key) ? 'You' : 'Another member'}</div>
                <div className="mono text-dim" style={MONO}>{key}</div>
              </div>
              <CopyButton value={key} label={`Copy the key ${key.slice(0, 8)}`} />
            </div>
          ))}
        </div>

        {mode === 'hiding' ? (
          <div className="card" data-testid="live-group-hide-ask" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
            Hide {row.mine ? (row.name ?? 'this shared wallet') : 'this one'}? It only stops being shown in your list: the shared wallet and what it
            holds are untouched, and the other members still see it. You find it again under Hidden, at the end of the list.
            <div style={{ display: 'flex', gap: 9, marginTop: 10 }}>
              <Button size="sm" variant="secondary" onClick={() => setMode('shown')} data-testid="live-group-hide-no">Go on showing it</Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  void hide(row.address);
                  onBack();
                }}
                data-testid="live-group-hide-yes"
              >
                Hide
              </Button>
            </div>
          </div>
        ) : (
          <Button block variant="secondary" onClick={() => setMode('hiding')} data-testid="live-group-hide">
            Hide
          </Button>
        )}
      </div>
    </Frame>
  );
}
