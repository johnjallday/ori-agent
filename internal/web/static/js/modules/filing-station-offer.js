// The pile is a picture of a completed look, not an inventory to fetch or a
// list of approved moves. Only the console's reviewed Build control can act.
import { watchStationAction } from './folder-station-action.js';

const key = id => `ori:filing-station:deferred:${id}`;
const deferred = new Set();
export function stationDeferred(id) {
  try {
    return localStorage.getItem(key(id)) === '1' || deferred.has(id);
  } catch {
    return deferred.has(id);
  }
}
function defer(id, value) {
  if (value) deferred.add(id);
  else deferred.delete(id);
  try {
    if (value) localStorage.setItem(key(id), '1');
    else localStorage.removeItem(key(id));
  } catch {
    /* session state is still usable */
  }
  globalThis.document?.dispatchEvent?.(new CustomEvent('ori:filing-offer-changed'));
}
export function stationPile(raw) {
  if (
    !raw ||
    !Number.isSafeInteger(raw.count) ||
    raw.count <= 0 ||
    raw.names?.length !== Math.min(6, raw.count) ||
    !Array.isArray(raw.names) ||
    !raw.names.every(n => typeof n === 'string' && n.length > 0)
  )
    return null;
  return { count: raw.count, names: raw.names };
}
export function stationPileLine(view) {
  if (!view.filingPile) return `Build Filing for ${view.folder}`;
  const n = view.filingPile.count;
  return `${n} loose ${n === 1 ? 'file' : 'files'} in ${view.folder}`;
}
export function hasStationContext(view) {
  return Boolean(
    view?.stationOffer ||
    view?.stationHire ||
    view?.filingPile ||
    view?.filingRecommendationDone ||
    view?.rootPolicy === 'documents_inbox'
  );
}
function pileNames(pile) {
  return pile.names.join(' · ') + (pile.count > 6 ? ` · and ${pile.count - 6} more` : '');
}
function openStation(view, button, build) {
  const id = view.workspaceID;
  const controller = globalThis.window?.FileJanitorConsole;
  if (build && controller?.openStationBuild?.(id, button)) return;
  if (
    !build &&
    controller?.getActionState?.().workspaceId === id &&
    controller.open({ source: 'folder-report', tab: 'review', trigger: button })
  )
    return;
  if (!/^\/workspaces\/[^/?#\\]+$/.test(view.route)) return;
  const url = new URL(view.route, window.location.origin);
  url.searchParams.set('mode', 'map');
  url.searchParams.set('panel', 'file-janitor');
  if (build) url.searchParams.set('station', 'build');
  window.location.assign(url.pathname + url.search);
}

// Open the live review, without rendering the saved first look as today's pile.
export function filingReviewButton(doc, view) {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-sm btn-primary commander-filing-review';
  b.textContent = 'Review files';
  b.addEventListener('click', () => openStation(view, b, false));
  return b;
}

// The same report can be mounted in chat, Today or the map. Follow only its
// controls for exactly their DOM lifetime, including reopening a saved report.
export function filingStationOffer(doc, view, action) {
  if (!action) {
    const win = doc.defaultView;
    const tag = 'ori-report-filing-action';
    if (win?.customElements && !win.customElements.get(tag)) {
      win.customElements.define(
        tag,
        class extends win.HTMLElement {
          connectedCallback() {
            this.stop = watchStationAction(
              this.view.workspaceID,
              state => {
                this.replaceChildren(filingStationOffer(this.ownerDocument, this.view, state));
              },
              this.ownerDocument
            );
          }
          disconnectedCallback() {
            this.stop?.();
            this.replaceChildren();
          }
        }
      );
    }
    const host = doc.createElement(tag);
    host.view = view;
    return host;
  }
  const box = doc.createElement('section');
  box.className = 'filing-station-offer';
  box.setAttribute('aria-label', 'Filing station offer');
  const control = (label, cls, handler) => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', () => handler(b));
    box.appendChild(b);
    return b;
  };
  const draw = () => {
    box.replaceChildren();
    // Keep the look's original names and count; never replace them with a newer scan.
    if (view.filingPile) {
      const title = doc.createElement('strong');
      title.textContent = stationPileLine(view);
      const list = doc.createElement('p');
      list.textContent = pileNames(view.filingPile);
      box.append(title, list);
    }
    if (action === 'open')
      return control('Open Filing station', 'btn btn-sm btn-primary', b =>
        openStation(view, b, false)
      );
    if (action !== 'build') {
      if (action === 'building') {
        const status = doc.createElement('p');
        status.setAttribute('role', 'status');
        status.textContent = 'Building Filing station…';
        box.append(status);
      } else box.hidden = !view.filingPile;
      return;
    }
    if (stationDeferred(view.workspaceID)) {
      control('Show Filing station offer', 'btn btn-sm btn-outline-secondary', () => {
        defer(view.workspaceID, false);
        draw()?.focus();
      });
      return;
    }
    if (!view.filingPile) {
      const title = doc.createElement('strong');
      title.textContent = stationPileLine(view);
      const list = doc.createElement('p');
      list.textContent =
        'Build the station to scan loose files directly in this folder. No need to explore its subfolders. Nothing moves until you press File.';
      box.append(title, list);
    }
    const primary = control('Build a Filing station', 'btn btn-sm btn-primary', b =>
      openStation(view, b, true)
    );
    control('Not now', 'btn btn-sm btn-outline-secondary', () => {
      defer(view.workspaceID, true);
      draw();
      box.querySelector('button')?.focus();
    });
    return primary;
  };
  draw();
  return box;
}
// A compact stack of paper on an empty plot, beside (not inside) the manager
// control. The offer in the balloon is its accessible text equivalent.
export function drawFilingPlot(anchor, view) {
  const host = anchor?.parentElement;
  if (!host?.querySelector) return;
  let plot = host.querySelector('.filing-station-plot');
  if (!view || stationDeferred(view.workspaceID)) {
    plot?.remove();
    return;
  }
  if (!plot) {
    plot = host.ownerDocument.createElement('span');
    plot.className = 'filing-station-plot';
    plot.setAttribute('aria-hidden', 'true');
    host.appendChild(plot);
  }
  plot.textContent = view.filingPile ? String(view.filingPile.count) : '';
}
