// A transaction's hash (the site's ui/wallet.js txLink): a link to the explorer, or plain when there is none (a local fork).
import { Linking } from 'react-native';
import { Button } from '../parts/kit.js';
import { useAppState } from '../parts/state.js';
import { T } from '../parts/text.js';
import { shortHash } from '../util.js';

export function TxLink({ hash, label = '' }) {
  const { base } = useAppState();
  const text = `${label ? `${label} ` : ''}${shortHash(hash)}`;
  if (!base.explorer) return <T mono small>{text}</T>;
  return <Button small kind="link" role="link" label={text} onPress={() => Linking.openURL(`${base.explorer}/tx/${hash}`)} />;
}
