// A visit to the latest saved Documents scan, independent of the (possibly
// pinned, older) batch below it. Reading for a card must not advance a review.
(() => {
  function create({ base, current, canEdit, changed, el, button }) {
    const host = el('section', 'fj-return-review');
    host.setAttribute('aria-label', 'Since last review');
    let review,
      changesOnly = false,
      expanded = false,
      editing = '',
      saving = false,
      message = '';
    const labels = {
      new: 'New',
      changed: 'Changed',
      unchanged: 'Unchanged',
      unknown: 'Not compared',
      baseline: 'First review'
    };
    async function save(f, action, reason = '') {
      if (saving || !current() || !canEdit()) return;
      saving = true;
      message = 'Saving your choice…';
      render();
      try {
        const r = await fetch(base + '/return-review/waiting', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scan: review.scan,
            file: f.key,
            version: f.version,
            action,
            reason
          })
        });
        if (!r.ok) throw Error();
        if (!current()) return;
        editing = '';
        message =
          action === 'return'
            ? 'Back in review. Scan again to get a fresh filing choice.'
            : 'Waiting note saved. This file is excluded from filing.';
        await changed();
      } catch {
        editing = '';
        message =
          'Could not confirm that choice. Check the latest scan and reason before trying again.';
      } finally {
        saving = false;
        if (current()) {
          await load();
          host.querySelector('.fj-return-message')?.focus();
        }
      }
    }
    function fileRow(f) {
      const row = el('li', 'fj-return-row');
      row.append(el('span', '', `${f.name} · ${labels[f.change]}`));
      if (f.waiting_for)
        row.append(
          el(
            'strong',
            'fj-waiting-reason',
            f.ask_again ? `Still waiting for ${f.waiting_for}?` : `Waiting for ${f.waiting_for}`
          )
        );
      if (editing === f.key && !saving) {
        const label = el('label', '', 'Waiting for…');
        const input = el('input', 'form-control');
        input.maxLength = 120;
        input.value = f.waiting_for || '';
        input.placeholder = 'e.g. client signature';
        label.append(input);
        const form = el('form', 'fj-waiting-editor');
        const submit = el('button', 'fj-btn fj-btn-secondary', 'Save reason');
        submit.type = 'submit';
        input.required = true;
        form.append(
          label,
          submit,
          button('Cancel', 'fj-link', () => {
            editing = '';
            render();
            host.querySelector(`[data-wait-key="${f.key}"]`)?.focus();
          })
        );
        form.addEventListener('submit', e => {
          e.preventDefault();
          if (input.value.trim()) void save(f, 'wait', input.value.trim());
        });
        row.append(form);
      } else if (f.can_wait) {
        const edit = button(f.waiting_for ? 'Edit reason' : 'Waiting for…', 'fj-link', () => {
          if (!current() || saving || !canEdit()) return;
          editing = f.key;
          render();
          host.querySelector('input')?.focus();
        });
        edit.dataset.waitKey = f.key;
        edit.disabled = saving;
        row.append(edit);
        if (f.ask_again)
          row.append(button('Still waiting', 'fj-link', () => void save(f, 'wait', f.waiting_for)));
        if (f.waiting_for)
          row.append(button('Bring back to review', 'fj-link', () => void save(f, 'return')));
      }
      return row;
    }
    function render() {
      host.replaceChildren(el('h4', 'fj-box-title', 'Since last review'));
      if (!review?.scan) {
        host.append(el('p', 'fj-sub', 'Scan Documents to start comparing visits.'));
        return;
      }
      if (message) {
        const line = el('p', 'fj-return-message', message);
        line.setAttribute('role', 'status');
        line.tabIndex = -1;
        host.append(line);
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
        host.querySelector('[aria-expanded]').focus();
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
      const visible = files.filter(f => !changesOnly || ['new', 'changed'].includes(f.change));
      const waiting = visible.filter(f => f.waiting_for);
      if (waiting.length) {
        host.append(el('h5', 'fj-box-title', `Waiting for… · ${waiting.length}`));
        const notes = el('ul', 'fj-return-files');
        for (const f of waiting) notes.append(fileRow(f));
        host.append(notes);
      }
      if (!expanded) return;
      const shown = visible.filter(f => !f.waiting_for);
      if (!visible.length) host.append(el('p', 'fj-sub', 'No verified changes in this scan.'));
      const list = el('ul', 'fj-return-files');
      for (const f of shown) list.append(fileRow(f));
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
