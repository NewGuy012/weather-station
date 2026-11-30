/** Insert or replace a key in an insertion-ordered Map while evicting the oldest entries past `maxEntries`. */
export function setBoundedLru<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
  onEvict?: (value: V, key: K) => void,
): void {
  if (map.has(key)) {
    const prev = map.get(key) as V;
    map.delete(key);
    if (prev !== value) onEvict?.(prev, key);
  }
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.entries().next().value;
    if (!oldest) break;
    map.delete(oldest[0]);
    onEvict?.(oldest[1], oldest[0]);
  }
}

/** Promote an existing Map entry to most-recently-used. */
export function touchLru<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
}
