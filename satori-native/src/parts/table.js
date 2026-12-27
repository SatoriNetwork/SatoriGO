// Rows that stand in for the site's tables, as they lie at phone width.
import { Pressable, View } from 'react-native';
import { Chevron } from './draw.js';
import { T } from './text.js';
import { TAP, useColors } from './style.js';

const cellBox = (col) => (col.width ? { width: col.width } : { flex: col.flex ?? 1 });
const align = (col) => (col.right ? { alignItems: 'flex-end' } : null);
const words = (value, style) => (typeof value === 'string' || typeof value === 'number'
  ? <T small num numberOfLines={1} style={style}>{value}</T> : value);

/**
 * A table, a line a row. `columns` [{ label, flex? | width?, right? }]; `rows` [{ key, cells, open?, onPress?, below?,
 * testID? }], `cells` words or nodes in the columns' order. A row with `onPress` has a chevron; `below` shows under it
 * while `open` is not false. `head={false}` leaves the column names out.
 */
export function Table({ columns, rows, head = true, testID }) {
  const c = useColors();
  const chevrons = rows.some((r) => r.onPress);
  const line = { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7 };
  return (
    <View testID={testID}>
      {head ? (
        <View style={[line, { paddingTop: 0, paddingRight: chevrons ? 22 : 0 }]}>
          {columns.map((col, i) => (
            <View key={i} style={[cellBox(col), align(col)]}><T label numberOfLines={1} style={{ fontSize: 11.5 }}>{col.label}</T></View>
          ))}
        </View>
      ) : null}
      {rows.map((r) => {
        const cells = columns.map((col, i) => <View key={i} style={[cellBox(col), align(col)]}>{words(r.cells[i])}</View>);
        const edge = { borderTopWidth: 1, borderTopColor: c.line };
        return (
          <View key={r.key}>
            {r.onPress ? (
              <Pressable testID={r.testID} accessibilityRole="button" accessibilityState={{ expanded: !!r.open }} onPress={r.onPress} style={[line, edge, { minHeight: TAP }]}>
                {cells}
                <View style={{ width: 14, alignItems: 'center' }}><Chevron open={!!r.open} /></View>
              </Pressable>
            ) : <View testID={r.testID} style={[line, edge, { paddingRight: chevrons ? 22 : 0 }]}>{cells}</View>}
            {r.open === false ? null : r.below}
          </View>
        );
      })}
    </View>
  );
}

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

/** A list's row: a name, `sub` under it in grey (words or a node), `right` (a button) across; `below` under them. */
export function ListRow({ title, sub, right, below, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {typeof title === 'string' ? <T numberOfLines={2} style={{ fontWeight: '500' }}>{title}</T> : title}
          {typeof sub === 'string' ? <T muted small numberOfLines={1}>{sub}</T> : sub}
        </View>
        {right}
      </View>
      {below}
    </View>
  );
}
