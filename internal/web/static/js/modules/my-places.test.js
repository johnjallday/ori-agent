import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMapsLink, mapsPlaceName } from './maps-links.js';
import { joinedPlace, matchesPlace, offersFor, holdsDraft } from './my-places.js';
import { findings, nameSuggestion } from './saved-links-details.js';

const long = (name, host = 'www.google.com') =>
  `https://${host}/maps/place/${name}/@35.6654861,139.7123228,17z/data=!3m1!4b1!4m6!3m5!1s0x60188b5e:0x4c1!8m2!3d35.6!4d139.7?entry=ttu`;

test('a long Maps link gives the name it carries, decoded', () => {
  for (const [address, name] of [
    [long('Caf%C3%A9+Kitsun%C3%A9+Aoyama'), 'Café Kitsuné Aoyama'],
    [long('%E5%96%AB%E8%8C%B6%E5%BA%97'), '喫茶店'],
    [long('喫茶店'), '喫茶店'],
    [
      long('%D9%85%D9%82%D9%87%D9%89+%D8%A7%D9%84%D9%81%D9%8A%D8%B4%D8%A7%D9%88%D9%8A'),
      'مقهى الفيشاوي'
    ],
    [long('A%2BB+Coffee'), 'A+B Coffee'],
    [long('A%2FB+%26+Sons%3F'), 'A/B & Sons?'],
    [long('%3Cimg+src%3Dx%3E'), '<img src=x>'],
    [long('7-Eleven'), '7-Eleven'],
    [long('7-11'), '7-11'],
    [long('109'), '109'],
    [long('100%25+Arabica'), '100% Arabica'],
    ['https://www.google.com/maps/place/Blue+Bottle', 'Blue Bottle'],
    ['  https://maps.google.com/maps/place/Blue+Bottle/  ', 'Blue Bottle'],
    ['https://www.google.com/maps/u/1/place/Blue+Bottle/@1,2,3z', 'Blue Bottle'],
    ['HTTPS://WWW.GOOGLE.COM/maps/place/Blue+Bottle', 'Blue Bottle'],
    ...[
      'www.google.de',
      'www.google.co.jp',
      'google.com.au',
      'www.google.co.kr',
      'maps.google.fr'
    ].map(host => [long('Blue+Bottle', host), 'Blue Bottle'])
  ]) {
    assert.equal(mapsPlaceName(address), name, address);
  }
});

test('anything doubtful gives no name', () => {
  for (const address of [
    '',
    'Blue Bottle',
    'https://maps.app.goo.gl/AbCdEf123',
    'https://goo.gl/maps/AbCdEf123',
    'https://www.google.com/maps?cid=1234567890',
    'https://www.google.com/maps/search/Blue+Bottle/@35.6,139.7,17z',
    'https://www.google.com/maps/search/?api=1&query=Blue+Bottle',
    'https://www.google.com/maps/dir/Tokyo/Blue+Bottle/@35.6,139.7,17z',
    'https://www.google.com/maps/dir//Blue+Bottle/maps/place/Blue+Bottle/',
    'https://www.google.com/maps/@35.6,139.7,17z',
    'https://www.google.com/maps/place//@35.6,139.7,17z',
    'https://www.google.com/maps/place/@35.6,139.7,17z',
    'https://www.google.com/maps/place/?q=place_id:ChIJ',
    'https://www.google.com/maps/place/data=!4m2!3m1!1s0x0:0x1',
    // Dropped pins: coordinates in several forms, and plus codes.
    long(`35%C2%B039'55.8%22N+139%C2%B042'44.4%22E`),
    long(`48%C2%B008'14.3%22N+11%C2%B034'31.0%22O`),
    long('35.6654861,139.7123228'),
    long('-33.8688,+151.2093'),
    long('35.6654861%C2%B0+N,+139.7123228%C2%B0+E'),
    long('MP86%2B5W+Minato+City,+Tokyo'),
    long('8Q7XMP86%2B5W'),
    // Broken or unsafe text.
    long('Caf%E9'),
    long('Caf%C3'),
    long('100%+Arabica'),
    long('%20'),
    long('A%0AB'),
    long('A%00B'),
    long('abc%E2%80%AEfed'),
    long('a'.repeat(201)),
    // Another host, however it is dressed.
    'https://example.com/maps/place/Blue+Bottle',
    'https://www.google.com.evil.example/maps/place/Blue+Bottle',
    'https://evil.example/https://www.google.com/maps/place/Blue+Bottle/',
    'https://evil.example/?q=https://www.google.com/maps/place/Blue+Bottle/',
    'https://evil.example\\.www.google.com/maps/place/Blue+Bottle',
    'https://www.google.com@evil.example/maps/place/Blue+Bottle',
    'https://user:pw@www.google.com/maps/place/Blue+Bottle',
    'https://www.google.com:8443/maps/place/Blue+Bottle',
    'https://notgoogle.com/maps/place/Blue+Bottle',
    'https://www.g\u043e\u043egle.com/maps/place/Blue+Bottle',
    'https://sites.google.com/maps/place/Blue+Bottle',
    'ftp://www.google.com/maps/place/Blue+Bottle',
    `Look: ${long('Blue+Bottle')}`,
    `${long('Blue+Bottle')} ${long('Other')}`
  ]) {
    assert.equal(mapsPlaceName(address), '', address);
  }
  assert.equal(mapsPlaceName(long('%E5%BA%97'.repeat(200))), '店'.repeat(200));
});

// The forms that real links shared from the phone app end on.
const app = (q, more = '&ftid=0x54867a52f03be541:0x18dc599cdbf52a07') =>
  `https://www.google.com/maps?q=${q}${more}&entry=gps&lucs=,94224825&g_ep=CAIS%3D&g_st=ic`;

test('a link from the phone app gives its name and address, never cut', () => {
  for (const [address, name] of [
    [app('Corner+Beach,+Panorama+Dr,+BC'), 'Corner Beach, Panorama Dr, BC'],
    // The name is not always first, so no part of this is taken for it.
    [app('Shop+2B,+G/F,+Sip+the+moment'), 'Shop 2B, G/F, Sip the moment'],
    [app('952%E5%8F%B0%E6%9D%B1Bais%E5%92%96%E5%95%A1%E9%A4%A8'), '952台東Bais咖啡館'],
    [app('37+Beach+Rd,+%2301-01'), '37 Beach Rd, #01-01'],
    ['https://maps.google.com/maps/?ftid=0x1:0x2&q=A%26B', 'A&B'],
    // Without the id of one place it is a search, or a dropped pin.
    [app('Corner+Beach', ''), ''],
    [app('3.0943406,106.1475836', ''), ''],
    [app('3.0943406,106.1475836'), ''],
    [app('Corner+Beach', '&ftid=nonsense'), ''],
    [app('One&q=Two'), ''],
    [app(''), ''],
    [app('Caf%E9'), ''],
    [app('abc%E2%80%AEfed'), ''],
    [app('a'.repeat(201)), ''],
    ['https://www.google.com/search?q=A&ftid=0x1:0x2', ''],
    ['https://evil.example/maps?q=A&ftid=0x1:0x2', '']
  ]) {
    assert.equal(mapsPlaceName(address), name, address);
  }
});

test('what a read found is a place only from a Maps address', () => {
  const short = 'https://maps.app.goo.gl/AbC';
  const reel = 'https://www.instagram.com/reel/C8/';
  const of = (reply, url) => {
    const { place, name, why } = findings({ ok: true, host: 'h.example', ...reply }, url);
    return [place, name, why !== ''];
  };
  assert.deepEqual(of({ address: long('One'), problem: 'no_title' }, short), ['One', 'One', false]);
  assert.deepEqual(of({ address: long('One'), problem: 'refused' }, short), ['One', 'One', false]);
  assert.deepEqual(of({ title: 'A reel' }, reel), ['', 'A reel', false]);
  // The address the person has names the place too, once the site has answered.
  assert.deepEqual(of({ problem: 'no_title' }, long('One')), ['One', 'One', false]);
  assert.deepEqual(of({ problem: 'timeout' }, long('One')), ['', '', true]);
  assert.deepEqual(of({ address: long('35.6,139.7'), problem: 'no_title' }, short), ['', '', true]);
  for (const problem of [
    'sign_in',
    'refused',
    'timeout',
    'unreachable',
    'blocked',
    'too_far',
    'no_title'
  ]) {
    const { why } = findings({ ok: true, host: 'h.example', problem }, reel);
    assert.match(why, /h\.example.*Nothing was changed\.$/, problem);
  }
  for (const code of ['unsafe_address', 'unreadable_address', 'not_found', 'unconfirmed']) {
    const { why, name } = findings({ ok: false, code }, long('One'));
    assert.match(why, /Nothing was changed\.$/, code);
    assert.equal(name, '');
  }
});

test('a found name fills an untouched field, and a page title never names a place', () => {
  const name = nameField();
  const hint = { hidden: true };
  const suggestion = nameSuggestion(name, hint);
  suggestion.give('A page', 'From h.example.', true);
  assert.deepEqual(
    [name.value, hint.hidden, hint.textContent],
    ['A page', false, 'From h.example.']
  );
  assert.equal(suggestion.typed(), false);
  suggestion.dropTitle();
  assert.deepEqual([name.value, hint.hidden], ['', true]);
  suggestion.give('A place', 'From h.example.');
  suggestion.dropTitle();
  assert.equal(name.value, 'A place');
  suggestion.follow('https://example.com/other'); // it belonged to the other link
  assert.equal(name.value, '');
  suggestion.give('A page', 'From h.example.', true);
  name.type('Mine');
  suggestion.dropTitle();
  suggestion.follow('');
  assert.equal(name.value, 'Mine');
  assert.equal(suggestion.typed(), true);
});

test('a Maps link is told by its host', () => {
  for (const address of [
    long('X'),
    'https://maps.app.goo.gl/AbC',
    'https://goo.gl/maps/AbC',
    'https://maps.google.co.uk/?q=x',
    'https://www.google.com/maps?cid=1'
  ]) {
    assert.equal(isMapsLink(address), true, address);
  }
  for (const address of [
    'https://www.instagram.com/reel/C8abc/?x=https://www.google.com/maps/',
    'https://www.google.com/search?q=maps',
    'https://goo.gl/AbC',
    'https://maps.evil.example/maps/',
    'nonsense'
  ]) {
    assert.equal(isMapsLink(address), false, address);
  }
});

// An input that reports typing, as a browser does, but not a set value.
function nameField() {
  const listeners = [];
  return {
    value: '',
    addEventListener: (_, listener) => listeners.push(listener),
    type(text) {
      this.value = text;
      listeners.forEach(listener => listener());
    }
  };
}

test('a suggestion follows the link until the person types', () => {
  const name = nameField();
  const hint = { hidden: true };
  const suggestion = nameSuggestion(name, hint);
  const state = () => [name.value, hint.hidden];

  suggestion.follow(long('One'));
  assert.deepEqual(state(), ['One', false]);
  suggestion.follow(long('One')); // the same link again
  assert.deepEqual(state(), ['One', false]);
  suggestion.follow(long('Two'));
  assert.deepEqual(state(), ['Two', false]);
  suggestion.follow('https://maps.app.goo.gl/x');
  assert.deepEqual(state(), ['', true]);

  suggestion.follow(long('Two'));
  name.type('Two!');
  suggestion.follow(long('Three'));
  suggestion.follow('');
  assert.deepEqual(state(), ['Two!', true]);
  // Typing the very same words makes them the person's too.
  name.type('');
  suggestion.follow(long('Three'));
  name.type('Three');
  suggestion.follow('');
  assert.deepEqual(state(), ['Three', true]);
  // Cleared by the person, and pasted again.
  name.type('');
  assert.deepEqual(state(), ['', true]);
  suggestion.follow(long('%E5%BA%97'));
  assert.deepEqual(state(), ['店', false]);
});

const link = (id, over = {}) => ({
  id,
  url: `https://example.com/${id}`,
  title: id,
  host: 'example.com',
  ...over
});
const place = (id, over = {}) => ({
  id,
  name: 'Blue Bottle',
  area: '',
  note: '',
  destination: over.destinationLink?.id || '',
  destinationLink: null,
  postLinks: [],
  collections: [],
  ...over
});

test('a place is found by its own words and its links', () => {
  const card = place('p', {
    area: 'Aoyama',
    note: 'anmitsu',
    collections: [{ id: 'c1', name: 'Tokyo' }],
    postLinks: [link('reel')]
  });
  for (const query of ['', 'aoyama BLUE', 'tokyo anmitsu', 'reel']) {
    assert.equal(matchesPlace(card, query), true, query);
  }
  assert.equal(matchesPlace(card, 'kyoto'), false);
  assert.equal(matchesPlace(card, '', 'c1'), true);
  assert.equal(matchesPlace(card, '', 'c2'), false);
});

test('an existing place is offered for the same link first, then for its name', () => {
  const maps = link('maps');
  const reel = link('reel');
  const places = [
    place('part', { name: 'Blue Bottle Kyoto' }),
    place('name'),
    place('dest', { name: 'Else', destinationLink: maps }),
    place('has', { postLinks: [reel] })
  ];
  const ids = query => offersFor(places, query).map(offer => `${offer.place.id}:${offer.why}`);
  assert.deepEqual(ids({ name: ' blue BOTTLE ', url: maps.url, link: reel }), [
    'dest:link',
    'name:name',
    'part:part'
  ]);
  // By hand only the same name or link is pointed out, never part of a name.
  assert.deepEqual(ids({ name: 'Blue Bottle' }), ['name:name', 'has:name']);
  assert.deepEqual(ids({ name: '' }), []);
  // A link that would be the destination is not offered to a place with one.
  assert.deepEqual(ids({ name: 'else', link: reel, own: true }), ['has:link']);
  // A post there can become its destination, but is not added a second time.
  assert.deepEqual(ids({ name: '', link: reel, own: true }), ['has:link']);
  assert.deepEqual(ids({ name: '', link: reel }), []);
  assert.equal(
    offersFor(
      Array.from({ length: 9 }, (_, i) => place(`${i}`)),
      { name: 'blue bottle' }
    ).length,
    5
  );
});

test('a retry is told apart from a draft changed since the first save', () => {
  const reply = {
    place: {
      name: 'Café',
      area: '',
      note: 'why',
      destination: 'm',
      posts: ['reel'],
      collections: [{ id: 'c1', name: 'Tokyo' }]
    },
    links: [link('m'), link('reel')]
  };
  const draft = {
    name: ' Café ',
    area: '',
    note: 'why',
    collection: 'tokyo',
    destination: { url: 'https://example.com/m' },
    post: { link_id: 'reel' }
  };
  assert.equal(holdsDraft(reply, draft), true);
  assert.equal(holdsDraft(reply, { ...draft, destination: { link_id: 'm' } }), true);
  for (const change of [
    { name: 'Café K' },
    { area: 'Aoyama' },
    { note: 'because' },
    { collection: 'Food' },
    { destination: { url: 'https://example.com/other' } },
    { destination: { url: '' } },
    { destination: { link_id: 'reel' } },
    { post: { link_id: 'blog' } }
  ]) {
    assert.equal(holdsDraft(reply, { ...draft, ...change }), false, JSON.stringify(change));
  }
  const bare = { place: { ...reply.place, destination: '' }, links: [] };
  assert.equal(holdsDraft(bare, { ...draft, destination: { url: '' } }), true);
  assert.equal(holdsDraft(bare, draft), false);
});

test('joining keeps everything both held, once', () => {
  const [oldLink, newLink, reel, blog] = ['old', 'new', 'reel', 'blog'].map(id => link(id));
  const keep = place('a', {
    note: 'mine',
    visited: true,
    destinationLink: oldLink,
    postLinks: [reel],
    collections: [{ id: 'c1', name: 'Tokyo' }]
  });
  const other = place('b', {
    name: 'Theirs',
    area: 'Aoyama',
    note: 'theirs',
    favorite: true,
    destinationLink: newLink,
    postLinks: [reel, blog],
    collections: [
      { id: 'c1', name: 'Tokyo' },
      { id: 'c2', name: 'Food' }
    ]
  });
  const kept = joinedPlace(keep, other, 'new');
  assert.deepEqual(
    { ...kept, destination: kept.destination.id, links: kept.links.map(l => l.id) },
    {
      name: 'Blue Bottle',
      area: 'Aoyama',
      note: 'mine\n\ntheirs',
      marks: ['Visited', 'Favorite'],
      collections: ['Tokyo', 'Food'],
      destination: 'new',
      links: ['old', 'reel', 'blog']
    }
  );
  assert.equal(joinedPlace(keep, { ...other, note: 'mine' }, 'new').note, 'mine');
  assert.equal(joinedPlace(place('x'), place('y'), '').destination, null);
});
