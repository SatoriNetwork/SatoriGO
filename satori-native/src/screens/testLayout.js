// For jest only: where things stand on a screen. Host nodes as the testing library finds them.
import { StyleSheet } from 'react-native';

export const look = (node) => StyleSheet.flatten(node.props.style) ?? {};

const chain = (node) => (node ? [node, ...chain(node.parent)] : []);

/** True when the nearest box that holds both lays them side by side, in this order or the other. */
export function sideBySide(a, b) {
  const above = chain(a);
  const both = chain(b).find((n) => above.includes(n));
  return look(both).flexDirection === 'row';
}
