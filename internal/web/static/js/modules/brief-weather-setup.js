// brief-weather-setup.js — adding weather to the Daily Brief. One flow, used by
// the HQ guide ("Make my morning brief useful") and by Daily Brief settings →
// Weather: choose a daily forecast or a rain heads-up, give a town and confirm
// the match, (for rain) choose days and one time window, preview the rule,
// then Add to my brief.
//
// Nothing is saved until Add to my brief, and nothing changes the brief's
// schedule except the separate "Change my brief's schedule" button. The town
// is only what the user types; the device's location is never read.
//
// Pure helpers are exported for brief-weather-setup.test.js (plain Node).

const esc = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );

export const WEATHER_DAYS = Object.freeze([
  ['mon', 'Mon', 'Monday'],
  ['tue', 'Tue', 'Tuesday'],
  ['wed', 'Wed', 'Wednesday'],
  ['thu', 'Thu', 'Thursday'],
  ['fri', 'Fri', 'Friday'],
  ['sat', 'Sat', 'Saturday'],
  ['sun', 'Sun', 'Sunday']
]);

// The event a schedule change fires, so the brief and its settings re-read.
export const BRIEF_CONFIG_CHANGED = 'ori:daily-brief-config-changed';

export function formatClock(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return String(hhmm || '');
  const hour = Number(m[1]);
  return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

// "7:00–8:00 AM", or "11:30 AM–12:30 PM" across noon (the brief's own wording).
export function formatWindow(start, end) {
  const s = formatClock(start);
  const e = formatClock(end);
  if (!/ (AM|PM)$/.test(s) || !/ (AM|PM)$/.test(e)) return `${start}–${end}`;
  return s.slice(-2) === e.slice(-2) ? `${s.slice(0, -3)}–${e}` : `${s}–${e}`;
}

export function shortPlace(label) {
  const name = String(label || '')
    .split(',')[0]
    .trim();
  return name || String(label || '');
}

function dayWords(days) {
  const set = new Set(days || []);
  const ordered = WEATHER_DAYS.filter(([code]) => set.has(code));
  const codes = ordered.map(([code]) => code).join(',');
  if (codes === 'mon,tue,wed,thu,fri,sat,sun') return 'every day';
  if (codes === 'mon,tue,wed,thu,fri') return 'weekdays';
  if (codes === 'sat,sun') return 'weekends';
  const words = ordered.map(([, , name]) => `${name}s`);
  return words.length < 3
    ? words.join(' and ')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

// describeWeather is the one line Daily Brief settings shows for the choice.
export function describeWeather(weather) {
  if (!weather || !weather.enabled || !weather.place) return '';
  if (weather.mode === 'daily') return `Daily forecast for ${weather.place.label}`;
  const what = String(weather.routine_label || '').trim() || 'time outside';
  return `Rain heads-up for your ${what}: ${dayWords(weather.routine_days)}, ${formatWindow(weather.window_start, weather.window_end)}, in ${shortPlace(weather.place.label)}`;
}

export function initialWeatherState() {
  return {
    step: 'choose',
    mode: '',
    town: '',
    place: null,
    days: [],
    start: '',
    end: '',
    label: '',
    timezone: '',
    preview: null,
    kept: false,
    scheduleNote: '',
    message: '',
    busy: false,
    saved: null
  };
}

// routineProblem is what is wrong with the routine fields, or ''.
export function routineProblem(state) {
  if (!state.days.length) return 'Choose at least one day.';
  if (!/^\d{2}:\d{2}$/.test(state.start) || !/^\d{2}:\d{2}$/.test(state.end))
    return 'Choose when you start and finish.';
  if (state.end <= state.start) return 'The time window must end after it starts, on the same day.';
  if (state.label.trim().length > 40) return 'Keep the name under 40 characters.';
  return '';
}

// choicePayload is the body of a preview and of Add to my brief.
export function choicePayload(state) {
  const body = { mode: state.mode, place: state.place };
  if (state.mode === 'routine') {
    Object.assign(body, {
      routine_days: WEATHER_DAYS.map(([code]) => code).filter(code => state.days.includes(code)),
      window_start: state.start,
      window_end: state.end,
      routine_label: state.label.trim()
    });
  }
  return body;
}

const btn = (action, label, kind = 'secondary', extra = '') =>
  `<button type="button" class="modern-btn modern-btn-${kind} modern-btn-sm" data-weather-action="${action}"${extra}>${label}</button>`;

/**
 * weatherSetupHTML renders one step. options.uid keeps ids unique when the
 * guide and the settings dialog are both on the page; options.cancelLabel adds
 * a cancel button (the guide has its own footer instead).
 */
export function weatherSetupHTML(state, { uid = 'w', cancelLabel = '' } = {}) {
  const busy = state.busy ? ' disabled' : '';
  const message = state.message
    ? `<p class="brief-weather__message" role="alert">${esc(state.message)}</p>`
    : '';
  const cancel = cancelLabel ? btn('cancel', esc(cancelLabel), 'quiet') : '';
  const back = btn('back', 'Back', 'quiet', busy);
  let body = '';
  switch (state.step) {
    case 'choose':
      body = `<p class="brief-weather__lead" data-weather-autofocus tabindex="-1">What should your brief say about the weather?</p>
        <div class="brief-weather__choices">
          <button type="button" class="brief-weather__choice" data-weather-action="mode-daily"><strong>Daily forecast</strong><small>The day's forecast for one town.</small></button>
          <button type="button" class="brief-weather__choice" data-weather-action="mode-routine"><strong>Rain during a time I’m outside</strong><small>A heads-up only when rain is forecast for that time. A dry forecast stays quiet.</small></button>
        </div>
        <div class="brief-weather__actions">${cancel}</div>`;
      break;
    case 'town':
      body = `<form class="brief-weather__form" data-weather-form="town" novalidate>
          <label class="brief-weather__label" for="${uid}-town">Town or city</label>
          <div class="brief-weather__row">
            <input id="${uid}-town" class="form-control form-control-sm" data-weather-field="town" data-weather-autofocus maxlength="100" autocomplete="off" value="${esc(state.town)}">
            <button type="submit" class="modern-btn modern-btn-secondary modern-btn-sm"${busy}>${state.busy ? 'Finding…' : 'Find town'}</button>
          </div>
          <p class="brief-weather__hint">Ori uses only the town you type, never your device’s location.</p>
          ${message}
          <div class="brief-weather__actions">${back}${cancel}</div>
        </form>`;
      return `<div class="brief-weather" data-step="town">${body}</div>`;
    case 'confirm':
      body = `<p class="brief-weather__lead" data-weather-autofocus tabindex="-1">Is this the right place?</p>
        <p class="brief-weather__place"><strong>${esc(state.place?.label)}</strong></p>
        <p class="brief-weather__hint">To check the forecast, Ori sends this town’s location to its weather provider (Open-Meteo by default) each time it prepares your brief. The town is saved for this brief only, not as your home.</p>
        <div class="brief-weather__actions">${btn('confirm-place', 'Use this town', 'primary')}${btn('search-again', 'Search again', 'quiet')}${cancel}</div>`;
      break;
    case 'routine': {
      const days = WEATHER_DAYS.map(
        ([code, short, name]) =>
          `<label><input type="checkbox" data-weather-day="${code}" aria-label="${name}"${state.days.includes(code) ? ' checked' : ''}> ${short}</label>`
      ).join('');
      body = `<form class="brief-weather__form" data-weather-form="routine" novalidate>
          <p class="brief-weather__lead" data-weather-autofocus tabindex="-1">When are you outside in ${esc(shortPlace(state.place?.label))}?</p>
          <fieldset class="brief-weather__days"><legend class="brief-weather__label">Days</legend><div role="group" aria-label="Days">${days}</div></fieldset>
          <div class="brief-weather__row">
            <label class="brief-weather__label">From <input type="time" step="300" class="form-control form-control-sm" data-weather-field="start" value="${esc(state.start)}"></label>
            <label class="brief-weather__label">To <input type="time" step="300" class="form-control form-control-sm" data-weather-field="end" value="${esc(state.end)}"></label>
          </div>
          ${state.timezone ? `<p class="brief-weather__hint">Times are in ${esc(state.timezone)}, your Daily Brief’s time zone.</p>` : ''}
          <label class="brief-weather__label" for="${uid}-label">What is it? <span class="brief-weather__optional">(optional)</span></label>
          <input id="${uid}-label" class="form-control form-control-sm" data-weather-field="label" maxlength="40" autocomplete="off" placeholder="ride, walk, run" value="${esc(state.label)}">
          ${message}
          <div class="brief-weather__actions"><button type="submit" class="modern-btn modern-btn-primary modern-btn-sm"${busy}>Preview</button>${back}${cancel}</div>
        </form>`;
      return `<div class="brief-weather" data-step="routine">${body}</div>`;
    }
    case 'preview': {
      const p = state.preview || {};
      const notes = (p.notes || []).map(n => `<li>${esc(n)}</li>`).join('');
      const mismatches = p.mismatches || [];
      let schedule = '';
      if (mismatches.length) {
        const offer =
          p.proposal && !state.kept
            ? `<p>${esc(p.proposal.text)}</p><div class="brief-weather__actions">${btn('apply-schedule', 'Change my brief’s schedule', 'secondary', busy)}${btn('keep-schedule', 'Keep my schedule', 'quiet', busy)}</div>`
            : state.kept && p.keep
              ? `<p>${esc(p.keep)} You can change the schedule later in Daily Brief settings.</p>`
              : '';
        schedule = `<div class="brief-weather__mismatch" role="note"><strong>Your brief’s schedule doesn’t fit this yet</strong><ul>${mismatches.map(m => `<li>${esc(m.text)}</li>`).join('')}</ul>${offer}</div>`;
      }
      body = `<p class="brief-weather__lead" data-weather-autofocus tabindex="-1">Preview</p>
        <p class="brief-weather__summary">${esc(p.summary)}</p>
        ${notes ? `<ul class="brief-weather__notes">${notes}</ul>` : ''}
        ${schedule}
        ${state.scheduleNote ? `<p class="brief-weather__note" role="status">${esc(state.scheduleNote)}</p>` : ''}
        ${message}
        <div class="brief-weather__actions">${btn('add', state.busy ? 'Adding…' : 'Add to my brief', 'primary', busy)}${back}${cancel}</div>`;
      break;
    }
    case 'done':
      body = `<p class="brief-weather__done" role="status" data-weather-autofocus tabindex="-1"><strong>Weather is in your Daily Brief.</strong> ${esc(describeWeather(state.saved))}.</p>
        <p class="brief-weather__hint">Change it or turn it off anytime in Daily Brief settings, under Weather.</p>`;
      break;
    default:
      body = '';
  }
  // The forms and the preview place their message beside their own actions.
  return `<div class="brief-weather" data-step="${esc(state.step)}">${body}${state.step === 'preview' ? '' : message}</div>`;
}

async function defaultRequest(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.message || data.error || 'Request failed');
    error.status = response.status;
    throw error;
  }
  return data;
}

const announce = () => {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(BRIEF_CONFIG_CHANGED));
  }
};

let uidCounter = 0;

/**
 * BriefWeatherSetup runs the flow inside a host element it is attached to.
 * It keeps its own state, so the host may be replaced (the guide repaints)
 * and attached again.
 *
 *   request(method, url, body) — injectable for tests.
 *   onDone(weather) — after Add to my brief succeeded.
 *   onCancel() — the setup's own cancel button (settings only).
 *   cancelLabel — show that cancel button.
 */
export class BriefWeatherSetup {
  constructor({ request = defaultRequest, onDone, onCancel, cancelLabel = '' } = {}) {
    this.request = request;
    this.onDone = onDone;
    this.onCancel = onCancel;
    this.cancelLabel = cancelLabel;
    this.state = initialWeatherState();
    this.uid = `brief-weather-${++uidCounter}`;
    this.host = null;
    this.lastStep = '';
  }

  // attach draws the flow into host. Attaching the same, already-drawn host
  // again changes nothing, so a caller may attach on every repaint.
  attach(host) {
    if (!host) return;
    if (host === this.host && host.firstChild) return;
    if (host !== this.host) {
      this.host = host;
      host.addEventListener('click', event => {
        const control = event.target.closest?.('[data-weather-action]');
        if (control && !control.disabled)
          void this.act(control.getAttribute('data-weather-action'));
      });
      host.addEventListener('submit', event => {
        event.preventDefault();
        const form = event.target.getAttribute?.('data-weather-form');
        void this.act(form === 'town' ? 'find-town' : 'preview');
      });
      host.addEventListener('input', event => this.field(event.target));
      host.addEventListener('change', event => this.field(event.target));
      this.lastStep = '';
    }
    this.render();
  }

  field(target) {
    if (!target) return;
    const name = target.getAttribute?.('data-weather-field');
    if (name) this.state[name] = String(target.value || '');
    const day = target.getAttribute?.('data-weather-day');
    if (day) {
      const days = new Set(this.state.days);
      if (target.checked) days.add(day);
      else days.delete(day);
      this.state.days = [...days];
    }
  }

  set(patch) {
    Object.assign(this.state, patch);
    this.render();
  }

  render() {
    const host = this.host;
    if (!host) return;
    const doc = typeof document === 'undefined' ? null : document;
    const active = doc?.activeElement;
    const inside = active && host.contains?.(active);
    const key = inside
      ? ['data-weather-action', 'data-weather-field', 'data-weather-day']
          .map(attr => [attr, active.getAttribute?.(attr)])
          .find(([, value]) => value)
      : null;
    host.innerHTML = weatherSetupHTML(this.state, { uid: this.uid, cancelLabel: this.cancelLabel });
    if (!host.querySelector) return;
    if (this.state.step !== this.lastStep) {
      this.lastStep = this.state.step;
      if (inside || this.focusOnStep) host.querySelector('[data-weather-autofocus]')?.focus?.();
      this.focusOnStep = true;
      return;
    }
    if (!inside) return;
    // The same control when it is still there and usable; otherwise the step's
    // lead, so focus never falls to the page when a pressed button is redrawn
    // away (Keep my schedule) or disabled while its request runs.
    const same = key ? host.querySelector(`[${key[0]}="${key[1]}"]`) : null;
    (same && !same.disabled ? same : host.querySelector('[data-weather-autofocus]'))?.focus?.();
  }

  async loadTimezone() {
    try {
      const data = await this.request('GET', '/api/personal-hq/brief/config');
      if (data?.config?.timezone) this.set({ timezone: data.config.timezone });
    } catch (_) {
      // the preview names the time zone either way
    }
  }

  async act(action) {
    const s = this.state;
    if (s.busy && action !== 'cancel') return;
    switch (action) {
      case 'mode-daily':
      case 'mode-routine':
        this.set({ mode: action.slice(5), step: 'town', message: '' });
        if (action === 'mode-routine' && !s.timezone) void this.loadTimezone();
        return;
      case 'find-town':
        return this.findTown();
      case 'confirm-place':
        if (s.mode === 'daily') return this.preview();
        this.set({ step: 'routine', message: '' });
        return;
      case 'search-again':
        this.set({ step: 'town', place: null, message: '' });
        return;
      case 'preview':
        return this.preview();
      case 'apply-schedule':
        return this.applySchedule();
      case 'keep-schedule':
        this.set({ kept: true });
        return;
      case 'add':
        return this.add();
      case 'back':
        this.set({
          step:
            {
              town: 'choose',
              confirm: 'town',
              routine: 'confirm',
              preview: s.mode === 'daily' ? 'confirm' : 'routine'
            }[s.step] || s.step,
          message: '',
          preview: s.step === 'preview' ? null : s.preview
        });
        return;
      case 'cancel':
        if (typeof this.onCancel === 'function') this.onCancel();
        return;
      default:
    }
  }

  async findTown() {
    const town = this.state.town.trim();
    if (!town) {
      this.set({ message: 'Enter a town or city.' });
      return;
    }
    this.set({ busy: true, message: '' });
    try {
      const data = await this.request('POST', '/api/personal-hq/brief/weather/lookup', { town });
      this.set({ busy: false, place: data.place, step: 'confirm' });
    } catch (error) {
      this.set({
        busy: false,
        message:
          error.status === 404
            ? `No town matched “${town}”. Check the spelling, or try a nearby larger town.`
            : error.status === 503
              ? 'Weather isn’t available right now, so the town couldn’t be checked. Try again later.'
              : 'The town couldn’t be checked. Try again.'
      });
    }
  }

  async preview(note = '') {
    if (this.state.mode === 'routine') {
      const problem = routineProblem(this.state);
      if (problem) {
        this.set({ message: problem });
        return;
      }
    }
    this.set({ busy: true, message: '' });
    try {
      const data = await this.request(
        'POST',
        '/api/personal-hq/brief/weather/preview',
        choicePayload(this.state)
      );
      this.set({
        busy: false,
        preview: data.preview,
        step: 'preview',
        kept: false,
        scheduleNote: note
      });
    } catch (error) {
      this.set({
        busy: false,
        message: error.message || 'The preview couldn’t be made. Try again.'
      });
    }
  }

  async applySchedule() {
    const proposal = this.state.preview?.proposal;
    if (!proposal) return;
    this.set({ busy: true, message: '' });
    try {
      const data = await this.request('POST', '/api/personal-hq/brief/schedule-change', proposal);
      const cfg = data.config || {};
      announce();
      this.state.busy = false;
      await this.preview(
        `Your brief’s schedule is updated: ${dayWords(cfg.schedule_days)} at ${formatClock(cfg.schedule_time)}.`
      );
    } catch (error) {
      this.state.busy = false;
      if (error.status === 409) {
        await this.preview('Your brief settings changed since this preview. Here it is again.');
        return;
      }
      this.set({ message: 'The schedule couldn’t be changed. Your brief is unchanged.' });
    }
  }

  async add() {
    this.set({ busy: true, message: '' });
    try {
      const data = await this.request(
        'PUT',
        '/api/personal-hq/brief/weather',
        choicePayload(this.state)
      );
      this.set({ busy: false, saved: data.weather, step: 'done' });
      if (typeof this.onDone === 'function') this.onDone(data.weather);
    } catch (error) {
      this.set({ busy: false, message: error.message || 'Weather couldn’t be added. Try again.' });
    }
  }
}

/**
 * mountWeatherSettings fills Daily Brief settings → Weather: what the brief
 * says about the weather now, with Set up / Change / Turn off.
 */
export function mountWeatherSettings(host, { request = defaultRequest } = {}) {
  if (!host) return null;
  let weather = null;
  let available = true;
  let note = '';
  let setup = null;

  const summary = () => {
    if (!available && !weather?.enabled)
      return '<p class="brief-weather__hint">Weather is unavailable: Ori’s weather provider is turned off in Settings.</p>';
    if (!weather?.enabled)
      return `<p class="brief-weather__state">Off. Your brief doesn’t check the weather.</p>${btn('setup', 'Set up weather')}`;
    return `<p class="brief-weather__state">${esc(describeWeather(weather))}.</p><div class="brief-weather__actions">${btn('setup', 'Change')}${btn('off', 'Turn off', 'quiet')}</div>`;
  };

  const paint = () => {
    if (setup) return;
    host.innerHTML = `${summary()}${note ? `<p class="brief-weather__note" role="status">${esc(note)}</p>` : ''}`;
  };

  const load = async () => {
    try {
      const data = await request('GET', '/api/personal-hq/brief/weather');
      weather = data.weather;
      available = data.available !== false;
    } catch (_) {
      host.innerHTML = '<p class="brief-weather__hint">Weather settings couldn’t be loaded.</p>';
      return;
    }
    paint();
  };

  host.onclick = async event => {
    const control = event.target.closest?.('[data-weather-action]');
    if (!control || setup || control.disabled) return;
    const action = control.getAttribute('data-weather-action');
    if (action === 'setup') {
      note = '';
      setup = new BriefWeatherSetup({
        request,
        cancelLabel: 'Cancel',
        onCancel: () => {
          setup = null;
          paint();
          host.querySelector?.('[data-weather-action="setup"]')?.focus?.();
        },
        onDone: saved => {
          weather = saved;
          // Back to the section's summary, with the outcome as a status note
          // and focus on Change (the control that replaced the flow).
          setTimeout(() => {
            setup = null;
            note = 'Weather is in your Daily Brief.';
            paint();
            host.querySelector?.('[data-weather-action="setup"]')?.focus?.();
          }, 0);
        }
      });
      const inner = document.createElement('div');
      host.replaceChildren(inner);
      setup.focusOnStep = true;
      setup.attach(inner);
      return;
    }
    if (action === 'off') {
      control.disabled = true;
      try {
        const data = await request('DELETE', '/api/personal-hq/brief/weather');
        weather = data.weather;
        note = 'Weather is off. The next brief won’t check the weather.';
      } catch (_) {
        note = 'Weather couldn’t be turned off. Try again.';
      }
      paint();
      host.querySelector?.('[data-weather-action="setup"]')?.focus?.();
    }
  };

  void load();
  return {
    load,
    get setup() {
      return setup;
    }
  };
}
