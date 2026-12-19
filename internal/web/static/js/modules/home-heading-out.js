import { awayPanel } from './home-away-review.js';

// One user gesture starts each check. Opening Home
// only creates controls; it never looks up a place or refreshes a forecast.
function validPoint(p) {
  return (
    Number.isFinite(p?.latitude) &&
    Math.abs(p.latitude) <= 90 &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.longitude) <= 180
  );
}

function validTown(p) {
  return validPoint(p) && typeof p.label === 'string' && p.label.trim().length > 0;
}

// Keep the precise fix inside the browser callback. Only the grid point sent
// to the weather provider leaves this function (roughly 1 km resolution).
export function deviceForecastPoint(position, now = Date.now()) {
  const c = position?.coords;
  if (
    !validPoint(c) ||
    !Number.isFinite(c.accuracy) ||
    c.accuracy < 0 ||
    c.accuracy > 10000 ||
    !Number.isFinite(position.timestamp) ||
    position.timestamp > now ||
    now - position.timestamp > 120000
  )
    return null;
  return { latitude: Number(c.latitude.toFixed(2)), longitude: Number(c.longitude.toFixed(2)) };
}

function checkedArea({ latitude, longitude }) {
  return `Device area · ${Math.abs(latitude).toFixed(2)}°${latitude < 0 ? 'S' : 'N'}, ${Math.abs(longitude).toFixed(2)}°${longitude < 0 ? 'W' : 'E'}`;
}

async function lookup(body) {
  const res = await fetch('/api/heading-out', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

function bindHeadingOut(root) {
  const key = 'ori.heading-out';
  let preference = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.mode === 'town' && validTown(saved)) preference = saved;
    if (saved?.mode === 'device') preference = { mode: 'device' };
  } catch {
    /* In private browsing the choice still lasts for this visit. */
  }
  function remember(p) {
    preference = p;
    try {
      localStorage.setItem(key, JSON.stringify(p));
    } catch {
      /* session only */
    }
  }

  const el = name => root.querySelector(`[data-${name}]`);
  const input = root.querySelector('input');
  let match;
  let generation = 0;
  function show(status, controls = [], place = '') {
    el('start').setAttribute('aria-expanded', 'true');
    el('panel').hidden = false;
    el('status').textContent = status;
    el('place').textContent = place;
    el('place').hidden = !place;
    for (const name of ['choices', 'town', 'confirm', 'retry', 'change']) {
      el(name).hidden = !controls.includes(name);
    }
  }
  function choose() {
    generation++;
    show('Where are you leaving from?', ['choices']);
    el('device').focus();
  }
  function enterTown() {
    generation++;
    show('Find your town to check the forecast.', ['town']);
    input.focus();
  }
  async function forecast(point, label, run) {
    show('Checking the forecast…', ['change'], label);
    try {
      const result = await lookup({ latitude: point.latitude, longitude: point.longitude });
      if (run !== generation) return;
      if (typeof result?.rain !== 'boolean') throw new Error('Incomplete forecast');
      show(result.rain ? 'Take an umbrella' : 'Rain looks unlikely', ['change'], label);
    } catch {
      if (run === generation) show('Couldn’t check the forecast', ['retry', 'change'], label);
    }
  }
  function checkDevice(run) {
    const fallback = message => {
      if (run !== generation) return;
      show(message, ['town', 'change']);
      input.focus();
    };
    if (!window.isSecureContext || !navigator.geolocation) {
      fallback('Device location isn’t available here. Enter a town instead.');
      return;
    }
    show('Checking this device’s location…', ['change']);
    try {
      navigator.geolocation.getCurrentPosition(
        position => {
          if (run !== generation) return;
          const point = deviceForecastPoint(position);
          if (point) forecast(point, checkedArea(point), run);
          else fallback('Couldn’t get a reliable location. Enter a town instead.');
        },
        error =>
          fallback(
            error.code === 1
              ? 'Location permission wasn’t granted. Enter a town instead.'
              : 'Couldn’t get a location. Enter a town instead.'
          ),
        { maximumAge: 0, timeout: 10000, enableHighAccuracy: false }
      );
    } catch {
      fallback('Device location isn’t available here. Enter a town instead.');
    }
  }
  function check() {
    if (!preference) return choose();
    const run = ++generation;
    if (preference.mode === 'device') return checkDevice(run);
    return forecast(preference, preference.label, run);
  }
  el('device').onclick = () => {
    remember({ mode: 'device' });
    check();
  };
  const away = awayPanel(el('away'), el('switch'));
  function reveal() {
    show('Next hour' + (preference?.label ? ` · ${preference.label}` : ''));
  }
  function open() {
    reveal();
    away.open();
    el('forecast').focus();
  }
  el('switch').onclick = () => {
    if (el('panel').hidden) reveal();
    away.toggle();
  };
  el('start').onclick = () => (el('panel').hidden ? open() : close());
  const today = document.getElementById('todayAwayReview');
  if (today) {
    document.addEventListener('personal-assistant:opened', () => away.summary(today));
    today.onclick = () => {
      window.PersonalAssistantPanel?.close({ restoreFocus: false });
      open();
      el('panel').scrollIntoView({ block: 'center' });
    };
  }
  away.summary(today);
  window.addEventListener('focus', () => away.summary(null, true));
  el('forecast').onclick = check;
  el('retry').onclick = check;
  el('change').onclick = choose;
  el('enter').onclick = enterTown;
  el('town').onsubmit = async event => {
    event.preventDefault();
    const town = input.value.trim();
    if (!town) return enterTown();
    const run = ++generation;
    show('Looking for that town…', ['change']);
    try {
      const p = await lookup({ town });
      if (run !== generation) return;
      if (!validTown(p)) throw new Error('Invalid place');
      match = { mode: 'town', label: p.label, latitude: p.latitude, longitude: p.longitude };
      show('Is this the right place?', ['confirm', 'town'], match.label);
      el('confirm').focus();
    } catch (error) {
      if (run !== generation) return;
      show(
        error.message === '404'
          ? 'No matching town. Try another name.'
          : 'Couldn’t look up that town. Try again.',
        ['town', 'change']
      );
      input.focus();
    }
  };
  el('confirm').onclick = () => {
    remember(match);
    check();
  };
  function close() {
    generation++;
    away.close();
    el('panel').hidden = true;
    el('start').setAttribute('aria-expanded', 'false');
    el('start').focus();
  }
  el('close').onclick = close;
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !el('panel').hidden) {
      event.stopPropagation();
      close();
    }
  });
  root.hidden = false;
}

const home = typeof document !== 'undefined' && document.getElementById('homeHeadingOut');
if (home) bindHeadingOut(home);
