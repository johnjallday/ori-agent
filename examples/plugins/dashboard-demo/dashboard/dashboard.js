/*
 * The Releases page. It reads only the three data groups its manifest
 * declares (workspace.summary, workspace.tickets, home.projects), fetches
 * upcoming public holidays from a declared host that needs no key
 * (date.nager.at) and a sample team from one that asks for a key
 * (reqres.in, with the key the user gave Ori), and shows what happens when it
 * asks for data or a host it did not declare.
 *
 * Every value is rendered with textContent: project names and ticket titles
 * are whatever someone typed.
 */
(function () {
  const $ = function (selector) {
    return document.querySelector(selector);
  };

  function item(title, meta) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = title;
    li.appendChild(name);
    if (meta) {
      const extra = document.createElement('span');
      extra.className = 'meta';
      extra.textContent = meta;
      li.appendChild(extra);
    }
    return li;
  }

  function showError(error) {
    const box = $('[data-error]');
    box.textContent = 'Ori said ' + (error.code || 'no') + ': ' + error.message;
    box.hidden = false;
  }

  async function loadSummary() {
    const summary = await Ori.invoke('workspace.summary', {});
    $('[data-name]').textContent = summary.name;
    const counts = summary.counts || {};
    $('[data-sub]').textContent =
      (counts.open_tasks || 0) + ' open tickets · ' + (counts.agents || 0) + ' agents';
  }

  async function loadProjects() {
    const list = $('[data-projects]');
    list.replaceChildren();
    try {
      const page = await Ori.invoke('home.projects.list', { limit: 50 });
      page.projects.forEach(function (project) {
        list.appendChild(item(project.name, project.stage || project.status || ''));
      });
      $('[data-projects-empty]').hidden = page.projects.length > 0;
    } catch (error) {
      // On a workspace that is not a Home, Ori answers not_a_home.
      if (error.code === 'not_a_home') {
        $('[data-projects-empty]').textContent =
          'Projects appear when this page is open on a Home.';
        $('[data-projects-empty]').hidden = false;
        return;
      }
      throw error;
    }
  }

  async function loadTickets() {
    const list = $('[data-tickets]');
    list.replaceChildren();
    const page = await Ori.invoke('workspace.tasks.list', { status: 'open', limit: 25 });
    page.tasks.forEach(function (ticket) {
      list.appendChild(item(ticket.title, ticket.status));
    });
    $('[data-tickets-empty]').hidden = page.tasks.length > 0;
  }

  // The page cannot reach the network itself. It asks Ori, which fetches only
  // from the hosts the manifest declares, and reuses the answer for an hour
  // so reopening the tab does not ask the service again.
  async function loadHolidays() {
    const list = $('[data-holidays]');
    const empty = $('[data-holidays-empty]');
    try {
      const response = await Ori.invoke('outside.fetch', {
        url: 'https://date.nager.at/api/v3/NextPublicHolidays/US',
        reuse_seconds: 3600
      });
      if (response.status !== 200) {
        empty.textContent = 'date.nager.at answered ' + response.status + '.';
        empty.hidden = false;
        return;
      }
      const holidays = JSON.parse(response.body);
      list.replaceChildren();
      holidays.slice(0, 5).forEach(function (holiday) {
        list.appendChild(item(holiday.name, holiday.date));
      });
      empty.hidden = holidays.length > 0;
    } catch (error) {
      // tab_not_open: the tab was hidden while asking; it loads again when
      // shown. Anything else is one of Ori's fixed codes.
      if (error.code === 'tab_not_open') return;
      empty.textContent = 'Could not load holidays: ' + (error.code || error.message);
      empty.hidden = false;
    }
  }

  // reqres.in asks for a key. The page names the key it declared ("reqres");
  // Ori adds it to the request for reqres.in and the page never sees it. Until
  // the user gives Ori the key, Ori answers key_missing and shows its own
  // "Add key" banner above this page; Ori reloads the page once it is added.
  async function loadTeam() {
    const list = $('[data-team]');
    const empty = $('[data-team-empty]');
    try {
      const response = await Ori.invoke('outside.fetch', {
        url: 'https://reqres.in/api/users?page=1',
        key: 'reqres',
        reuse_seconds: 3600
      });
      if (response.status !== 200) {
        empty.textContent =
          'reqres.in answered ' +
          response.status +
          (response.status === 401 || response.status === 403
            ? ': check the key you gave Ori on the Plugins page.'
            : '.');
        empty.hidden = false;
        return;
      }
      const page = JSON.parse(response.body);
      list.replaceChildren();
      (page.data || []).forEach(function (person) {
        list.appendChild(item(person.first_name + ' ' + person.last_name, person.email));
      });
      empty.hidden = (page.data || []).length > 0;
    } catch (error) {
      if (error.code === 'tab_not_open') return;
      if (error.code === 'key_missing') {
        empty.textContent = 'This list needs your ReqRes API key. Add it with the button above.';
      } else if (error.code === 'vault_locked') {
        empty.textContent = 'The vault that keeps your ReqRes API key is locked. Unlock it above.';
      } else {
        empty.textContent = 'Could not load the team: ' + (error.code || error.message);
      }
      empty.hidden = false;
    }
  }

  async function load() {
    try {
      await Ori.whenReady();
      await Promise.all([
        loadSummary(),
        loadProjects(),
        loadTickets(),
        loadHolidays(),
        loadTeam()
      ]);
    } catch (error) {
      showError(error);
    }
  }

  $('[data-try-undeclared]').addEventListener('click', async function () {
    const result = $('[data-undeclared-result]');
    try {
      await Ori.invoke('outside.fetch', { url: 'https://example.org/' });
      result.textContent = 'Allowed: Ori fetched example.org.';
    } catch (error) {
      result.textContent = 'Refused: ' + error.code;
    }
  });

  $('[data-try-notes]').addEventListener('click', async function () {
    const result = $('[data-notes-result]');
    try {
      // Only a version of this page that declares workspace.notes gets here.
      const page = await Ori.invoke('workspace.notes.list', {});
      result.textContent = 'Allowed: Ori sent ' + page.total + ' note names.';
    } catch (error) {
      result.textContent = 'Refused: ' + error.code;
    }
  });

  // Refresh when the tab comes back into view, and stop when Ori ends the
  // session (the plugin was disabled or updated).
  let ended = false;
  Ori.onVisibility(function (visible) {
    if (visible && !ended) void load();
  });
  Ori.onEnded(function () {
    ended = true;
  });

  void load();
})();
