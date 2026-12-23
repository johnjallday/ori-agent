// Three avenues. The middle two lots in front of the tower are the HQ and
// its lead. Coordinates in storage remain fractions of the *whole* field.
const LOTS = [
  'memory',
  'watchtower',
  'second-brain',
  'daily-brief',
  null,
  null, // Vacant lot; keep the other stations in their saved positions.
  'email',
  null,
  'calendar-ops'
];
const RESERVED = new Set([4, 7]);
const avenues = [0.17, 0.5, 0.83];

// Contacts is newer than every HQ, and an older HQ shows it without anyone
// adding it. So the buildings that were there first are laid out as if it were
// not, and it takes a lot that is nobody's. In a built HQ the stations built
// after it go around it.
const LATE = 'contacts';

const clamp = n => Math.min(1, Math.max(0, n));

function savedSpot(saved, key) {
  const point = saved?.[key];
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: clamp(point.x), y: clamp(point.y) }
    : null;
}

function freeLots(rows, occupied) {
  return Array.from({ length: rows * 3 }, (_, i) => ({
    x: avenues[i % 3],
    y: (Math.floor(i / 3) + 0.5) / rows,
    i
  })).filter(
    lot =>
      !RESERVED.has(lot.i) &&
      !occupied.some(
        point => Math.abs(point.x - lot.x) < 0.33 && Math.abs(point.y - lot.y) < 0.78 / rows
      )
  );
}

/**
 * Where each building stands, as fractions of a field `rows` tall.
 *
 * `below` is true when Contacts found no lot on the field and stands in a row
 * of its own under it (its y is then past 1). One more row inside the field
 * would shift every saved spot instead.
 *
 * @param {{key:string}[]} stations
 * @param {Record<string, {x:number,y:number}>} [saved] spots the person chose
 * @param {string[]|null} [buildOrder] the HQ's built list, oldest first
 * @returns {{rows:number, below:boolean, positions:Map<string,{x:number,y:number}>}}
 */
export function groundsLayout(stations, saved = {}, buildOrder = null) {
  const others = stations.filter(({ key }) => key !== LATE);
  const late = others.length !== stations.length;
  // Only a spot the person chose for Contacts is one the others step aside for.
  const chosen = late ? savedSpot(saved, LATE) : null;
  const order = late && !chosen ? buildOrder : buildOrder?.filter(key => key !== LATE);
  const blocked = chosen ? [chosen] : [];
  const { rows, positions } = placeOthers(others, saved, order, blocked);
  if (!late) return { rows, below: false, positions };
  const spot = blocked[0] || lateLot({ rows, positions });
  positions.set(LATE, spot || { x: avenues[1], y: (rows + 0.5) / rows });
  return { rows, below: !spot, positions };
}

// A named lot is left for the station that is built there later.
function lateLot({ rows, positions }) {
  const lot = freeLots(rows, [...positions.values()]).find(({ i }) => !LOTS[i]);
  return lot ? { x: lot.x, y: lot.y } : null;
}

function placeOthers(stations, saved, buildOrder, blocked) {
  if (buildOrder?.length) {
    // Place each addition against the field as it stood before that build.
    // Otherwise a new station's named lot can evict a displaced older one.
    const base = stations.filter(({ key }) => !buildOrder.includes(key) || savedSpot(saved, key));
    let field = placeOthers(base, saved, null, blocked);
    for (const key of new Set(buildOrder)) {
      if (key === LATE) {
        const spot = lateLot(field);
        if (spot) blocked.push(spot);
        continue;
      }
      const station = stations.find(s => s.key === key);
      if (!station || field.positions.has(key)) continue;
      base.push(station);
      field = placeOthers(
        base,
        { ...Object.fromEntries(field.positions), ...saved },
        null,
        blocked
      );
    }
    return field;
  }
  const keys = [...new Set(stations.map(station => station.key))];
  const arranged = new Map();
  for (const key of keys) {
    const spot = savedSpot(saved, key);
    if (spot) arranged.set(key, spot);
  }
  const occupied = [...arranged.values(), ...blocked];
  // Lay out untouched stations without measuring the DOM or consulting their
  // state. Pin known landmarks first; a displaced or new station takes a free
  // lot, growing the grounds by a row if saved positions crowd the field.
  for (let rows = Math.max(3, Math.ceil((keys.length + 2) / 3)); ; rows++) {
    const positions = new Map(arranged);
    const lots = freeLots(rows, occupied);
    const occupy = (key, index) => {
      const [{ x, y }] = lots.splice(index, 1);
      positions.set(key, { x, y });
    };
    for (const key of keys) {
      const index = lots.findIndex(lot => LOTS[lot.i] === key);
      if (!positions.has(key) && index >= 0) occupy(key, index);
    }
    for (const key of keys) if (!positions.has(key) && lots.length) occupy(key, 0);
    if (positions.size === keys.length) return { rows, positions };
  }
}
