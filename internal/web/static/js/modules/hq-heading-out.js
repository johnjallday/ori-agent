// One user gesture starts each check. Mounting (including a Command repaint)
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
  const res = await fetch('/api/personal-hq/heading-out', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function createHeadingOut(workspaceID) {
  const key = 'ori.heading-out.' + workspaceID;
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

  const root = document.createElement('section');
  root.className = 'ws-heading-out';
  root.setAttribute('aria-label', 'Heading out');
  root.innerHTML = `
    <button type="button" class="ws-cmd-nav-btn" data-start><i class="bi bi-umbrella" aria-hidden="true"></i> Heading out</button>
    <div class="ws-heading-out__panel" data-panel hidden>
      <small>DEPARTURE CHECK · NEXT HOUR</small>
      <p role="status" aria-atomic="true" data-status></p>
      <p data-place hidden></p>
      <div data-choices hidden>
        <p>For a local forecast, Ori sends your approximate location to its weather provider (Open-Meteo by default). This device remembers your choice, not your location history.</p>
        <button type="button" class="ws-cmd-nav-btn" data-device>Use current location</button>
        <button type="button" class="ws-cmd-nav-btn" data-enter>Enter a town instead</button>
      </div>
      <form data-town hidden>
        <label>Town or city <input required maxlength="100" autocomplete="off" class="form-control form-control-sm"></label>
        <button class="ws-cmd-nav-btn" type="submit">Find town</button>
      </form>
      <div class="ws-heading-out__actions">
        <button type="button" class="ws-cmd-nav-btn" data-confirm hidden>Use this town</button>
        <button type="button" class="ws-cmd-nav-btn" data-retry hidden>Retry</button>
        <button type="button" class="ws-cmd-nav-btn" data-change hidden>Change</button>
      </div>
    </div>`;
  const el = name => root.querySelector(`[data-${name}]`);
  const input = root.querySelector('input');
  let match;
  let generation = 0;
  function show(status, controls = [], place = '') {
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
  el('start').onclick = check;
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
  return root;
}
