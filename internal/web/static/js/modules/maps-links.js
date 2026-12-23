// What a Google Maps address says by itself. This is the one rule for the place
// name an address carries, whether the person pasted it or a short link led to
// it. Nothing here makes a request.

import { tooLong } from './saved-links-parts.js';

// maps.go in internal/savedlinks has this rule too. Its testdata/maps-links.json
// holds both to the same answers.
const MAPS_HOST = /^(?:www\.|maps\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/;
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:\s|,|$)/i;
const DEGREES = /\p{Nd}\s*°.*\p{Nd}/u;
const NUMBER_PAIR =
  /^[^\p{L}\p{Nd}]*\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?[^\p{L}\p{Nd}]+\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?$/iu;
const FEATURE = /^0x[0-9a-f]+:0x[0-9a-f]+$/i;

// The address as this browser reads it, or null when there is any doubt.
function webAddress(text) {
  const address = text.trim();
  if (/[\s\\\p{Cc}\p{Cf}]/u.test(address)) return null;
  try {
    const url = new URL(address);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && !url.port && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Whether a link leads to Google Maps, judged by its host. */
export function isMapsLink(text) {
  const url = webAddress(text);
  if (!url) return false;
  const host = url.hostname;
  const google = MAPS_HOST.test(host);
  if (host === 'maps.app.goo.gl' || (google && host.startsWith('maps.'))) return true;
  return (google || host === 'goo.gl') && /^\/maps(?:\/|$)/.test(url.pathname);
}

// The part of the address that names a place, still encoded, or undefined.
//
// A link shared from the phone app ends on /maps?q=…&ftid=…. The ftid is the id
// of one place, so this is not a search. Its q holds the name and the address
// together, in an order that changes with the country, so it is never cut: the
// first part of “Shop 2B, G/F, Sip the moment” is not the name.
function namedPart(url) {
  const part = /^\/maps\/(?:u\/\d+\/)?place\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
  if (part) return /^(?:@|data=)/.test(part) ? undefined : part;
  if (!/^\/maps\/?$/.test(url.pathname)) return undefined;
  if (!FEATURE.test(url.searchParams.get('ftid') || '')) return undefined;
  const names = url.search
    .slice(1)
    .split('&')
    .filter(pair => pair.startsWith('q='));
  return names.length === 1 ? names[0].slice(2) : undefined;
}

/**
 * The place name a long Google Maps link carries in its own address, or ''.
 * Nothing is requested, and anything doubtful gives no name: a short link, a
 * search, directions, a dropped pin, a broken escape or a name over the limit.
 */
export function mapsPlaceName(text) {
  const url = webAddress(text);
  if (!url || !MAPS_HOST.test(url.hostname)) return '';
  const part = namedPart(url);
  if (!part) return '';
  let name;
  try {
    name = decodeURIComponent(part.replaceAll('+', ' ')).trim();
  } catch {
    return '';
  }
  if (!name || tooLong({ title: name }) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) {
    return '';
  }
  const pin =
    PLUS_CODE.test(name) || DEGREES.test(name) || (/[.,٫]/.test(name) && NUMBER_PAIR.test(name));
  return pin || name.startsWith('@') ? '' : name;
}
