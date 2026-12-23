// Making a shared wallet on Evrmore: your key to give to the others, their keys, how many must sign, a name.
// Nothing is paid and nothing is sent to the network: the keys and the number are the shared wallet, and
// store/groupList.ts keeps it and tells the Satori server. Its rules for the keys are in groups.ts.

import { useState } from 'react';
import { CheckCircle, Plus, X } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { TextField } from '../../../components/TextField';
import { MAX_GROUP_KEYS } from '../../../services/chain/multisig';
import { useGroupList } from '../../../store/groupList';
import { Banner, Frame } from '../safe/parts';
import { groupProblem, keyProblem, keysIn, mustSignWords, NOT_TOLD } from './groups';

interface Props {
  /** Back to the list, which shows the new one once it is made. */
  onBack(): void;
}

const MONO = { fontSize: 11, overflowWrap: 'anywhere' } as const;

export function LiveNewGroup({ onBack }: Props) {
  const myKey = useGroupList((s) => s.myKey);
  const make = useGroupList((s) => s.make);
  const [name, setName] = useState('');
  const [keys, setKeys] = useState<string[]>(myKey ? [myKey] : []);
  const [mustSign, setMustSign] = useState(2);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState('');
  const [error, setError] = useState('');
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<{ address: string; published: boolean } | null>(null);
  // The only address shown is the one the list gives to receive at.
  const receiveAt = useGroupList((s) => (made ? (s.rows.find((r) => r.address === made.address)?.receiveAt ?? null) : null));
  if (!myKey) return null;

  const full = keys.length >= MAX_GROUP_KEYS;
  const problem = groupProblem(mustSign, keys, myKey);
  const advice = [
    !problem && mustSign === 1 && 'With one signature, any one of them can take it all, alone.',
    !problem && mustSign === keys.length && 'When all of them must sign, one lost key and the money is stuck for good.',
  ].filter((a): a is string => !!a);

  const add = (text: string) => {
    setError('');
    const found = keysIn(text);
    if (!found.length) return setTypedError('Paste or type a key first.');
    // All of them or none: one wrong key among several is said, and nothing is added.
    let next = keys;
    for (const [i, key] of found.entries()) {
      const wrong = keyProblem(key, next);
      if (wrong) return setTypedError(found.length > 1 ? `Key ${i + 1} of ${found.length}: ${wrong}` : wrong);
      next = [...next, key];
    }
    setKeys(next);
    setTyped('');
    setTypedError('');
  };

  const handleMake = async () => {
    if (problem || making) return;
    setError('');
    setMaking(true);
    const done = await make(mustSign, keys, name);
    setMaking(false);
    if (done.ok) setMade({ address: done.address, published: done.published });
    else setError(done.message);
  };

  if (made) {
    return (
      <Frame title="New shared wallet" onBack={onBack}>
        <div className="result-screen" data-testid="live-newgroup-made">
          <div className="result-icon success"><CheckCircle size={32} /></div>
          <h3>{name.trim() || 'Your shared wallet'} is made</h3>
          <p>{mustSignWords(mustSign, keys.length)} every payment.</p>
          {made.published ? (
            <p data-testid="live-newgroup-told">
              The other members find it in their own app the next time they open their shared wallets.
            </p>
          ) : (
            <div style={{ width: '100%', textAlign: 'left', marginTop: 10 }}>
              <Banner tone="warning" testId="live-newgroup-not-told">{NOT_TOLD}</Banner>
            </div>
          )}
          {receiveAt && (
            <div className="card" style={{ marginTop: 12, width: '100%', textAlign: 'left' }}>
              <div className="section-label" style={{ marginTop: 0 }}>Receive at</div>
              <div className="mono" style={{ ...MONO, fontSize: 12, marginBottom: 10 }} data-testid="live-newgroup-address">{receiveAt}</div>
              <CopyButton value={receiveAt} label="Copy the shared wallet's address" text="Copy address" testId="live-newgroup-copy-address" />
            </div>
          )}
          <Button block onClick={onBack} style={{ marginTop: 20 }} data-testid="live-newgroup-done">
            Done
          </Button>
        </div>
      </Frame>
    );
  }

  return (
    <Frame title="New shared wallet" onBack={onBack}>
      <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0 }}>
        Every member gives one key. Give yours to the others, and put theirs in here. Making it costs nothing, and anyone
        who makes it from the same keys and the same number gets the same shared wallet.
      </p>

      <div className="section-label">Your key</div>
      <div className="card solid" style={{ marginBottom: 12 }}>
        <div className="mono" style={{ ...MONO, marginBottom: 8 }} data-testid="live-newgroup-my-key">{myKey}</div>
        <CopyButton value={myKey} label="Copy your key" text="Copy your key" testId="live-newgroup-copy-key" />
        <div className="text-faint" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
          Give it to the others. It is not a secret: it lets them add you, and cannot spend anything.
        </div>
      </div>

      <TextField
        label="Name (kept on this phone only)"
        placeholder="e.g. Family"
        value={name}
        onChange={(e) => setName(e.target.value)}
        testId="live-newgroup-name"
        autoComplete="off"
        maxLength={40}
      />

      <div className="section-label">Members ({keys.length})</div>
      <div className="card solid" style={{ marginBottom: 12 }}>
        {!keys.length && <div className="text-dim" style={{ fontSize: 12.5 }}>No key yet.</div>}
        {keys.map((key) => (
          <div key={key} data-testid="live-newgroup-member" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{key === myKey ? 'You' : 'Another member'}</div>
              <div className="mono text-dim" style={MONO}>{key}</div>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setError('');
                setKeys(keys.filter((k) => k !== key));
              }}
              aria-label={key === myKey ? 'Take your key off' : `Take the key ${key.slice(0, 8)} off`}
              data-testid="live-newgroup-member-remove"
              style={{ width: 26, height: 26, flexShrink: 0 }}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>

      {!keys.includes(myKey) && !full && (
        <Button block variant="secondary" onClick={() => setKeys([myKey, ...keys])} data-testid="live-newgroup-add-mine" style={{ marginBottom: 12 }}>
          Put my key back
        </Button>
      )}

      {full ? (
        <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 2px 12px' }} data-testid="live-newgroup-full">
          {MAX_GROUP_KEYS} members is the most a shared wallet can have.
        </p>
      ) : (
        <>
          <TextField
            label="Another member's key"
            placeholder="02... or 03..."
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setTypedError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add(typed);
            }}
            testId="live-newgroup-key"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            error={typedError || undefined}
            hint="Their key, not their address: they copy it from this same screen in their app. Several can be pasted at once."
          />
          <Button block variant="secondary" icon={<Plus size={14} />} onClick={() => add(typed)} data-testid="live-newgroup-key-add" style={{ margin: '4px 0 6px' }}>
            Add key
          </Button>
        </>
      )}

      <div className="section-label">How many must sign</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {keys.map((_, i) => (
          <button
            key={i}
            type="button"
            className={mustSign === i + 1 ? 'chip' : 'chip neutral'}
            aria-pressed={mustSign === i + 1}
            data-testid={`live-newgroup-sign-${i + 1}`}
            onClick={() => {
              setError('');
              setMustSign(i + 1);
            }}
            style={{ cursor: 'pointer', minWidth: 34, justifyContent: 'center' }}
          >
            {i + 1}
          </button>
        ))}
      </div>
      {problem ? (
        <Banner tone={keys.length < 2 && keys.includes(myKey) ? 'info' : 'danger'} testId="live-newgroup-problem">{problem}</Banner>
      ) : (
        <div style={{ fontSize: 13, marginBottom: 12 }} data-testid="live-newgroup-must-sign">
          {mustSignWords(mustSign, keys.length)} every payment.
        </div>
      )}

      {advice.length > 0 && (
        <div data-testid="live-newgroup-advice">
          {advice.map((a) => (
            <Banner key={a} tone="warning">{a}</Banner>
          ))}
        </div>
      )}

      <p className="text-faint" style={{ fontSize: 11.5, lineHeight: 1.5, margin: '0 2px 8px' }}>
        Check each key with its owner before anyone pays in. A key copied wrong can still look right, and a shared
        wallet made with it may never pay out.
      </p>
      {error && <Banner tone="danger" testId="live-newgroup-error">{error}</Banner>}
      <Button block onClick={() => void handleMake()} loading={making} disabled={!!problem} data-testid="live-newgroup-make">
        Make shared wallet
      </Button>
    </Frame>
  );
}
