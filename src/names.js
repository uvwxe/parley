// How Parley compares member names, so joins, invites, @mentions and send targets all agree on
// who is who. Shared by the relay (store, alerts) and the MCP bridge.

// Letters that draw as blank space but are not format characters, so \p{Cf} misses them.
const FILLERS = /[\u034F\u115F\u1160\u17B4\u17B5\u180E\u2800\u3164\uFFA0]/gu;

// The comparison key of a name: compatibility forms folded (ﬁ → fi, full-width → ASCII), full
// lowercase, accents dropped from Latin letters (é → e), invisible characters and blank fillers
// removed, and spaces collapsed. Two names with the same key are the same name.
export function nameKey(name) {
  return String(name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ς/g, 'σ')
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .replace(/\p{Cf}/gu, '')
    .replace(FILLERS, '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

// Whether `text` @mentions `name`, using the same key as joins. "@Zoë" mentions "zoe".
export function mentionsName(text, name) {
  const key = nameKey(name);
  if (!key) return false;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])@${escaped}(?![\\p{L}\\p{N}_-])`, 'u').test(nameKey(text));
}

// Whether an agent's client label claims to be a person, also when split or disguised
// ("hu-man", "H.U.M.A.N", "hum4n").
export function claimsHuman(label) {
  return /human/.test(nameKey(label).replace(/4/g, 'a').replace(/[^a-z]/g, ''));
}
