import { invalidateIdeas } from './category-places.js';
import { production } from './goal-plans.js';
import { previewMusic } from './idea-music.js';
import { button, node } from './personal-vault.js';

// Only the host's current opaque idea and choice revision can be saved.
// No personal draft, finding, path or folder selection travels with a plan.
export function goalIdea(settings, category, key, back) {
  const { hq, assistantID, request, saved, screen, dialog, body } = settings;
  const controls = node('div', '', 'hc-bar hc-goal-actions');
  const active = () => dialog.open && body.contains(controls);
  const revision = saved.revision;
  let shelf;
  const read = (id, decision) =>
    request('ideas', {
      revision,
      idea: {
        assistant_id: assistantID,
        plan_category: category,
        id,
        decision,
        choices: shelf?.choices
      }
    });
  function offerPlan() {
    if (key === 'music' && back)
      controls.append(button('See a starting plan', () => settings.plan('', back)));
  }
  function unavailable() {
    if (!active()) return;
    if (back && controls.closest('.hc-goal-preview')) return back();
    controls.replaceChildren(
      node('small', 'Ideas changed or are unavailable. Reopen Categories to check again.')
    );
    offerPlan();
  }
  async function check(idea, next) {
    try {
      const fresh = await read(idea.id);
      if (fresh.id !== idea.id) return unavailable();
      if (active()) await next(fresh);
    } catch {
      unavailable();
    }
  }
  async function decide(idea, decision) {
    const region = controls.closest('.hc-goal-preview') || controls;
    region.inert = true;
    try {
      await read(idea.id, decision);
      invalidateIdeas();
      window.OriAssistantIdeas?.clearStarters();
      if (active() && decision === 'dismiss' && idea.music && back) return back();
      if (active()) await load(true);
    } catch {
      unavailable();
    } finally {
      region.inert = false;
    }
  }
  function preview(idea) {
    // Retain just the bookmark controls while previewMusic hosts this row.
    controls.querySelector('.pv-primary')?.remove();
    screen('Music Production Base', '', 'First steps · ' + category);
    const host = node('div', '', 'hc-goal-preview');
    body.append(host);
    void previewMusic({
      host,
      idea,
      hq,
      back,
      check,
      active,
      controls,
      canReview: () => window.OriAssistantIdeas?.canReview(hq),
      hide: () => dialog.close(),
      focus: heading => {
        heading.hidden = true;
      }
    });
  }
  async function load(restore = false) {
    try {
      shelf = await read();
      if (!active()) return;
      const idea = shelf.ideas.find(i => (i.goal || i.kind) === key);
      controls.replaceChildren();
      if (!idea) {
        controls.append(node('small', 'Dismissed in Ideas.'));
        offerPlan();
        return;
      }
      if (idea.music && !controls.closest('.hc-goal-preview')) {
        controls.append(button('Preview Music Production Base', () => check(idea, preview), true));
      }
      const save = button(idea.saved ? 'Unsave idea' : 'Save idea', () =>
        decide(idea, idea.saved ? 'unsave' : 'save')
      );
      save.setAttribute('aria-pressed', String(!!idea.saved));
      controls.append(
        save,
        button('Dismiss idea', () => decide(idea, 'dismiss'))
      );
      if (restore) {
        controls.inert = false;
        save.focus({ preventScroll: true });
      }
    } catch {
      unavailable();
    }
  }
  void load();
  return controls;
}

export function goalOutcome(settings, category, matches, back) {
  const { goal, plan } = settings;
  const card = node('section', '', 'hc-goal-outcome');
  const songs = production(category) ? [...matches].filter(row => row.recording) : [];
  const name = row => row.path.split(row.path.startsWith('/') ? '/' : '\\').at(-1);
  if (songs.length && goal.key === 'revisit') {
    card.append(
      node('h3', 'Which session is unfinished?'),
      node('p', 'Choose a folder with a session you’d like to return to.')
    );
    for (const row of songs) {
      const choice = button(name(row), () => plan(name(row), back));
      choice.append(node('small', row.path, 'hc-full-path'));
      choice.className = 'hc-choose-category';
      card.append(choice);
    }
    card.append(button('Skip and see a plan', () => plan()));
  } else if (songs.length) {
    card.append(
      node('h3', 'Track your recording projects'),
      node(
        'p',
        'These folders contain recording sessions. You decide which are still in progress.'
      ),
      goalIdea(settings, category, 'music', back)
    );
  } else {
    const first = matches.values().next().value;
    const needSession = goal.key === 'track' || goal.key === 'revisit';
    const title = needSession
      ? 'No recording sessions confirmed'
      : first
        ? 'Start with ' + name(first)
        : 'No clear matches yet';
    card.append(
      node('h3', title),
      node(
        'p',
        first && !needSession
          ? 'Pick one item in this folder to work on first.'
          : 'You can still get started without files.'
      ),
      button(
        'See a starting plan',
        () => plan(first && !needSession ? name(first) : '', back),
        true
      )
    );
  }
  return card;
}
