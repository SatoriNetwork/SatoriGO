// The row that stands in for the site's tables, as they lie at phone width.
import { View } from 'react-native';
import { T } from './text.js';
import { useColors } from './style.js';

/**
 * A row too wide for one line: `title` with `corner` across from it, then `cells` [{ label, value }] three to a line,
 * each under its column's name.
 */
export function StackRow({ title, corner, cells, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 7, gap: 2 }}>
      {/* The name stands level with the first of the corner's buttons, also when they wrap under each other. */}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <T numberOfLines={1} style={{ flexShrink: 1, fontWeight: '500', paddingTop: 11 }}>{title}</T>
        {corner}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 }}>
        {cells.map((cell) => (
          <View key={cell.label} style={{ width: '33.33%', paddingRight: 10 }}>
            <T muted style={{ fontSize: 12, lineHeight: 18 }}>{cell.label}</T>
            {typeof cell.value === 'string' ? <T small num numberOfLines={1}>{cell.value}</T> : cell.value}
          </View>
        ))}
      </View>
    </View>
  );
}
