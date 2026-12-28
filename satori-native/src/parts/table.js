// The row that stands in for the site's tables, as they lie at phone width.
import { View } from 'react-native';
import { T } from './text.js';
import { useColors } from './style.js';

const words = (value, style) => (typeof value === 'string' || typeof value === 'number'
  ? <T small num numberOfLines={1} style={style}>{value}</T> : value);

/**
 * A row too wide for one line: `title` with `corner` across from it, then `cells` [{ label, value }] three to a line,
 * each under its column's name; `below` last.
 */
export function StackRow({ title, corner, cells = [], below, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 7, gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        {typeof title === 'string' ? <T numberOfLines={1} style={{ flexShrink: 1, fontWeight: '500' }}>{title}</T> : title}
        {corner}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 }}>
        {cells.map((cell) => (
          <View key={cell.label} style={{ width: '33.33%', paddingRight: 10 }}>
            <T muted style={{ fontSize: 12, lineHeight: 18 }}>{cell.label}</T>
            {words(cell.value)}
          </View>
        ))}
      </View>
      {below}
    </View>
  );
}
