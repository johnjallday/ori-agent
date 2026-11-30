// A visit to the latest saved Documents scan, independent of the (possibly
// pinned, older) batch below it. Reading for a card must not advance a review.
(() => {
  function create({ base, current, el, button }) {
    const host = el('section', 'fj-return-review');
    host.setAttribute('aria-label', 'Since last review');
    let review,
      changesOnly = false,
      expanded = false;
    const labels = {
      new: 'New',
      changed: 'Changed',
      unchanged: 'Unchanged',
      unknown: 'Not compared',
      baseline: 'First review'
    };
    function render() {
      host.replaceChildren(el('h4', 'fj-box-title', 'Since last review'));
      if (!review?.scan) {
        host.append(el('p', 'fj-sub', 'Scan Documents to start comparing visits.'));
        return;
      }
      const files = review.files || [];
      host.append(
        el('p', 'fj-label', 'Latest saved scan · ' + new Date(review.at).toLocaleString())
      );
      if (!review.baseline)
        host.append(
          el('p', 'fj-sub', 'First review. This scan is the starting point for your next visit.')
        );
      if (review.partial)
        host.append(
          el(
            'p',
            'fj-sub',
            'Partial scan: only the loose files observed are shown. Missing names do not mean files were deleted.'
          )
        );
      if (!files.length) {
        host.append(
          el(
            'p',
            'fj-sub',
            review.empty_folder
              ? 'The folder was empty at scan time.'
              : 'No loose files recorded in this scan.'
          )
        );
        return;
      }
      if (review.baseline) {
        const counts = ['new', 'changed', 'unchanged', 'unknown'].map(k => [
          k,
          files.filter(f => f.change === k).length
        ]);
        host.append(
          el(
            'p',
            'fj-return-counts',
            counts
              .filter(([k, n]) => k !== 'unknown' || n)
              .map(([k, n]) => `${labels[k]}: ${n}`)
              .join(' · ')
          )
        );
      }
      const toggle = button(expanded ? 'Hide files' : 'Review files', 'fj-link', () => {
        expanded = !expanded;
        changesOnly = false;
        render();
        host.querySelector('button').focus();
      });
      toggle.setAttribute('aria-expanded', String(expanded));
      host.append(toggle);
      if (review.baseline)
        host.append(
          button(changesOnly ? 'Show all files' : 'Review just changes', 'fj-link', () => {
            changesOnly = !changesOnly;
            expanded = true;
            render();
            host.querySelectorAll('button')[1].focus();
          })
        );
      if (!expanded) return;
      const shown = files.filter(f => !changesOnly || ['new', 'changed'].includes(f.change));
      if (!shown.length) host.append(el('p', 'fj-sub', 'No verified changes in this scan.'));
      const list = el('ul', 'fj-return-files');
      for (const f of shown) list.append(el('li', '', `${f.name} · ${labels[f.change]}`));
      host.append(list);
    }
    async function load() {
      host.textContent = 'Checking the latest saved scan…';
      try {
        const r = await fetch(base + '/return-review');
        if (!r.ok) throw Error();
        const { review: next } = await r.json();
        if (!current() || !host.isConnected) return;
        review = next;
        render();
        if (review.scan && !review.reviewed) {
          const ack = await fetch(base + '/return-review', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scan: review.scan })
          });
          if (!ack.ok) throw Error();
        }
      } catch {
        if (!current()) return;
        host.replaceChildren(
          el('p', 'fj-sub', 'The latest saved review is unavailable.'),
          button('Reload review', 'fj-link', () => void load())
        );
      }
    }
    return { host, load };
  }
  window.FilingReturnReview = { create };
})();
