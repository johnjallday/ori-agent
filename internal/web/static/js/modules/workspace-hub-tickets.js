/**
 * Workspace Hub Tickets
 *
 * The shared browser client for the canonical Ticket API
 * (tasks/prd-workspace-ticket-management.md). Every first-party surface —
 * List, Board, detail, Notes, Home, Action Center, command/search — talks to
 * tickets through this one module, so ownership, numbering, state vocabulary,
 * and error handling cannot drift apart between them.
 *
 * Three rules this module enforces on callers:
 *
 *  - Ownership is the route. Mutations address `owningWorkspaceId`, never the
 *    workspace whose list the ticket happened to appear in (FR-12, FR-90).
 *  - State moves only through `transition()`. There is deliberately no way to
 *    put `state` in an update payload (FR-88).
 *  - No mock data. Every render here is backed by a real server response.
 *
 * @module workspace-hub-tickets
 */
(function () {
  'use strict';

  /**
   * Canonical Ticket states in board order, with the presentation metadata
   * that must stay identical across List, Board, and detail (FR-6).
   *
   * `tone` names a semantic class rather than a color so state is never
   * communicated by color alone (FR-131); the stylesheet pairs each with a
   * distinct label and shape.
   */
  const TICKET_STATES = [
    { id: 'backlog', label: 'Backlog', tone: 'neutral', activeColumn: true },
    { id: 'ready', label: 'Ready', tone: 'info', activeColumn: true },
    { id: 'in_progress', label: 'In Progress', tone: 'active', activeColumn: true },
    { id: 'review', label: 'Review', tone: 'attention', activeColumn: true },
    { id: 'done', label: 'Done', tone: 'success', activeColumn: true },
    { id: 'cancelled', label: 'Cancelled', tone: 'muted', activeColumn: false }
  ];

  const STATE_BY_ID = new Map(TICKET_STATES.map(state => [state.id, state]));

  /** The two states a new Ticket may be created in (FR-19). */
  const CAPTURE_STATES = ['backlog', 'ready'];

  function stateMeta(stateId) {
    return (
      STATE_BY_ID.get(stateId) || { id: stateId, label: stateId || 'Unknown', tone: 'neutral' }
    );
  }

  function stateLabel(stateId) {
    return stateMeta(stateId).label;
  }

  /**
   * Renders the workspace-local ticket number. Returns '' for an unnumbered
   * record rather than '#0', so a partially-migrated ticket shows nothing
   * instead of a wrong number (FR-140).
   */
  function formatTicketNumber(number) {
    const value = Number(number);
    if (!Number.isFinite(value) || value <= 0) return '';
    return `#${value}`;
  }

  /**
   * Renders a ticket number with owning-workspace context, which is what
   * makes a rolled-up list unambiguous (FR-141).
   */
  function formatQualifiedNumber(ticket) {
    const base = formatTicketNumber(ticket && ticket.number);
    const owner = ticket && ticket.owningWorkspaceName;
    if (!base) return '';
    return owner ? `${owner} ${base}` : base;
  }

  /**
   * Normalizes a server Ticket into the shape the UI renders.
   *
   * The server already returns canonical fields; this converts snake_case to
   * camelCase and supplies safe defaults so a missing optional field can
   * never throw mid-render. It deliberately does NOT invent a state: an
   * unrecognized value passes through so the UI shows something wrong rather
   * than silently mislabeling a ticket as Backlog (FR-7).
   */
  function normalizeTicket(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: raw.id || '',
      number: Number(raw.number) || 0,
      displayNumber: raw.display_number || formatTicketNumber(raw.number),
      qualifiedNumber: raw.qualified_number || '',
      owningWorkspaceId: raw.owning_workspace_id || '',
      owningWorkspaceSlug: raw.owning_workspace_slug || '',
      owningWorkspaceName: raw.owning_workspace_name || '',
      title: raw.title || '',
      description: raw.description || '',
      state: raw.state || '',
      stateLabel: raw.state_label || stateLabel(raw.state),
      stateRank: Number(raw.state_rank) || 0,
      tags: Array.isArray(raw.tags) ? raw.tags.slice() : [],
      priority: Number(raw.priority) || 0,
      dueDate: raw.due_date || null,
      referenceUrl: raw.reference_url || '',
      source: raw.source || '',
      sourceId: raw.source_id || '',
      sourceNote: raw.source_note || '',
      // Why a goal run suggested this ticket, from the ticket's record.
      suggestion: raw.suggestion
        ? {
            why: raw.suggestion.why || '',
            evidence: raw.suggestion.evidence || '',
            firstStep: raw.suggestion.first_step || '',
            detailsEdited: Boolean(raw.suggestion.details_edited)
          }
        : null,
      // Ori's own backup check, by the ticket's mark and never by its title.
      backupCheck: Boolean(raw.backup_check),
      // How a person settled that check, in the server's sentence; closed only.
      backupCheckSettled: raw.backup_check_settled?.sentence || '',
      // What this ticket does, by its record and never by its title.
      kind: raw.kind || '',
      // A move the ticket came with: what went where once it ran, and why it did
      // not if a press moved nothing.
      move: raw.move
        ? { moved: raw.move.moved || '', note: raw.move.note || '', folder: raw.move.folder || '' }
        : null,
      // A question a goal run asked: its choices, and the answer once there is one.
      question: raw.question
        ? {
            choices: Array.isArray(raw.question.choices) ? raw.question.choices.slice() : [],
            answer: raw.question.answer?.text || ''
          }
        : null,
      // Why Ori will not run this ticket's move now, as the server said it with
      // this answer; null while the move is free. The rule is the server's.
      hold: raw.hold?.held
        ? {
            sentence: raw.hold.sentence || '',
            unread: Boolean(raw.hold.unread),
            check: raw.hold.check?.id
              ? {
                  workspaceId: raw.hold.check.workspace_id || raw.owning_workspace_id || '',
                  id: raw.hold.check.id,
                  number: raw.hold.check.number || ''
                }
              : null
          }
        : null,
      // On Ori's open backup check: it is holding a ticket's move.
      holdsMoves: Boolean(raw.holds_moves),
      linkedNoteIds: Array.isArray(raw.linked_note_ids) ? raw.linked_note_ids.slice() : [],
      assignee: raw.assignee || '',
      parentTicketId: raw.parent_ticket_id || '',
      dependsOnTicketIds: Array.isArray(raw.depends_on_ticket_ids)
        ? raw.depends_on_ticket_ids.slice()
        : [],
      scheduleEnabled: Boolean(raw.schedule_enabled),
      awaitingExecutionIntent: Boolean(raw.awaiting_execution_intent),
      currentRunId: raw.current_run_id || '',
      needsAttention: Boolean(raw.needs_attention),
      stateHistory: Array.isArray(raw.state_history) ? raw.state_history.slice() : [],
      legalTransitions: Array.isArray(raw.legal_transitions) ? raw.legal_transitions.slice() : [],
      // Hierarchy is detail-only; a list response leaves these empty (FR-142).
      parent: raw.parent ? normalizeTicketSummary(raw.parent) : null,
      subtickets: Array.isArray(raw.subtickets) ? raw.subtickets.map(normalizeTicketSummary) : [],
      latestResult: raw.latest_result || '',
      archived: Boolean(raw.archived),
      startedAt: raw.started_at || null,
      completedAt: raw.completed_at || null,
      version: Number(raw.version) || 0,
      createdAt: raw.created_at || '',
      updatedAt: raw.updated_at || ''
    };
  }

  /** The compact form used for parent/subticket references. */
  function normalizeTicketSummary(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: raw.id || '',
      number: Number(raw.number) || 0,
      displayNumber: raw.display_number || formatTicketNumber(raw.number),
      title: raw.title || '',
      state: raw.state || '',
      stateLabel: raw.state_label || stateLabel(raw.state),
      owningWorkspaceId: raw.owning_workspace_id || '',
      owningWorkspaceSlug: raw.owning_workspace_slug || '',
      owningWorkspaceName: raw.owning_workspace_name || ''
    };
  }

  function normalizeTicketList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map(normalizeTicket).filter(Boolean);
  }

  /**
   * An error carrying the canonical API envelope, so callers can react to the
   * specific failure — refresh on a 409 version conflict, highlight a field
   * on a 400, offer legal destinations on a refused transition (FR-94).
   */
  class TicketApiError extends Error {
    constructor(message, { status = 0, code = '', details = null } = {}) {
      super(message);
      this.name = 'TicketApiError';
      this.status = status;
      this.code = code;
      this.details = details;
    }

    /** True when another editor changed the ticket first (FR-93). */
    get isVersionConflict() {
      return this.status === 409 && Boolean(this.details && this.details.current);
    }

    /** True when the requested state move is not legal from the current one. */
    get isIllegalTransition() {
      return this.status === 409 && Boolean(this.details && this.details.legal_transitions);
    }

    /** The field a validation error points at, or '' when unspecified. */
    get field() {
      return (this.details && this.details.field) || '';
    }

    /** The server's current copy of the record, when it sent one. */
    get currentTicket() {
      return this.details && this.details.current ? normalizeTicket(this.details.current) : null;
    }
  }

  function ticketsBasePath(studioId) {
    return `/api/workspaces/${encodeURIComponent(studioId)}/tickets`;
  }

  async function request(method, url, body) {
    const fetchImpl = window.fetch;
    const options = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    const response = await fetchImpl(url, options);
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const message =
        (payload && (payload.message || payload.error)) || `Request failed (${response.status})`;
      throw new TicketApiError(message, {
        status: response.status,
        code: (payload && payload.code) || '',
        details: (payload && payload.details) || null
      });
    }
    return payload;
  }

  // Announced after a ticket is created, moved or deleted, so a surface that
  // shows the count (the workspace header's work tile) can refresh it without
  // fetching on every render (PRD 760 FR-11). detail.studioId names the
  // workspace that owns the ticket.
  const CHANGED_EVENT = 'ori:tickets-changed';

  function announceChange(studioId) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    try {
      window.dispatchEvent(
        new CustomEvent(CHANGED_EVENT, { detail: { studioId: String(studioId || '') } })
      );
    } catch (_error) {
      // A listener's failure must never turn a saved ticket into an error.
    }
  }

  // Hands fresh counts from a list response to whoever shows them. A list that
  // could not be read hands on nulls: a listener decides what unknown means.
  function announceCounts(
    studioId,
    { counts = null, waitingSuggestions = null, answersToPlan = null, goalRunInFlight = false } = {}
  ) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    try {
      window.dispatchEvent(
        new CustomEvent('ori:ticket-counts', {
          detail: {
            studioId: String(studioId),
            counts,
            waitingSuggestions,
            answersToPlan,
            goalRunInFlight
          }
        })
      );
    } catch (_error) {
      // A listener's failure must never break the board.
    }
  }

  const api = {
    /**
     * Lists a workspace's tickets. `includeDescendants` opts into the
     * read-only roll-up; each returned ticket keeps its real owner (FR-89).
     */
    async list(studioId, options = {}) {
      const {
        states = [],
        tags = [],
        priorities = [],
        assignees = [],
        sources = [],
        owners = [],
        due = '',
        archive = '',
        search = '',
        sort = '',
        descending = false,
        limit = 0,
        includeDescendants = false,
        includeSubtickets = false
      } = options;

      // Every predicate goes to the server. Filtering in the browser would
      // mean downloading a whole descendant tree to display a few rows.
      const params = new URLSearchParams();
      const appendAll = (name, values) =>
        (values || []).filter(Boolean).forEach(value => params.append(name, String(value)));

      appendAll('state', states);
      appendAll('tag', tags);
      appendAll('priority', priorities);
      appendAll('assignee', assignees);
      appendAll('source', sources);
      appendAll('owner', owners);
      if (due) params.set('due', due);
      if (archive) params.set('archive', archive);
      if (search) params.set('search', search);
      if (sort) params.set('sort', sort);
      if (descending) params.set('desc', 'true');
      if (limit) params.set('limit', String(limit));
      if (includeDescendants) params.set('include_descendants', 'true');
      if (includeSubtickets) params.set('include_subtickets', 'true');

      const query = params.toString();
      const url = query ? `${ticketsBasePath(studioId)}?${query}` : ticketsBasePath(studioId);
      const payload = await request('GET', url);
      return {
        tickets: normalizeTicketList(payload && payload.tickets),
        count: (payload && payload.count) || 0,
        total: (payload && payload.total) || 0,
        // The workspace's own tickets by state, whatever the filters or the page
        // size (PRD 760 FR-6). Null when the server did not send one.
        counts:
          payload && payload.counts && typeof payload.counts === 'object' ? payload.counts : null,
        // The workspace's own Backlog tickets a goal run suggested, whatever the
        // filters. Null when the server did not send it.
        waitingSuggestions: Number.isInteger(payload?.waiting_suggestions)
          ? payload.waiting_suggestions
          : null,
        // The workspace's own answers that wait for a goal run, 0 while a question
        // is open, and whether a run is looking now. Null when not sent.
        answersToPlan: Number.isInteger(payload?.answers_to_plan) ? payload.answers_to_plan : null,
        goalRunInFlight: payload?.goal_run_in_flight === true,
        truncated: Boolean(payload && payload.truncated),
        partialOwners: (payload && payload.partial_owners) || [],
        includeDescendants: Boolean(payload && payload.include_descendants)
      };
    },

    /**
     * Creates a ticket. `state` is required and must be 'backlog' or 'ready'
     * — the caller makes the capture choice explicit, the server never
     * guesses one (FR-19).
     */
    async create(studioId, input) {
      if (!CAPTURE_STATES.includes(input && input.state)) {
        throw new TicketApiError('Choose whether to add this to Backlog or create it Ready', {
          status: 400,
          code: 'validation_error',
          details: { field: 'state' }
        });
      }
      const payload = await request('POST', ticketsBasePath(studioId), {
        state: input.state,
        title: input.title,
        description: input.description || '',
        tags: input.tags || [],
        priority: input.priority || 0,
        due_date: input.dueDate || null,
        reference_url: input.referenceUrl || '',
        source: input.source || '',
        source_id: input.sourceId || '',
        linked_note_ids: input.linkedNoteIds || [],
        assignee: input.assignee || '',
        start: Boolean(input.start),
        idempotency_key: input.idempotencyKey || ''
      });
      announceChange(studioId);
      const ticket = normalizeTicket(payload);
      // A start intent's outcome travels beside the ticket: a refused start is
      // a saved ticket plus a reason, never a failed create (PRD 760 FR-14).
      if (ticket && payload && payload.start) {
        ticket.start = {
          started: Boolean(payload.start.started),
          error: payload.start.error || ''
        };
      }
      return ticket;
    },

    async get(studioId, ticketId) {
      const payload = await request(
        'GET',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}`
      );
      return normalizeTicket(payload);
    },

    /**
     * Edits ticket content. State is intentionally not accepted here — use
     * transition() (FR-88). `version` enables optimistic concurrency and
     * should always be the version the user was looking at (FR-93).
     */
    async update(studioId, ticketId, changes) {
      const body = {};
      if ('title' in changes) body.title = changes.title;
      if ('description' in changes) body.description = changes.description;
      if ('tags' in changes) body.tags = changes.tags;
      if ('priority' in changes) body.priority = changes.priority;
      if ('dueDate' in changes) body.due_date = changes.dueDate;
      if ('referenceUrl' in changes) body.reference_url = changes.referenceUrl;
      if ('linkedNoteIds' in changes) body.linked_note_ids = changes.linkedNoteIds;
      if ('version' in changes) body.version = changes.version;

      const payload = await request(
        'PATCH',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}`,
        body
      );
      return normalizeTicket(payload);
    },

    /** The only way to change ticket state (FR-88). */
    async transition(
      studioId,
      ticketId,
      to,
      { reason = '', runId = '', version, noteReviewRunId, restoredNoteIds } = {}
    ) {
      const body = { to, reason, run_id: runId };
      if (noteReviewRunId) body.note_review_run_id = noteReviewRunId;
      if (noteReviewRunId && restoredNoteIds?.length) body.restored_note_ids = restoredNoteIds;
      if (typeof version === 'number' && version > 0) body.version = version;
      const payload = await request(
        'POST',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/transition`,
        body
      );
      announceChange(studioId);
      return normalizeTicket(payload);
    },

    /**
     * Start this (PRD 760 FR-27): moves a Backlog ticket to Ready, names who does
     * it, and starts one run. A refused start is a saved ticket plus a reason.
     */
    async start(studioId, ticketId, { assignee = '' } = {}) {
      const payload = await request(
        'POST',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/start`,
        { assignee }
      );
      announceChange(studioId);
      const ticket = normalizeTicket(payload);
      if (ticket && payload && payload.start) {
        ticket.start = {
          started: Boolean(payload.start.started),
          error: payload.start.error || ''
        };
      }
      return ticket;
    },

    /**
     * Closes Ori's backup check on a person's press: `own_word`, or `observed`,
     * which the server refuses unless it sees a fresh backup itself.
     */
    async settleBackupCheck(studioId, ticketId, how, { version = 0 } = {}) {
      const payload = await request(
        'POST',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/backup-check`,
        { how, version }
      );
      announceChange(studioId);
      return normalizeTicket(payload);
    },

    /**
     * Answers a goal run's question: `choice`, its place in the ticket's list, or
     * `text`, the person's own words.
     */
    async answerQuestion(studioId, ticketId, answer, { version = 0 } = {}) {
      const payload = await request(
        'POST',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/answer`,
        { ...answer, version }
      );
      announceChange(studioId);
      return normalizeTicket(payload);
    },

    /** Whether the ticket's own move can run now, checked against the disk. */
    ticketMove(studioId, ticketId) {
      return request('GET', `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/move`);
    },

    /** The workspace's Protection fact as it reads now, or null without one. */
    async protection(studioId) {
      const payload = await request(
        'GET',
        `/api/workspaces/${encodeURIComponent(studioId)}/protection`
      );
      return (payload && payload.protection) || null;
    },

    /** Who can be asked to do a ticket: the owning workspace's agents, by name. */
    async workspaceAgents(studioId) {
      const payload = await request('GET', `/api/workspaces/${encodeURIComponent(studioId)}`);
      return Array.isArray(payload && payload.agents) ? payload.agents.slice() : [];
    },

    /** The follow-up a ticket was made from (PRD 760 FR-26). */
    async followUp(id) {
      const payload = await request(
        'GET',
        `/api/personal-hq/followups/item?id=${encodeURIComponent(id)}`
      );
      return (payload && payload.followup) || null;
    },

    /** Reorders within one owner and one state; all-or-nothing (FR-91). */
    async reorder(studioId, state, orderedIds) {
      const payload = await request('POST', `${ticketsBasePath(studioId)}/reorder`, {
        state,
        ordered_ids: orderedIds
      });
      return normalizeTicketList(payload && payload.tickets);
    },

    /**
     * Every execution attempt for one ticket, newest first (FR-27, FR-33).
     *
     * Runs are attempt-level records: a retry adds one, it never rewrites the
     * one before it. This is what lets detail show the whole story rather
     * than only the latest outcome.
     */
    async runs(studioId, ticketId) {
      const url =
        `/api/workspaces/${encodeURIComponent(studioId)}/runs` +
        `?ticket_id=${encodeURIComponent(ticketId)}`;
      const payload = await request('GET', url);
      const runs = (payload && (payload.runs || (payload.data && payload.data.runs))) || [];
      return runs
        .map(run => ({
          id: run.id || '',
          status: run.status || '',
          startedAt: run.started_at || run.created_at || '',
          finishedAt: run.finished_at || run.completed_at || '',
          error: run.error || ''
        }))
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    },

    /**
     * The Notes this ticket references (FR-69).
     *
     * A ticket REFERENCES notes; it does not contain them. Only identity comes
     * back — never note bodies — so note content cannot leak into ticket
     * surfaces by accident (FR-79).
     */
    async linkedNotes(studioId, ticketId) {
      const payload = await request(
        'GET',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/notes`
      );
      return ((payload && payload.notes) || []).map(note => ({
        id: note.id || '',
        title: note.title || '',
        workspaceId: note.workspace_id || '',
        workspaceSlug: note.workspace_slug || ''
      }));
    },

    /**
     * The workspace's notes, for the link picker (FR-17).
     *
     * Scoped to ONE workspace because a ticket may only link notes from its
     * own — there is deliberately no cross-workspace note search here.
     */
    async workspaceNotes(studioId) {
      const payload = await request('GET', `/api/workspaces/${encodeURIComponent(studioId)}/notes`);
      const notes = (payload && (payload.notes || payload.data || payload)) || [];
      if (!Array.isArray(notes)) return [];
      return notes
        .map(note => ({ id: note.id || '', title: note.name || note.title || '' }))
        .filter(note => note.id);
    },

    /** Attaches a note. Idempotent, so a double-click is harmless (FR-77). */
    async linkNote(studioId, ticketId, noteId, version) {
      const payload = await request(
        'POST',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/notes`,
        { note_id: noteId, version }
      );
      return normalizeTicket(payload);
    },

    /**
     * Detaches a note. This removes the REFERENCE and nothing else — the note
     * itself is never modified or deleted (FR-18).
     */
    async unlinkNote(studioId, ticketId, noteId, version) {
      const payload = await request(
        'DELETE',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}/notes`,
        { note_id: noteId, version }
      );
      return normalizeTicket(payload);
    },

    /**
     * The tickets referencing a note — the reverse direction of the same
     * relationship (FR-75, FR-78). Summaries only: the note surface displays
     * and navigates to tickets, it never mutates them.
     */
    async ticketsForNote(studioId, noteId) {
      const url =
        `/api/workspaces/${encodeURIComponent(studioId)}/notes/` +
        `${encodeURIComponent(noteId)}/tickets`;
      const payload = await request('GET', url);
      return ((payload && payload.tickets) || []).map(normalizeTicketSummary).filter(Boolean);
    },

    /**
     * Creates a ticket seeded from a note (FR-73 to FR-76).
     *
     * `input` carries the REVIEWED values — the user edits the prefill before
     * anything is created, so this is a decision rather than an automatic
     * conversion. The note is preserved untouched, and the copy is one-time:
     * nothing here establishes ongoing synchronization.
     */
    async createFromNote(studioId, noteId, input) {
      if (!CAPTURE_STATES.includes(input && input.state)) {
        throw new TicketApiError('Choose whether to add this to Backlog or create it Ready', {
          status: 400,
          code: 'validation_error',
          details: { field: 'state' }
        });
      }
      const url =
        `/api/workspaces/${encodeURIComponent(studioId)}/notes/` +
        `${encodeURIComponent(noteId)}/tickets`;
      const payload = await request('POST', url, {
        state: input.state,
        title: input.title,
        description: input.description || '',
        tags: input.tags || [],
        priority: input.priority || 0,
        due_date: input.dueDate || null,
        reference_url: input.referenceUrl || ''
      });
      announceChange(studioId);
      return normalizeTicket(payload);
    },

    async remove(studioId, ticketId, version) {
      const suffix = typeof version === 'number' && version > 0 ? `?version=${version}` : '';
      await request(
        'DELETE',
        `${ticketsBasePath(studioId)}/${encodeURIComponent(ticketId)}${suffix}`
      );
      announceChange(studioId);
      return true;
    }
  };

  /**
   * True when the ticket may legally move to `state` right now. Callers use
   * this to render only legal actions instead of offering a move the server
   * will refuse (FR-70).
   */
  function canTransitionTo(ticket, state) {
    return Boolean(
      ticket && Array.isArray(ticket.legalTransitions) && ticket.legalTransitions.includes(state)
    );
  }

  /**
   * The legal destinations for a ticket, as {id, label} pairs ready for a
   * menu. Backlog promotion is labeled explicitly rather than as a bare state
   * name, because "Ready" alone does not read as a commitment (FR-51).
   */
  /**
   * Labels a transition by the INTENT it expresses, not by its destination
   * state. "Promote to Ready" and "Reopen" are the same `ready` transition,
   * but they mean different things to the person clicking, and a bare "Move to
   * Ready" would hide that difference (FR-51, FR-70).
   */
  function transitionLabel(fromState, toState) {
    const key = `${fromState}->${toState}`;
    const labels = {
      'backlog->ready': 'Promote to Ready',
      'backlog->cancelled': 'Cancel',
      'ready->backlog': 'Return to Backlog',
      'ready->in_progress': 'Mark in progress',
      'ready->cancelled': 'Cancel',
      'in_progress->ready': 'Stop work',
      'in_progress->review': 'Send for review',
      'in_progress->cancelled': 'Cancel',
      'review->in_progress': 'Request changes',
      'review->done': 'Mark done',
      'review->cancelled': 'Cancel',
      'done->ready': 'Reopen',
      'cancelled->ready': 'Reopen'
    };
    return labels[key] || `Move to ${stateLabel(toState)}`;
  }

  /** A due instant as the person's own calendar day, for a date input. */
  function localDay(value) {
    const at = value ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  }

  /** Start this is offered on open work nobody has picked up (PRD 760 FR-27). */
  function canStartThis(ticket) {
    if (!ticket || ticket.archived || ticket.backupCheck || ticket.kind === 'move') return false;
    if (ticket.question) return false;
    return ticket.state === 'backlog' || ticket.state === 'ready';
  }

  /** Where a ticket came from, in words. Older sources read as they are stored. */
  function ticketSourceLabel(source) {
    if (source === 'followup') return 'A follow-up';
    if (source === 'note_item') return 'Your notes';
    return source || '';
  }

  /** The detail's Source: Ori for its own check, the goal run for a manager's idea. */
  function ticketAuthorLabel(ticket) {
    if (ticket.backupCheck) return 'Ori';
    return ticket.suggestion ? 'Goal run' : ticketSourceLabel(ticket.source);
  }

  /** A follow-up's standing, beside the ticket it led to. */
  function followUpStandingLabel(status) {
    const labels = {
      candidate: 'not confirmed yet',
      active: 'open',
      reopened: 'open',
      snoozed: 'snoozed',
      completed: 'done',
      dismissed: 'dismissed'
    };
    return labels[status] || '';
  }

  function transitionOptions(ticket) {
    if (!ticket || !Array.isArray(ticket.legalTransitions)) return [];
    return ticket.legalTransitions.map(id => ({
      id,
      label: transitionLabel(ticket.state, id)
    }));
  }

  // --- Ori's backup check -------------------------------------------------
  //
  // A person settles this ticket; no agent runs it. So while it is open it
  // detail offers its own buttons, and Cancel is the only ordinary move there.
  // On the board it moves like any other card.

  function isOpenBackupCheck(ticket) {
    return Boolean(ticket && ticket.backupCheck && !['done', 'cancelled'].includes(ticket.state));
  }

  // --- A ticket that came with a move ---------------------------------------
  //
  // No agent runs it either. Its move is reviewed and pressed in Files, so until
  // it has run the detail offers that and Cancel.

  /** What each kind of ticket does, in the words a person reads. */
  const KIND_SENTENCES = {
    backup_check: 'No agent runs this. Ori checks it itself.',
    move: 'Moves things on disk, in Files, with Undo.',
    list: 'Changes lists only. Nothing on disk moves.'
  };

  function ticketKindSentence(ticket) {
    return (ticket && KIND_SENTENCES[ticket.kind]) || '';
  }

  function isUnmovedMove(ticket) {
    return Boolean(
      ticket &&
      ticket.kind === 'move' &&
      !ticket.move?.moved &&
      !['done', 'cancelled'].includes(ticket.state)
    );
  }

  // --- A question a goal run asked ------------------------------------------
  //
  // The person answers it, in one press or one line, and no agent runs it. While it
  // is open the detail offers its answers and Cancel. On the board it is an
  // ordinary card.

  function isOpenQuestion(ticket) {
    return Boolean(ticket?.question && !['done', 'cancelled'].includes(ticket.state));
  }

  /** What a closed question says where its answers were. */
  function questionOutcomeText(ticket) {
    if (!ticket?.question || isOpenQuestion(ticket)) return '';
    return ticket.question.answer
      ? `You answered “${ticket.question.answer}”.`
      : 'No answer was given. Reopen it to answer.';
  }

  /**
   * The ordinary moves the detail offers. An open check, an open question and a
   * move that has not run offer only Cancel. A move that ran has nothing to send back to an agent:
   * Undo in Files is what takes it back.
   */
  function detailTransitionOptions(ticket) {
    const options = transitionOptions(ticket);
    if (isOpenBackupCheck(ticket) || isUnmovedMove(ticket) || isOpenQuestion(ticket))
      return options.filter(option => option.id === 'cancelled');
    if (ticket?.kind === 'move' && ticket.state === 'review')
      return options.filter(option => option.id !== 'in_progress');
    return options;
  }

  // --- A held move ----------------------------------------------------------
  //
  // While the backup check is not settled the server runs no ticket's move. It
  // says so on each ticket it holds; the page only words what it said.

  /**
   * The open check a hold leads to, under the number the list shows for it.
   * `listed` are the tickets on the page. '' when no check is open.
   */
  function holdCheckNumber(hold, listed = []) {
    const check = hold?.check;
    if (!check) return '';
    const shown = listed.find(
      ticket => ticket.id === check.id && ticket.owningWorkspaceId === check.workspaceId
    );
    return shown?.displayNumber || check.number || '';
  }

  /** The tag beside a held ticket's state; '' for a ticket that is not held. */
  function holdTagText(ticket, listed = []) {
    if (!ticket?.hold) return '';
    const number = holdCheckNumber(ticket.hold, listed);
    return number ? `Held until ${number} is settled` : 'Held until Ori sees a fresh backup';
  }

  /** What follows "Held." and the Protection sentence in a held ticket's detail. */
  function holdNoteText(ticket, listed = []) {
    const number = holdCheckNumber(ticket?.hold, listed);
    if (number) return `Ori will not move anything until ${number} is settled.`;
    const until = 'Ori will not move anything until it sees a fresh backup.';
    // No goal run offers the check while Ori cannot read the folder's protection.
    return ticket?.hold?.unread
      ? until
      : `${until} The next goal run offers the backup check again.`;
  }

  /** Whether two answers say the same about a ticket's hold. */
  function sameHold(a, b) {
    const says = ticket => JSON.stringify([ticket?.hold || null, Boolean(ticket?.holdsMoves)]);
    return says(a) === says(b);
  }

  /** What a fresh backup reads as, by the evidence's own day; '' without one. */
  function backupCoveredText(fact) {
    if (!fact || fact.fresh !== true) return '';
    const at = new Date(fact.observed_at || '');
    if (Number.isNaN(at.getTime())) return '';
    return `evidence observed ${at.toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  }

  /** The fact's own link, only when it stays inside Ori. */
  function backupProtectionRoute(fact) {
    const route = String((fact && fact.route) || '');
    return /^\/(?![/\\])[^\\]*$/.test(route) ? route : '';
  }

  // --- Tickets destination view ------------------------------------------
  //
  // The canonical Tickets surface. It renders only server-returned records:
  // there is no local ticket cache that could survive a failed write and no
  // placeholder data, so anything on screen is something the server actually
  // persisted.

  // How long a reload leaves an action's own message in place.
  const OUTCOME_HOLD_MS = 6000;

  const view = {
    outcomeAt: 0,
    detailOutcome: null,
    // The Protection fact last read for the backup check shown in the detail.
    backupFact: null,
    // What the server said of the selected ticket's move: { ticketId, check }.
    moveCheck: null,
    backupFactBusy: false,
    holdsBusy: false,
    holdShownBusy: false,
    elements: {},
    tickets: [],
    selectedTicketId: '',
    initialized: false,
    workspaceId: '',
    readGeneration: 0,
    selectionGeneration: 0,
    presentationGeneration: 0,
    pendingTicketId: '',
    // Board vs List. Both render the same loaded tickets, so switching views
    // never re-queries and never shows different data (FR-58).
    boardMode: false,
    // The in-flight drag's complete prior position, for exact rollback.
    drag: null,
    // The active query. Held here rather than read out of the DOM at request
    // time so a filter can be changed programmatically (deep link, realtime
    // refresh) without depending on a control existing.
    filters: {
      states: [],
      search: '',
      sort: '',
      descending: false,
      archive: '',
      includeDescendants: false
    },
    lastPage: null
  };

  function el(id) {
    return typeof document === 'undefined' ? null : document.getElementById(id);
  }

  /**
   * The workspace UUID whose tickets are on screen. The browser route segment
   * is a slug, so page-provided identity must win before any legacy fallback.
   */
  function currentStudioId() {
    const resolved =
      (typeof window !== 'undefined' && window.currentWorkspaceId) ||
      (typeof document !== 'undefined' && document.body?.dataset?.workspaceId) ||
      '';
    if (resolved) return String(resolved);
    const detail = typeof window !== 'undefined' ? window.workspaceDetail : null;
    if (detail && detail.workspaceId) return detail.workspaceId;
    const state = window.WorkspaceHubState && window.WorkspaceHubState.getState();
    return (state && state.selectedId) || '';
  }

  function setStatus(message, tone = 'info') {
    const node = view.elements.status;
    if (!node) return;
    // textContent, never innerHTML: server messages can quote user input, and
    // the existing escaping boundary must hold here too (FR-104).
    node.textContent = message || '';
    node.dataset.tone = message ? tone : '';
    node.hidden = !message;
  }

  function buildStateChip(ticket) {
    const meta = stateMeta(ticket.state);
    const chip = document.createElement('span');
    chip.className = `ticket-state-chip modern-badge ticket-state-${meta.id}`;
    chip.dataset.tone = meta.tone;
    // The label is real text, not a color swatch, so state survives
    // greyscale, high-contrast mode, and screen readers (FR-131).
    chip.textContent = meta.label;
    return chip;
  }

  function buildTicketCard(ticket) {
    const card = document.createElement('li');
    card.className = 'ticket-card';
    card.dataset.ticketId = ticket.id;
    card.dataset.owningWorkspaceId = ticket.owningWorkspaceId;
    card.dataset.state = ticket.state;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ticket-card-open ui-section ui-card-link';
    const held = holdTagText(ticket, view.tickets);
    button.setAttribute(
      'aria-label',
      `Open ticket ${ticket.displayNumber || ticket.id}: ${ticket.title} (${ticket.stateLabel}${held ? `, ${held}` : ''})`
    );

    const header = document.createElement('span');
    header.className = 'ticket-card-header';

    const number = document.createElement('span');
    number.className = 'ticket-card-number';
    number.textContent = ticket.displayNumber || '';
    header.appendChild(number);
    header.appendChild(buildStateChip(ticket));
    if (held) {
      // Words, not a color: why this ticket's move waits, beside its state.
      const tag = document.createElement('span');
      tag.className = 'ticket-card-held';
      tag.textContent = held;
      header.appendChild(tag);
    }

    // Owner badge: a rolled-up ticket must say who owns it, because that is
    // the workspace any mutation has to be addressed to (FR-11, FR-59).
    if (view.filters.includeDescendants && ticket.owningWorkspaceName) {
      const owner = document.createElement('span');
      owner.className = 'ticket-card-owner';
      owner.textContent = ticket.owningWorkspaceName;
      header.appendChild(owner);
    }

    const title = document.createElement('span');
    title.className = 'ticket-card-title';
    title.textContent = ticket.title;

    button.appendChild(header);
    button.appendChild(title);

    const meta = document.createElement('span');
    meta.className = 'ticket-card-meta';

    // Every cue below is text, not color. Priority, overdue, and needs-
    // attention all have to survive greyscale and a screen reader (FR-131).
    if (ticket.priority) {
      const priority = document.createElement('span');
      priority.className = 'ticket-card-priority';
      priority.dataset.priority = String(ticket.priority);
      priority.textContent = `P${ticket.priority}`;
      meta.appendChild(priority);
    }
    if (ticket.dueDate) {
      const due = document.createElement('span');
      const overdue = isOverdue(ticket);
      due.className = 'ticket-card-due';
      if (overdue) due.dataset.overdue = 'true';
      due.textContent = overdue
        ? `Overdue ${formatDate(ticket.dueDate)}`
        : `Due ${formatDate(ticket.dueDate)}`;
      meta.appendChild(due);
    }
    if (ticket.needsAttention) {
      const attention = document.createElement('span');
      attention.className = 'ticket-card-attention';
      attention.textContent = 'Needs attention';
      meta.appendChild(attention);
    }
    if (ticket.archived) {
      const archived = document.createElement('span');
      archived.className = 'ticket-card-archived';
      archived.textContent = 'Archived';
      meta.appendChild(archived);
    }
    if (ticket.tags.length) {
      const tags = document.createElement('span');
      tags.className = 'ticket-card-tags';
      tags.textContent = ticket.tags.join(', ');
      meta.appendChild(tags);
    }
    if (meta.childNodes.length) button.appendChild(meta);

    button.addEventListener('click', () => {
      void openDetail(ticket.owningWorkspaceId, ticket.id);
    });
    card.appendChild(button);
    return card;
  }

  /** Whether an open ticket's due date has passed. Closed work is never late. */
  function isOverdue(ticket) {
    if (!ticket.dueDate || ticket.state === 'done' || ticket.state === 'cancelled') return false;
    const due = new Date(ticket.dueDate);
    if (Number.isNaN(due.getTime())) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return due < today;
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString();
  }

  function renderList() {
    const list = view.elements.list;
    const empty = view.elements.empty;
    if (!list) return;

    list.replaceChildren();
    if (!view.lastPage) {
      if (empty) empty.hidden = true;
      updateCount();
      return;
    }
    if (!view.tickets.length) {
      if (empty) {
        empty.hidden = false;
        // The empty state has to distinguish "nothing here" from "nothing
        // matched", or a user hunting a filtered-out ticket concludes it was
        // deleted (FR-133).
        empty.textContent = hasActiveFilters()
          ? 'No tickets match these filters. Clear them to see everything.'
          : 'No tickets yet. Create one above to get started.';
      }
      updateCount();
      return;
    }
    if (empty) empty.hidden = true;

    view.tickets.forEach(ticket => list.appendChild(buildTicketCard(ticket)));
    updateCount();
  }

  // --- Ticket Board -------------------------------------------------------
  //
  // The Board is a second presentation of the SAME data the List renders, from
  // the same client call — not a second data path (FR-62 to FR-64). That is
  // what makes counts, filters, owners, and refreshed records incapable of
  // diverging between the two views.
  //
  // Columns are fixed and derived from canonical Ticket state (FR-43, FR-44).
  // There is deliberately no column editor: a user-defined column would be a
  // second lifecycle vocabulary, which is exactly what this feature removes.
  // Existing custom board configuration is left untouched on the workspace for
  // migration diagnostics and rollback (FR-52 to FR-55).

  /** The five active Board columns. Cancelled is excluded by default (FR-45). */
  const BOARD_COLUMNS = TICKET_STATES.filter(state => state.activeColumn);

  function renderBoard() {
    const board = view.elements.board;
    if (!board) return;

    board.replaceChildren();
    if (!view.lastPage) {
      updateCount();
      return;
    }
    const byState = new Map(BOARD_COLUMNS.map(column => [column.id, []]));
    // Cancelled tickets have no default column; they stay reachable through
    // the List's state filter rather than being silently dropped from view.
    view.tickets.forEach(ticket => {
      const bucket = byState.get(ticket.state);
      if (bucket) bucket.push(ticket);
    });

    BOARD_COLUMNS.forEach(column => {
      board.appendChild(buildBoardColumn(column, byState.get(column.id) || []));
    });
    updateCount();
  }

  function buildBoardColumn(column, tickets) {
    const el = document.createElement('section');
    el.className = 'ticket-board-column ui-section';
    el.dataset.state = column.id;

    const header = document.createElement('header');
    header.className = 'ticket-board-column-header';

    const name = document.createElement('h4');
    name.className = 'ticket-board-column-title';
    name.id = `ticket-board-column-${column.id}`;
    name.textContent = column.label;

    const count = document.createElement('span');
    count.className = 'ticket-board-column-count';
    count.textContent = String(tickets.length);

    header.appendChild(name);
    header.appendChild(count);
    el.appendChild(header);

    const body = document.createElement('ul');
    body.className = 'ticket-board-column-body';
    body.dataset.state = column.id;
    // The column is a labelled list so a screen reader reads its programmatic
    // name and item count, not just a stack of cards (FR-128).
    body.setAttribute('aria-labelledby', name.id);
    body.setAttribute('aria-label', `${column.label}, ${tickets.length} tickets`);

    tickets.forEach(ticket => body.appendChild(buildBoardCard(ticket)));
    wireColumnDropTarget(body, column.id);
    el.appendChild(body);
    return el;
  }

  function buildBoardCard(ticket) {
    const card = buildTicketCard(ticket);
    card.classList.add('ticket-board-card');

    // A rolled-up ticket is owned elsewhere. Dragging it inside this board
    // would imply the parent can reorder another workspace's rank space, which
    // it cannot — so the gesture is disabled and the card says why (FR-91).
    const foreign =
      view.filters.includeDescendants && ticket.owningWorkspaceId !== currentStudioId();
    card.draggable = !foreign;
    if (foreign) {
      card.dataset.foreignOwner = 'true';
      card.title = `Owned by ${ticket.owningWorkspaceName}. Open it there to move it.`;
    }

    card.addEventListener('dragstart', event => {
      if (foreign) {
        event.preventDefault();
        setStatus(
          `${ticket.displayNumber} is owned by ${ticket.owningWorkspaceName}. Open that workspace to move it.`,
          'error'
        );
        return;
      }
      // A complete prior-position snapshot, so a rejected move can be undone
      // exactly rather than approximately (FR-49).
      view.drag = {
        ticket,
        fromState: ticket.state,
        fromColumn: card.parentElement,
        nextSibling: card.nextElementSibling
      };
      card.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', ticket.id);
      }
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('is-dragging');
      clearDropHints();
    });

    card.appendChild(buildMoveMenu(ticket));
    return card;
  }

  /**
   * A keyboard-operable menu offering exactly the moves a drag could make
   * (FR-50). Drag and drop cannot be the only way to change state.
   */
  function buildMoveMenu(ticket) {
    const options = transitionOptions(ticket).filter(option =>
      BOARD_COLUMNS.some(column => column.id === option.id)
    );
    const wrap = document.createElement('div');
    wrap.className = 'ticket-card-move';
    if (!options.length) return wrap;

    const label = document.createElement('label');
    label.className = 'ticket-card-move-label';
    label.textContent = 'Move';
    const select = document.createElement('select');
    select.className = 'ticket-card-move-select form-select form-select-sm';
    select.setAttribute(
      'aria-label',
      `Move ticket ${ticket.displayNumber} ${ticket.title} from ${ticket.stateLabel}`
    );

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Move to…';
    select.appendChild(placeholder);

    // Only legal destinations appear. An illegal one is never rendered
    // disabled-but-visible, because an option a user cannot pick is noise.
    options.forEach(option => {
      const el = document.createElement('option');
      el.value = option.id;
      el.textContent = option.label;
      select.appendChild(el);
    });

    select.addEventListener('change', () => {
      const to = select.value;
      select.value = '';
      if (to) void applyTransition(ticket, to);
    });
    select.addEventListener('click', event => event.stopPropagation());

    label.appendChild(select);
    wrap.appendChild(label);
    return wrap;
  }

  function clearDropHints() {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll(
        '.ticket-board-column-body.is-drop-target, .ticket-board-column-body.is-drop-blocked'
      )
      .forEach(el => el.classList.remove('is-drop-target', 'is-drop-blocked'));
  }

  function wireColumnDropTarget(body, state) {
    body.addEventListener('dragover', event => {
      const drag = view.drag;
      if (!drag) return;
      const legal = drag.fromState === state || canTransitionTo(drag.ticket, state);
      // Legality is previewed from the server's own legal_transitions, so the
      // hint cannot promise a move the server will refuse.
      body.classList.toggle('is-drop-target', legal);
      body.classList.toggle('is-drop-blocked', !legal);
      if (legal) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      }
    });

    body.addEventListener('dragleave', () => {
      body.classList.remove('is-drop-target', 'is-drop-blocked');
    });

    body.addEventListener('drop', event => {
      event.preventDefault();
      clearDropHints();
      const drag = view.drag;
      view.drag = null;
      if (!drag || drag.fromState === state) return;
      void applyTransition(drag.ticket, state, drag);
    });
  }

  /** Puts a card back exactly where it started after a refused move (FR-49). */
  function restoreDragPosition(drag) {
    if (!drag || !drag.fromColumn) return;
    const card = view.elements.board
      ? view.elements.board.querySelector(`[data-ticket-id="${cssEscape(drag.ticket.id)}"]`)
      : null;
    if (!card) return;
    drag.fromColumn.insertBefore(card, drag.nextSibling || null);
  }

  /** Switches between List and Board. Both render the same loaded tickets. */
  function setBoardMode(enabled) {
    view.boardMode = Boolean(enabled);
    const { list, empty, board, listBtn, boardBtn } = view.elements;
    if (list) list.hidden = view.boardMode;
    if (empty && view.boardMode) empty.hidden = true;
    if (board) board.hidden = !view.boardMode;

    [
      [listBtn, !view.boardMode],
      [boardBtn, view.boardMode]
    ].forEach(([button, active]) => {
      if (!button) return;
      button.classList.toggle('is-active', active);
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    render();
  }

  /** Paints whichever view is active from the already-loaded tickets. */
  function render() {
    const root = view.boardMode ? view.elements.board : view.elements.list;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const focused =
      active?.matches?.('.ticket-card-open') && root?.contains?.(active)
        ? active.closest('[data-ticket-id]')?.dataset.ticketId
        : '';
    if (view.boardMode) renderBoard();
    else renderList();
    // A background read can repaint between Tab and Enter. Retain the exact
    // ticket, without choosing another row or stealing focus from an editor.
    if (focused)
      root
        .querySelector(`[data-ticket-id="${cssEscape(focused)}"] .ticket-card-open`)
        ?.focus({ preventScroll: true });
  }

  function hasActiveFilters() {
    const f = view.filters;
    return Boolean(f.states.length || f.search || f.archive || f.includeDescendants);
  }

  /**
   * Paints the count, and says so when the server truncated the page or could
   * not read part of a roll-up — presenting a partial list as complete is how
   * a user concludes their work vanished.
   */
  function updateCount() {
    const node = view.elements.count;
    if (!node) return;
    if (!view.lastPage) {
      node.textContent = '—';
      return;
    }
    const shown = view.tickets.length;
    const page = view.lastPage;
    let label = shown === 1 ? '1 ticket' : `${shown} tickets`;
    if (page && page.truncated) label = `${shown} of ${page.total} tickets`;
    if (page && page.partialOwners && page.partialOwners.length) {
      label += ` · ${page.partialOwners.length} workspace(s) unavailable`;
    }
    node.textContent = label;
  }

  /** Loads the selected workspace's tickets from the server. */
  async function load() {
    const studioId = synchronizeWorkspace();
    if (!studioId) {
      view.tickets = [];
      view.lastPage = null;
      render();
      setStatus('Select a workspace to see its tickets.');
      return;
    }

    const generation = ++view.readGeneration;
    const current = () => generation === view.readGeneration && studioId === currentStudioId();
    // A reload follows every change, so it must not wipe what that change said.
    const holdOutcome = Date.now() - view.outcomeAt < OUTCOME_HOLD_MS;
    if (!holdOutcome) setStatus('Loading tickets…');
    try {
      const result = await api.list(studioId, {
        states: view.filters.states,
        search: view.filters.search,
        sort: view.filters.sort,
        descending: view.filters.descending,
        archive: view.filters.archive,
        includeDescendants: view.filters.includeDescendants
      });
      if (!current()) return;
      view.tickets = result.tickets;
      view.lastPage = result;
      announceCounts(studioId, result);
      render();
      if (!holdOutcome) setStatus('');
      void followSelectedTicket(result.tickets);
    } catch (error) {
      if (!current()) return;
      view.tickets = [];
      view.lastPage = null;
      announceCounts(studioId);
      render();
      setStatus(`Could not load tickets: ${error.message}`, 'error');
    }
  }

  /**
   * Keeps open detail in step with the list: a run moves a ticket after Start this
   * answered, and buttons for a state it has left would only be refused. It leaves
   * alone a detail the person is typing in or choosing from.
   */
  async function followSelectedTicket(tickets) {
    const shown = view.selectedTicket;
    if (!shown || shown.id !== view.selectedTicketId) return;
    const listed = tickets.find(ticket => ticket.id === shown.id);
    // A hold comes and goes with the check and the evidence, not with the ticket.
    const unchanged =
      listed &&
      listed.version === shown.version &&
      listed.state === shown.state &&
      sameHold(listed, shown);
    if (!listed || unchanged) return;
    if (detailHasDraft()) return;
    let fresh;
    try {
      fresh = await api.get(shown.owningWorkspaceId, shown.id);
    } catch {
      return;
    }
    if (isUnmovedMove(fresh)) await readMoveCheck(fresh);
    if (view.selectedTicketId !== fresh.id) return;
    renderDetailKeepingFocus(fresh);
  }

  /** Whether the person is in the middle of something a redraw would throw away. */
  function detailHasDraft() {
    const body = view.elements.detailBody;
    return Boolean(
      body?.querySelector('details[open], .ticket-start-chooser') ||
      body?.querySelector('[data-own-answer]')?.value
    );
  }

  /** Redraws the detail; a person who was in it is left in it. */
  function renderDetailKeepingFocus(ticket) {
    const body = view.elements.detailBody;
    const hadFocus = Boolean(body && body.contains(document.activeElement));
    renderDetail(ticket);
    if (hadFocus) focusDetailActions();
  }

  /** Opens the server-backed detail view for one ticket. */
  async function openDetail(owningWorkspaceId, ticketId, { notify = true } = {}) {
    const detail = view.elements.detail;
    if (!detail) return;
    const studioId = synchronizeWorkspace();
    const generation = ++view.selectionGeneration;
    const current = () =>
      generation === view.selectionGeneration &&
      studioId === currentStudioId() &&
      view.selectedTicketId === ticketId;
    if (view.selectedTicketId !== ticketId) view.detailOutcome = null;
    view.selectedTicketId = ticketId;
    if (notify) presentationChanged();
    detail.hidden = false;
    if (view.elements.detailBody) {
      view.elements.detailBody.replaceChildren();
    }
    if (view.elements.detailTitle) {
      view.elements.detailTitle.textContent = 'Loading ticket…';
    }

    try {
      // Always re-fetch rather than reusing the list copy: detail is where a
      // user acts on a ticket, so it must show the server's current record
      // and current version, not a snapshot that may already be stale.
      const ticket = await api.get(owningWorkspaceId, ticketId);
      if (!current()) return;
      // The check's buttons depend on what Ori sees now, so that is read before
      // they are shown: they must not change under a person's finger.
      if (isOpenBackupCheck(ticket)) {
        view.backupFact = await readBackupFact(ticket);
        if (!current()) return;
      }
      if (isUnmovedMove(ticket)) {
        await readMoveCheck(ticket);
        if (!current()) return;
        // Reading it can finish a move Ori was stopped in: show what it says now.
        if (!moveCheckFor(ticket)?.runnable && !moveCheckFor(ticket)?.reason) {
          const settled = await api.get(owningWorkspaceId, ticketId);
          if (!current()) return;
          renderDetail(settled);
          return;
        }
      }
      renderDetail(ticket);
    } catch (error) {
      if (!current()) return;
      if (view.elements.detailTitle) {
        view.elements.detailTitle.textContent = 'Could not load ticket';
      }
      setStatus(`Could not load ticket: ${error.message}`, 'error');
    }
  }

  /**
   * The link back to the assistant conversation a saved draft came from, or ''
   * for any other Ticket. The link carries only the Ticket's stable ID; the
   * server decides whether that conversation can still be opened.
   */
  function assistantDraftResumeHref(ticket) {
    if (!ticket || ticket.source !== 'assistant') return '';
    if (!String(ticket.sourceId || '').startsWith('assistant-draft:')) return '';
    return '/?assistant_draft=' + encodeURIComponent(ticket.id);
  }

  /**
   * The lines that stand in for a suggested ticket's details while those are
   * still the text Ori wrote; none at all when the run gave no reason. null for
   * every other ticket, and once a person edits the details: those show then.
   */
  function suggestionReasons(ticket) {
    const { suggestion } = ticket;
    if (!suggestion || suggestion.detailsEdited) return null;
    // While Ori sees a fresh backup, the open check quotes it, not the reason it
    // was written for.
    const fact = isOpenBackupCheck(ticket) ? backupFactFor(ticket) : null;
    const now = backupCoveredText(fact) ? fact.sentence : '';
    return [
      ['Why', suggestion.why],
      ['Evidence', now || suggestion.evidence],
      ['First step', suggestion.firstStep]
    ].filter(([, value]) => value);
  }

  function appendDetailRow(parent, label, value) {
    if (!value) return;
    const row = document.createElement('div');
    row.className = 'ticket-detail-row';

    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.textContent = value;

    row.appendChild(term);
    row.appendChild(description);
    parent.appendChild(row);
  }

  function appendSectionTitle(parent, text) {
    const title = document.createElement('h4');
    title.className = 'ticket-detail-section-title';
    title.textContent = text;
    parent.appendChild(title);
    return title;
  }

  /**
   * Ticket detail in three sections: Work (what is being asked for),
   * Execution (how it would run), and History (what has happened). Keeping
   * them separate is what stops a Run outcome from reading as the Ticket's
   * own state (FR-69, FR-70).
   */
  /**
   * Turns the edit form's values into an update. Give work asks only for what,
   * details, who and due, so everything else a ticket can carry is set here (PRD
   * 760 FR-17). The version comes along so a stale edit is refused, not applied.
   */
  function ticketEditChanges(values, ticket) {
    const due = String(values.due || '').trim();
    return {
      title: String(values.title || '').trim(),
      description: String(values.description || ''),
      priority: Number(values.priority) || 0,
      tags: String(values.tags || '')
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean),
      // The end of that day where the person is (see give-work.js dueDateISO).
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? new Date(`${due}T23:59:59`).toISOString() : null,
      referenceUrl: String(values.reference || '').trim(),
      version: ticket.version
    };
  }

  function buildEditField(form, label, control) {
    const wrapper = document.createElement('label');
    wrapper.className = 'ticket-detail-edit-field';
    const text = document.createElement('span');
    text.textContent = label;
    wrapper.append(text, control);
    form.appendChild(wrapper);
  }

  /** A closed disclosure holding the ticket's editable fields. */
  function buildEditDisclosure(ticket) {
    const disclosure = document.createElement('details');
    disclosure.className = 'ticket-detail-edit';
    const summary = document.createElement('summary');
    summary.textContent = 'Edit';
    disclosure.appendChild(summary);

    const form = document.createElement('form');
    const input = (name, type, value) => {
      const element = document.createElement('input');
      element.className = 'form-control form-control-sm';
      element.name = name;
      element.type = type;
      element.value = value || '';
      return element;
    };
    const title = input('title', 'text', ticket.title);
    title.required = true;
    title.maxLength = 300;
    buildEditField(form, 'Title', title);

    const description = document.createElement('textarea');
    description.className = 'form-control form-control-sm';
    description.name = 'description';
    description.rows = 3;
    description.value = ticket.description || '';
    buildEditField(form, 'Details', description);

    const priority = document.createElement('select');
    priority.className = 'form-select form-select-sm';
    priority.name = 'priority';
    [1, 2, 3, 4, 5].forEach(level => {
      const option = document.createElement('option');
      option.value = String(level);
      option.textContent = `P${level}`;
      option.selected = level === (ticket.priority || 3);
      priority.appendChild(option);
    });
    buildEditField(form, 'Priority', priority);

    buildEditField(form, 'Tags (comma separated)', input('tags', 'text', ticket.tags.join(', ')));
    buildEditField(form, 'Due', input('due', 'date', localDay(ticket.dueDate)));
    buildEditField(form, 'Reference', input('reference', 'url', ticket.referenceUrl));

    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'modern-btn modern-btn-primary modern-btn-sm';
    save.textContent = 'Save';
    form.appendChild(save);

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const owner = ticket.owningWorkspaceId || currentStudioId();
      save.disabled = true;
      try {
        await api.update(
          owner,
          ticket.id,
          ticketEditChanges(
            {
              title: title.value,
              description: description.value,
              priority: priority.value,
              tags: form.elements.tags.value,
              due: form.elements.due.value,
              reference: form.elements.reference.value
            },
            ticket
          )
        );
        setStatus('Saved.', 'success');
      } catch (error) {
        setStatus(error.message, 'error');
        if (!error.isVersionConflict) return;
      } finally {
        save.disabled = false;
      }
      await openDetail(owner, ticket.id);
      await load();
    });
    disclosure.appendChild(form);
    return disclosure;
  }

  function renderDetail(ticket) {
    view.selectedTicket = ticket;
    if (view.elements.detailTitle) {
      const number = ticket.displayNumber ? `${ticket.displayNumber} ` : '';
      view.elements.detailTitle.textContent = `${number}${ticket.title}`;
    }

    const body = view.elements.detailBody;
    if (!body) return;
    body.replaceChildren();

    if (ticket.question) body.appendChild(buildQuestion(ticket));
    body.appendChild(buildActionRow(ticket));
    if (ticket.backupCheck) body.appendChild(buildBackupCheckNote(ticket));
    if (ticket.kind === 'move') {
      if (ticket.hold && isUnmovedMove(ticket)) body.appendChild(buildHoldNote(ticket));
      const note = buildMoveNote(ticket);
      if (note) body.appendChild(note);
    }

    if (view.detailOutcome && view.detailOutcome.ticketId === ticket.id) {
      const outcome = document.createElement('p');
      outcome.className = `ticket-detail-outcome is-${view.detailOutcome.tone}`;
      outcome.setAttribute('role', 'status');
      outcome.textContent = view.detailOutcome.message;
      body.appendChild(outcome);
    }

    // --- Work ---
    appendSectionTitle(body, 'Work');
    const summary = document.createElement('dl');
    summary.className = 'ticket-detail-summary';
    appendDetailRow(summary, 'State', ticket.stateLabel + (ticket.archived ? ' (archived)' : ''));
    appendDetailRow(summary, 'Kind', ticketKindSentence(ticket));
    appendDetailRow(summary, 'Ticket', ticket.qualifiedNumber || ticket.displayNumber);
    appendDetailRow(summary, 'Owner', ticket.owningWorkspaceName || ticket.owningWorkspaceId);
    appendDetailRow(summary, 'Priority', ticket.priority ? `P${ticket.priority}` : '');
    appendDetailRow(summary, 'Tags', ticket.tags.join(', '));
    appendDetailRow(
      summary,
      'Due',
      ticket.dueDate ? `${formatDate(ticket.dueDate)}${isOverdue(ticket) ? ' — overdue' : ''}` : ''
    );
    appendDetailRow(summary, 'Reference', ticket.referenceUrl);
    appendDetailRow(summary, 'Source', ticketAuthorLabel(ticket));
    body.appendChild(summary);

    // Where it came from. A link, not ownership: closing the follow-up or ticking
    // the line leaves this ticket where it is (PRD 760 FR-26, FR-29).
    if (ticket.sourceNote) {
      const note = document.createElement('p');
      note.className = 'ticket-detail-origin ticket-detail-source-note';
      note.textContent = ticket.sourceNote;
      body.appendChild(note);
    }
    if (ticket.source === 'followup' && ticket.sourceId) {
      const origin = document.createElement('p');
      origin.className = 'ticket-detail-origin ticket-detail-followup';
      body.appendChild(origin);
      void renderLinkedFollowUp(origin, ticket);
    }
    body.appendChild(buildEditDisclosure(ticket));

    // A draft saved from an assistant conversation can be continued there.
    // Following the link only reads; nothing about this Ticket changes.
    const resumeHref = assistantDraftResumeHref(ticket);
    if (resumeHref) {
      const resume = document.createElement('a');
      resume.className = 'ticket-detail-assistant-draft';
      resume.href = resumeHref;
      resume.textContent = 'Continue this draft with your assistant';
      body.appendChild(resume);
    }

    const reasons = suggestionReasons(ticket);
    if (reasons) {
      const list = document.createElement('dl');
      list.className = 'ticket-detail-summary ticket-detail-suggestion';
      reasons.forEach(([label, value]) => appendDetailRow(list, label, value));
      if (reasons.length) body.appendChild(list);
    } else if (ticket.description) {
      const description = document.createElement('pre');
      description.className = 'ticket-detail-description';
      // Rendered as plain text in V1. Markdown is stored raw and escaped at
      // render time; introducing an HTML renderer here would widen the trust
      // boundary this feature is required to leave unchanged (FR-104).
      description.textContent = ticket.description;
      body.appendChild(description);
    }

    // --- Hierarchy (detail only; the Board never nests cards, FR-142) ---
    if (ticket.parent || ticket.subtickets.length) {
      appendSectionTitle(body, 'Hierarchy');
      const hierarchy = document.createElement('ul');
      hierarchy.className = 'ticket-detail-hierarchy';
      if (ticket.parent) {
        hierarchy.appendChild(buildSummaryRow('Parent', ticket.parent));
      }
      ticket.subtickets.forEach(sub => hierarchy.appendChild(buildSummaryRow('Subticket', sub)));
      body.appendChild(hierarchy);
    }

    // --- Execution ---
    //
    // Deliberately separate from Work. What a Run did is attempt-level data;
    // it never restates the Ticket's own lifecycle state (FR-8, FR-61), which
    // is why "Latest run" and "State" are different rows in different
    // sections rather than one conflated status.
    appendSectionTitle(body, 'Execution');

    if (ticket.needsAttention) {
      const attention = document.createElement('p');
      attention.className = 'ticket-detail-attention';
      attention.setAttribute('role', 'status');
      // The Ticket is still open and still wanted — the attempt failed, not
      // the work (FR-32). The copy says so, and the retry path is the
      // "Send for review"/"Stop work" actions already offered above.
      attention.textContent =
        'The latest run needs attention. This ticket is still open — retry it or take it over manually.';
      body.appendChild(attention);
    }

    const execution = document.createElement('dl');
    execution.className = 'ticket-detail-summary';
    appendDetailRow(execution, 'Assignee', ticket.assignee || 'Unassigned');
    appendDetailRow(execution, 'Schedule', ticket.scheduleEnabled ? 'On' : 'Off');
    appendDetailRow(
      execution,
      'Waiting for intent',
      ticket.awaitingExecutionIntent && !ticket.question
        ? 'Yes — no run starts until you start it'
        : ''
    );
    appendDetailRow(execution, 'Latest run', ticket.currentRunId || '');
    appendDetailRow(execution, 'Started', ticket.startedAt ? formatDate(ticket.startedAt) : '');
    appendDetailRow(execution, 'Closed', ticket.completedAt ? formatDate(ticket.completedAt) : '');
    body.appendChild(execution);

    // What came back, readable here without going to the Runs page (FR-19).
    if (ticket.latestResult) {
      appendSectionTitle(body, 'Latest result');
      const result = document.createElement('div');
      result.className = 'ticket-detail-result';
      result.textContent = ticket.latestResult;
      body.appendChild(result);
    }

    // Run history loads separately and asynchronously: it is attempt-level
    // data on a different store, and a slow or failing runs endpoint must not
    // stop the Ticket itself from rendering.
    const runsHost = document.createElement('div');
    runsHost.className = 'ticket-detail-runs';
    body.appendChild(runsHost);
    void renderRunHistory(runsHost, ticket);

    // --- Linked Notes ---
    // Notes are independent knowledge records. This section navigates to them
    // and detaches references; it never edits or deletes a Note (FR-18).
    const notesHost = document.createElement('div');
    notesHost.className = 'ticket-detail-notes';
    body.appendChild(notesHost);
    void renderLinkedNotes(notesHost, ticket);

    // --- History ---
    if (ticket.stateHistory.length) {
      appendSectionTitle(body, 'History');
      const history = document.createElement('ol');
      history.className = 'ticket-detail-history';
      ticket.stateHistory.forEach(entry => {
        const item = document.createElement('li');
        const from = entry.from ? `${stateLabel(entry.from)} → ` : 'Created in ';
        const when = entry.timestamp ? ` · ${formatDate(entry.timestamp)}` : '';
        const why = entry.reason ? ` · ${entry.reason}` : '';
        item.textContent = `${from}${stateLabel(entry.to)} · ${entry.actor || 'system'}${when}${why}`;
        history.appendChild(item);
      });
      body.appendChild(history);
    }
  }

  /**
   * Lists every attempt for a Ticket, newest first. Run status is shown as
   * the Run's own outcome and never restated as the Ticket's state — that
   * separation is the whole point of having both (FR-8, FR-61).
   */
  async function renderRunHistory(host, ticket) {
    if (!host) return;
    host.replaceChildren();

    let runs = [];
    try {
      runs = await api.runs(ticket.owningWorkspaceId, ticket.id);
    } catch {
      const failed = document.createElement('p');
      failed.className = 'ticket-detail-empty';
      failed.textContent = 'Run history is unavailable right now.';
      host.appendChild(failed);
      return;
    }

    // A Ticket that has never run is normal, not an error state.
    if (!runs.length) return;

    appendSectionTitle(host, `Runs (${runs.length})`);
    const slug = ticket.owningWorkspaceSlug;
    if (slug) {
      const all = document.createElement('a');
      all.className = 'ticket-detail-runs-link';
      all.href = `/workspaces/${encodeURIComponent(slug)}/task/${encodeURIComponent(ticket.id)}`;
      all.textContent = 'Open Runs';
      host.appendChild(all);
    }
    const list = document.createElement('ol');
    list.className = 'ticket-detail-runs-list';
    runs.forEach((run, index) => {
      const item = document.createElement('li');
      item.className = 'ticket-detail-run';
      if (index === 0) item.dataset.latest = 'true';

      const status = document.createElement('span');
      status.className = 'ticket-detail-run-status';
      status.dataset.status = run.status;
      status.textContent = index === 0 ? `${run.status} (latest)` : run.status;
      const label = slug && run.id ? document.createElement('a') : status;
      if (label !== status) {
        label.href = `/workspaces/${encodeURIComponent(slug)}/runs/${encodeURIComponent(run.id)}`;
        label.className = 'ticket-detail-run-link';
        label.appendChild(status);
      }

      const when = document.createElement('span');
      when.className = 'ticket-detail-run-when';
      when.textContent = run.startedAt ? formatDate(run.startedAt) : '';

      item.appendChild(label);
      item.appendChild(when);
      if (run.error) {
        const error = document.createElement('span');
        error.className = 'ticket-detail-run-error';
        error.textContent = run.error;
        item.appendChild(error);
      }
      list.appendChild(item);
    });
    host.appendChild(list);
  }

  /**
   * Lists the Notes a Ticket references, with a way to open each one and to
   * detach it (FR-69, FR-77).
   *
   * Unlinking removes the REFERENCE only. The copy says so, because "Remove"
   * next to a note is otherwise easy to read as "delete the note".
   */
  async function renderLinkedNotes(host, ticket) {
    if (!host) return;
    host.replaceChildren();

    let notes = [];
    try {
      notes = await api.linkedNotes(ticket.owningWorkspaceId, ticket.id);
    } catch {
      const failed = document.createElement('p');
      failed.className = 'ticket-detail-empty';
      failed.textContent = 'Linked notes are unavailable right now.';
      host.appendChild(failed);
      return;
    }
    appendSectionTitle(host, notes.length ? `Linked notes (${notes.length})` : 'Linked notes');
    if (!notes.length) {
      const none = document.createElement('p');
      none.className = 'ticket-detail-empty';
      none.textContent = 'No notes linked yet.';
      host.appendChild(none);
    }
    host.appendChild(buildNotePicker(ticket, notes));
    if (!notes.length) return;
    const list = document.createElement('ul');
    list.className = 'ticket-detail-notes-list';

    notes.forEach(note => {
      const item = document.createElement('li');
      item.className = 'ticket-detail-note';

      const link = document.createElement('a');
      link.className = 'ticket-detail-note-link';
      link.href = `/workspaces/${encodeURIComponent(note.workspaceSlug)}/notes/${encodeURIComponent(note.id)}`;
      link.textContent = note.title || note.id;

      const unlink = document.createElement('button');
      unlink.type = 'button';
      unlink.className = 'ticket-detail-note-unlink';
      unlink.textContent = 'Unlink';
      // Spelled out for screen readers, where the button label alone is
      // ambiguous about what gets removed.
      unlink.setAttribute(
        'aria-label',
        `Unlink note ${note.title} from this ticket. The note itself is kept.`
      );
      unlink.addEventListener('click', () => void handleUnlinkNote(ticket, note));

      item.appendChild(link);
      item.appendChild(unlink);
      list.appendChild(item);
    });

    host.appendChild(list);

    const reassurance = document.createElement('p');
    reassurance.className = 'ticket-detail-note-hint';
    reassurance.textContent = 'Unlinking removes the reference only. The note is kept.';
    host.appendChild(reassurance);
  }

  /**
   * A same-workspace note picker (FR-17, FR-77).
   *
   * Scoped to the ticket's OWN workspace: a ticket may only reference notes
   * from its own, so there is deliberately no cross-workspace search. Already
   * linked notes are filtered out rather than shown disabled — an option that
   * does nothing is noise.
   */
  function buildNotePicker(ticket, linked) {
    const wrap = document.createElement('div');
    wrap.className = 'ticket-note-picker';

    const label = document.createElement('label');
    label.className = 'ticket-note-picker-label';
    label.textContent = 'Link a note';

    const select = document.createElement('select');
    select.className = 'ticket-note-picker-select';
    select.setAttribute('aria-label', `Link a note to ticket ${ticket.displayNumber}`);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Loading notes…';
    select.appendChild(placeholder);
    select.disabled = true;

    label.appendChild(select);
    wrap.appendChild(label);

    const linkedIds = new Set(linked.map(note => note.id));
    void (async () => {
      let available = [];
      try {
        available = await api.workspaceNotes(ticket.owningWorkspaceId);
      } catch {
        placeholder.textContent = 'Notes are unavailable';
        return;
      }
      const options = available.filter(note => !linkedIds.has(note.id));
      if (!options.length) {
        placeholder.textContent = available.length
          ? 'All notes are already linked'
          : 'No notes in this workspace';
        return;
      }

      placeholder.textContent = 'Choose a note…';
      options.forEach(note => {
        const option = document.createElement('option');
        option.value = note.id;
        option.textContent = note.title || note.id;
        select.appendChild(option);
      });
      select.disabled = false;
    })();

    select.addEventListener('change', () => {
      const noteId = select.value;
      select.value = '';
      if (noteId) void handleLinkNote(ticket, noteId);
    });

    return wrap;
  }

  async function handleLinkNote(ticket, noteId) {
    try {
      const updated = await api.linkNote(
        ticket.owningWorkspaceId,
        ticket.id,
        noteId,
        ticket.version
      );
      renderDetail(updated);
      setStatus('Note linked.', 'success');
      announce(`Note linked to ${ticket.displayNumber}`);
    } catch (error) {
      if (error.isVersionConflict && error.currentTicket) {
        renderDetail(error.currentTicket);
        setStatus('Someone else changed this ticket. Showing the current version.', 'error');
        return;
      }
      setStatus(error.message, 'error');
    }
  }

  async function handleUnlinkNote(ticket, note) {
    try {
      const updated = await api.unlinkNote(
        ticket.owningWorkspaceId,
        ticket.id,
        note.id,
        ticket.version
      );
      renderDetail(updated);
      setStatus(`Unlinked "${note.title}". The note is kept.`, 'success');
      announce(`Note ${note.title} unlinked from ${ticket.displayNumber}`);
    } catch (error) {
      if (error.isVersionConflict && error.currentTicket) {
        renderDetail(error.currentTicket);
        setStatus('Someone else changed this ticket. Showing the current version.', 'error');
        return;
      }
      setStatus(error.message, 'error');
    }
  }

  function buildSummaryRow(label, summary) {
    const item = document.createElement('li');
    item.className = 'ticket-detail-hierarchy-item';

    const role = document.createElement('span');
    role.className = 'ticket-detail-hierarchy-role';
    role.textContent = label;

    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'ticket-detail-hierarchy-link';
    link.textContent = `${summary.displayNumber} ${summary.title} (${summary.stateLabel})`.trim();
    link.addEventListener('click', () => {
      void openDetail(summary.owningWorkspaceId, summary.id);
    });

    item.appendChild(role);
    item.appendChild(link);
    return item;
  }

  /**
   * Renders only the actions legal for this Ticket right now, derived from the
   * server's own legal_transitions (FR-70). Offering a move the server will
   * refuse teaches users to distrust the UI.
   *
   * Group 2 exposes the planning actions. Review, Done, Cancel, and Reopen are
   * execution-sensitive and land with the Run lifecycle in Group 4.
   */
  async function renderLinkedFollowUp(host, ticket) {
    let item = null;
    try {
      item = await api.followUp(ticket.sourceId);
    } catch {
      item = null;
    }
    // The detail may have moved on while this loaded.
    if (view.selectedTicket?.id !== ticket.id || !host.isConnected) return;
    if (!item) {
      host.textContent = 'Made from a follow-up that is no longer available.';
      return;
    }
    host.textContent = 'Made from your follow-up: ';
    const title = item.title || 'Open follow-up';
    if (item.href) {
      const link = document.createElement('a');
      link.href = item.href;
      link.textContent = title;
      host.appendChild(link);
    } else {
      host.appendChild(document.createTextNode(title));
    }
    const standing = followUpStandingLabel(item.status);
    if (standing) host.appendChild(document.createTextNode(` (${standing})`));
  }

  function focusDetailActions() {
    // An open question's answers come before its Cancel.
    view.elements.detailBody
      ?.querySelector('.ticket-detail-question button, .ticket-detail-actions button')
      ?.focus();
  }

  /**
   * Asks who should do the work. The server decides whether anyone is already
   * named, so the rule lives in one place; this only runs when it says no one is.
   */
  async function askWhoStarts(ticket, trigger) {
    const row = trigger.closest('.ticket-detail-actions');
    row?.parentElement?.querySelector('.ticket-start-chooser')?.remove();
    let names = [];
    try {
      names = await api.workspaceAgents(ticket.owningWorkspaceId);
    } catch (error) {
      setStatus(error.message, 'error');
      trigger.disabled = false;
      trigger.focus();
      return;
    }

    const chooser = document.createElement('div');
    chooser.className = 'ticket-start-chooser';
    const close = () => {
      chooser.remove();
      trigger.disabled = false;
      trigger.focus();
    };
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'modern-btn modern-btn-secondary modern-btn-sm';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', close);

    if (!names.length) {
      const empty = document.createElement('p');
      empty.className = 'ticket-detail-origin';
      empty.setAttribute('role', 'status');
      empty.textContent = 'This workspace has no agents yet. Add one, then start this.';
      chooser.append(empty, cancel);
      row?.after(chooser);
      cancel.focus();
      return;
    }

    const label = document.createElement('label');
    label.textContent = 'Who should do this?';
    const select = document.createElement('select');
    select.className = 'form-select form-select-sm';
    select.dataset.startAssignee = '';
    names.forEach(name => {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
    label.appendChild(select);
    const start = document.createElement('button');
    start.type = 'button';
    start.className = 'modern-btn modern-btn-primary modern-btn-sm';
    start.dataset.startConfirm = '';
    start.textContent = 'Start';
    start.addEventListener('click', () => {
      start.disabled = true;
      void applyStart(ticket, select.value, trigger);
    });
    chooser.append(label, start, cancel);
    row?.after(chooser);
    select.focus();
  }

  function noteStartOutcome(ticketId, message, tone) {
    view.detailOutcome = { ticketId, message, tone };
    setStatus(message, tone);
    view.outcomeAt = Date.now();
  }

  async function applyStart(ticket, assignee, trigger) {
    setStatus(`Starting ${ticket.displayNumber}…`);
    try {
      const updated = await api.start(ticket.owningWorkspaceId, ticket.id, { assignee });
      const refusal = updated.start && updated.start.error;
      const message = refusal
        ? `${updated.displayNumber} is Ready, but it could not start: ${refusal}`
        : `${updated.displayNumber} has started.`;
      noteStartOutcome(updated.id, message, refusal ? 'error' : 'success');
      if (view.selectedTicketId === updated.id) renderDetail(updated);
      await load();
      announce(message);
      focusDetailActions();
    } catch (error) {
      if (!assignee && error.details && error.details.field === 'assignee') {
        setStatus('');
        await askWhoStarts(ticket, trigger);
        return;
      }
      noteStartOutcome(ticket.id, error.message, 'error');
      if (view.selectedTicketId === ticket.id) renderDetail(view.selectedTicket);
      announce(`Start failed: ${error.message}`);
      await load();
      if (trigger.isConnected) {
        trigger.disabled = false;
        trigger.focus();
      } else {
        focusDetailActions();
      }
    }
  }

  /** What the server says about this ticket's folder now; null when it cannot. */
  async function readBackupFact(ticket) {
    try {
      return { ticketId: ticket.id, fact: await api.protection(ticket.owningWorkspaceId) };
    } catch {
      // Nothing is claimed: the three buttons stay.
      return { ticketId: ticket.id, fact: null };
    }
  }

  function backupFactFor(ticket) {
    return view.backupFact?.ticketId === ticket.id ? view.backupFact.fact : null;
  }

  /**
   * Reads the evidence again when the person comes back to the page, from Backup
   * & Recovery for one. The detail is redrawn only when what it says changed, and
   * never while they are typing in it.
   */
  async function refreshBackupFact() {
    const ticket = view.selectedTicket;
    if (!isOpenBackupCheck(ticket) || view.elements.detail?.hidden || view.backupFactBusy) return;
    view.backupFactBusy = true;
    const next = await readBackupFact(ticket);
    view.backupFactBusy = false;
    if (view.selectedTicket?.id !== ticket.id || !isOpenBackupCheck(view.selectedTicket)) return;
    const says = fact => backupCoveredText(fact) && `${backupCoveredText(fact)}|${fact.sentence}`;
    if (says(next.fact) === says(backupFactFor(ticket))) return;
    if (view.elements.detailBody?.querySelector('details[open]')) return;
    view.backupFact = next;
    renderDetailKeepingFocus(view.selectedTicket);
  }

  /** What Cancel means while the check is open; how it was settled once closed. */
  function buildBackupCheckNote(ticket) {
    const note = document.createElement('p');
    note.className = 'ticket-detail-backup-note';
    const strong = text => {
      const element = document.createElement('strong');
      element.textContent = text;
      return element;
    };
    if (isOpenBackupCheck(ticket)) {
      note.append(
        strong('This comes first.'),
        // Said only while the server says this check holds a ticket's move.
        ticket.holdsMoves
          ? ' Until it is settled, Ori holds every ticket that moves things on disk. Tickets that only change lists go ahead. '
          : ' ',
        strong('Cancel'),
        ' means: go on without a backup.'
      );
    } else if (ticket.backupCheckSettled) {
      note.append(strong(`${ticket.stateLabel}.`), ` ${ticket.backupCheckSettled}`);
    } else {
      // Closed another way: moved along the board, or cancelled by an agent.
      note.append(
        strong(`${ticket.stateLabel}.`),
        ' Nobody said here whether this folder has a backup. Reopen it to settle that.'
      );
    }
    return note;
  }

  /** The check's own buttons, in place of Start this and Promote to Ready. */
  function appendBackupCheckActions(row, ticket) {
    const button = (label, action, primary, press) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = `modern-btn ${primary ? 'modern-btn-primary' : 'modern-btn-secondary'} modern-btn-sm ticket-action`;
      element.dataset.backupCheck = action;
      element.textContent = label;
      element.addEventListener('click', () => {
        element.disabled = true;
        void press(element);
      });
      row.appendChild(element);
    };
    const covered = backupCoveredText(backupFactFor(ticket));
    if (covered) {
      const badge = document.createElement('span');
      badge.className = 'ticket-detail-covered';
      badge.setAttribute('role', 'status');
      const word = document.createElement('strong');
      word.textContent = 'Covered';
      badge.append(word, ` · ${covered}`);
      row.appendChild(badge);
      button('Mark done', 'observed', true, () => settleBackupCheck(ticket, 'observed'));
      return;
    }
    button('Check protection', 'check', true, trigger => openBackupProtection(ticket, trigger));
    button('I back it up myself', 'own-word', false, () => settleBackupCheck(ticket, 'own_word'));
  }

  /**
   * Opens Backup & Recovery where the Protection line's link leads. It changes
   * nothing; when there is nowhere to go, the ticket says why.
   */
  async function openBackupProtection(ticket, trigger, refocus = '') {
    let route = '';
    let why = 'Ori has no place to open for this folder’s protection right now.';
    try {
      route = backupProtectionRoute(await api.protection(ticket.owningWorkspaceId));
    } catch (error) {
      why = `Ori could not read this folder’s protection: ${error.message}`;
    }
    if (route) {
      trigger.disabled = false;
      window.location.assign(route);
      return;
    }
    if (view.selectedTicketId !== ticket.id) return;
    noteStartOutcome(ticket.id, why, 'error');
    renderDetail(view.selectedTicket);
    const again = refocus && view.elements.detailBody?.querySelector(refocus);
    if (again) again.focus();
    else focusDetailActions();
  }

  async function settleBackupCheck(ticket, how) {
    view.detailOutcome = null;
    let shown = null;
    let message;
    let tone = 'success';
    try {
      shown = await api.settleBackupCheck(ticket.owningWorkspaceId, ticket.id, how, {
        version: ticket.version
      });
      message = `${shown.displayNumber} is now ${shown.stateLabel}.`;
    } catch (error) {
      tone = 'error';
      message = error.message;
      if (error.isVersionConflict && error.currentTicket) {
        shown = error.currentTicket;
        message = 'Someone else changed this ticket. Showing the current version.';
      }
      view.detailOutcome = { ticketId: ticket.id, message, tone };
      // Refused because the backup is not fresh any more: ask again, so the
      // buttons that fit come back.
      if (how === 'observed') view.backupFact = await readBackupFact(ticket);
    }
    if (view.selectedTicketId === ticket.id) {
      renderDetail(shown || view.selectedTicket);
      focusDetailActions();
    }
    await load();
    setStatus(message, tone);
    announce(message);
  }

  /** An open question's answers, or what was answered in their place. */
  function buildQuestion(ticket) {
    if (!isOpenQuestion(ticket)) {
      const note = document.createElement('p');
      note.className = 'ticket-detail-backup-note ticket-detail-answer';
      const strong = document.createElement('strong');
      strong.textContent = `${ticket.stateLabel}.`;
      note.append(strong, ` ${questionOutcomeText(ticket)}`);
      return note;
    }
    const block = document.createElement('div');
    block.className = 'ticket-detail-question';
    const choices = document.createElement('div');
    choices.className = 'ticket-detail-choices';
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Answers to choose from');
    ticket.question.choices.forEach((choice, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'modern-btn modern-btn-secondary modern-btn-sm ticket-choice';
      button.dataset.choice = String(index);
      // A model wrote it: shown as plain text, in whichever direction it reads.
      button.dir = 'auto';
      button.textContent = choice;
      button.addEventListener('click', () => void answerQuestion(ticket, { choice: index }, block));
      choices.appendChild(button);
    });

    const form = document.createElement('form');
    form.className = 'ticket-detail-own-answer';
    const label = document.createElement('label');
    const words = document.createElement('span');
    words.textContent = 'Or answer in your own words';
    const line = document.createElement('input');
    line.type = 'text';
    line.className = 'form-control form-control-sm';
    line.dataset.ownAnswer = '';
    line.maxLength = 300;
    line.required = true;
    line.autocomplete = 'off';
    line.dir = 'auto';
    // Saving an edit or linking a note redraws the detail: what was typed stays.
    if (view.answerDraft?.ticketId === ticket.id) line.value = view.answerDraft.text;
    line.addEventListener('input', () => {
      view.answerDraft = { ticketId: ticket.id, text: line.value };
    });
    label.append(words, line);
    const send = document.createElement('button');
    send.type = 'submit';
    send.className = 'modern-btn modern-btn-secondary modern-btn-sm';
    send.textContent = 'Answer';
    form.append(label, send);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void answerQuestion(ticket, { text: line.value }, block);
    });
    block.append(choices, form);
    return block;
  }

  /** One press answers and closes the question; a refusal leaves the line as typed. */
  async function answerQuestion(ticket, answer, block) {
    if (block.dataset.busy) return;
    block.dataset.busy = 'true';
    block.querySelectorAll('button').forEach(button => {
      button.disabled = true;
    });
    view.detailOutcome = null;
    let shown = null;
    let message;
    let tone = 'success';
    try {
      shown = await api.answerQuestion(ticket.owningWorkspaceId, ticket.id, answer, {
        version: ticket.version
      });
      view.answerDraft = null;
      message = `${shown.displayNumber} is now ${shown.stateLabel}. ${questionOutcomeText(shown)}`;
    } catch (error) {
      tone = 'error';
      message = error.message;
      if (error.isVersionConflict && error.currentTicket) {
        shown = error.currentTicket;
        message = 'Someone else changed this ticket. Showing the current version.';
      }
      view.detailOutcome = { ticketId: ticket.id, message, tone };
    }
    if (view.selectedTicketId === ticket.id) {
      renderDetail(shown || view.selectedTicket);
      const line = view.elements.detailBody?.querySelector('[data-own-answer]');
      if (line && !('choice' in answer)) line.focus();
      else focusDetailActions();
    }
    await load();
    setStatus(message, tone);
    announce(message);
  }

  /**
   * Why a held ticket's move waits, and the way on: the open check, or Check
   * protection through the check's own door when none is open.
   */
  function buildHoldNote(ticket) {
    const note = document.createElement('p');
    note.className = 'ticket-detail-backup-note ticket-detail-hold-note';
    const strong = document.createElement('strong');
    strong.textContent = 'Held.';
    note.append(strong, ` ${ticket.hold.sentence} ${holdNoteText(ticket, view.tickets)} `);
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'ticket-hold-link';
    const check = ticket.hold.check;
    if (check) {
      link.dataset.openCheck = '';
      link.textContent = `Open ${holdCheckNumber(ticket.hold, view.tickets)}`;
      link.addEventListener('click', async () => {
        await openDetail(check.workspaceId, check.id);
        if (view.selectedTicketId === check.id) focusDetailActions();
      });
    } else {
      link.dataset.holdProtection = '';
      link.textContent = 'Check protection';
      link.addEventListener('click', () => {
        link.disabled = true;
        void openBackupProtection(ticket, link, '[data-hold-protection]');
      });
    }
    note.appendChild(link);
    return note;
  }

  /**
   * Reads the list again when the person comes back to the page, since a backup
   * turns fresh or overdue with no ticket event. It redraws only when what the
   * server says of a hold changed.
   */
  async function refreshHolds() {
    const studioId = currentStudioId();
    const waits = view.tickets.some(ticket => isUnmovedMove(ticket) || ticket.holdsMoves);
    if (!studioId || !view.lastPage || !waits || view.holdsBusy || view.drag) return;
    view.holdsBusy = true;
    const generation = view.readGeneration;
    try {
      const result = await api.list(studioId, {
        states: view.filters.states,
        search: view.filters.search,
        sort: view.filters.sort,
        descending: view.filters.descending,
        archive: view.filters.archive,
        includeDescendants: view.filters.includeDescendants
      });
      if (generation !== view.readGeneration || studioId !== currentStudioId() || view.drag) return;
      const byId = new Map(view.tickets.map(ticket => [ticket.id, ticket]));
      const same =
        result.tickets.length === view.tickets.length &&
        result.tickets.every(ticket => {
          const before = byId.get(ticket.id);
          return before && before.version === ticket.version && sameHold(before, ticket);
        });
      if (same) return;
      view.tickets = result.tickets;
      view.lastPage = result;
      render();
      void followSelectedTicket(result.tickets);
    } catch {
      // The list stays as it was; the next look or ticket event reads again.
    } finally {
      view.holdsBusy = false;
    }
  }

  /**
   * The same look for a ticket open in the detail that the list's filters leave
   * out: it is read by itself, and redrawn only when its hold changed.
   */
  async function refreshShownHold() {
    const shown = view.selectedTicket;
    if (!shown || shown.id !== view.selectedTicketId || view.elements.detail?.hidden) return;
    if (!isUnmovedMove(shown) && !isOpenBackupCheck(shown)) return;
    if (view.tickets.some(ticket => ticket.id === shown.id) || view.holdShownBusy) return;
    if (detailHasDraft()) return;
    view.holdShownBusy = true;
    try {
      const fresh = await api.get(shown.owningWorkspaceId, shown.id);
      if (view.selectedTicketId !== fresh.id || view.selectedTicket !== shown) return;
      if (fresh.version === shown.version && sameHold(fresh, shown)) return;
      if (isUnmovedMove(fresh)) await readMoveCheck(fresh);
      if (view.selectedTicketId === fresh.id) renderDetailKeepingFocus(fresh);
    } catch {
      // The detail stays as it was; the press asks the server whatever it shows.
    } finally {
      view.holdShownBusy = false;
    }
  }

  /** Asks the server about the ticket's move, before its buttons are shown. */
  async function readMoveCheck(ticket) {
    let check;
    try {
      check = await api.ticketMove(ticket.owningWorkspaceId, ticket.id);
    } catch (error) {
      check = { runnable: false, reason: `Ori could not check this move: ${error.message}` };
    }
    view.moveCheck = { ticketId: ticket.id, check: check || {} };
  }

  function moveCheckFor(ticket) {
    return view.moveCheck?.ticketId === ticket.id ? view.moveCheck.check : null;
  }

  /** What the move did, or the one thing that keeps it from running. */
  function buildMoveNote(ticket) {
    const note = document.createElement('p');
    note.className = 'ticket-detail-backup-note ticket-detail-move-note';
    if (ticket.move?.moved) {
      const strong = document.createElement('strong');
      strong.textContent = 'Moved.';
      const next = ticket.state === 'review' ? ' Check it in Files, then mark this done.' : '';
      note.append(strong, ` ${ticket.move.moved}${next}`);
      return note;
    }
    const reason = isUnmovedMove(ticket) ? moveCheckFor(ticket)?.reason || '' : '';
    note.textContent = [ticket.move?.note, reason].filter(Boolean).join(' ');
    return note.textContent ? note : null;
  }

  /** The way to the review, offered only while the server says it can run. */
  function appendMoveReviewAction(row, ticket) {
    if (!moveCheckFor(ticket)?.runnable) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'modern-btn modern-btn-primary modern-btn-sm ticket-action';
    button.dataset.reviewMove = '';
    button.textContent = 'Review the move in Files';
    button.addEventListener('click', () =>
      window.dispatchEvent(
        new CustomEvent('ori:review-ticket-move', {
          detail: {
            workspaceId: ticket.owningWorkspaceId,
            ticketId: ticket.id,
            number: ticket.displayNumber
          }
        })
      )
    );
    row.appendChild(button);
  }

  function buildActionRow(ticket) {
    const row = document.createElement('div');
    row.className = 'ticket-detail-actions';
    if (isOpenBackupCheck(ticket)) appendBackupCheckActions(row, ticket);
    if (isUnmovedMove(ticket)) appendMoveReviewAction(row, ticket);

    if (canStartThis(ticket)) {
      const start = document.createElement('button');
      start.type = 'button';
      start.className = 'modern-btn modern-btn-primary modern-btn-sm ticket-action';
      start.dataset.startThis = '';
      start.textContent = 'Start this';
      start.addEventListener('click', () => {
        start.disabled = true;
        void applyStart(ticket, '', start);
      });
      row.appendChild(start);
    }

    // "Mark done" is the ONLY path to Done and it exists only from Review.
    // That is what makes acceptance an explicit human act rather than
    // something a successful Run can claim on the user's behalf (FR-29, FR-30).
    detailTransitionOptions(ticket).forEach(option => {
      const button = document.createElement('button');
      button.type = 'button';
      const primary = option.id === 'done';
      button.className = `modern-btn ${primary ? 'modern-btn-primary' : 'modern-btn-secondary'} modern-btn-sm ticket-action`;
      button.dataset.transition = option.id;
      button.textContent = option.label;
      button.addEventListener('click', () => void applyTransition(ticket, option.id));
      row.appendChild(button);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className =
      'modern-btn modern-btn-secondary modern-btn-sm ticket-action ticket-action-delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => void handleDelete(ticket));
    row.appendChild(remove);

    return row;
  }

  /**
   * Routes a state change through the canonical transition endpoint — the only
   * way state ever moves (FR-88). A board drag, a card menu, and a detail
   * button all land here, so none of them can develop their own lifecycle
   * rules.
   *
   * `drag` carries the card's prior position when the move came from a drag,
   * so a refusal restores it exactly (FR-49).
   */
  async function applyTransition(ticket, to, drag) {
    setStatus(`Moving ${ticket.displayNumber} to ${stateLabel(to)}…`);
    try {
      // Addressed to the OWNING workspace, not the one being viewed — this is
      // what makes a rolled-up ticket mutate in the right place (FR-12).
      const updated = await api.transition(ticket.owningWorkspaceId, ticket.id, to, {
        version: ticket.version
      });
      if (view.selectedTicketId === updated.id) {
        // A reopened check asks again what Ori sees before it shows its buttons.
        if (isOpenBackupCheck(updated)) view.backupFact = await readBackupFact(updated);
        if (isUnmovedMove(updated)) await readMoveCheck(updated);
        renderDetailKeepingFocus(updated);
      }
      await load();
      setStatus(`${updated.displayNumber} is now ${updated.stateLabel}.`, 'success');
      announce(`${updated.displayNumber} moved to ${updated.stateLabel}`);
    } catch (error) {
      // Put the card back before doing anything else: leaving it in the
      // destination column after a refusal is a lie about persisted state.
      restoreDragPosition(drag);

      if (error.isVersionConflict && error.currentTicket) {
        if (view.selectedTicketId === error.currentTicket.id) renderDetail(error.currentTicket);
        setStatus('Someone else changed this ticket. Showing the current version.', 'error');
        announce(`Move refused: ${ticket.displayNumber} was changed by someone else`);
        await load();
        return;
      }
      if (error.isIllegalTransition) {
        const legal = (error.details.legal_transitions || []).map(stateLabel).join(', ');
        const message = legal
          ? `${ticket.displayNumber} cannot move to ${stateLabel(to)}. Allowed: ${legal}.`
          : error.message;
        setStatus(message, 'error');
        announce(message);
        await load();
        return;
      }
      setStatus(error.message, 'error');
      announce(`Move failed: ${error.message}`);
      await load();
    }
  }

  async function handleDelete(ticket) {
    const confirmed =
      typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(
            `Delete ${ticket.displayNumber} "${ticket.title}"?\n\n` +
              'Linked notes and any subtickets are kept. This cannot be undone.'
          )
        : true;
    if (!confirmed) return;

    try {
      await api.remove(ticket.owningWorkspaceId, ticket.id, ticket.version);
      closeDetail();
      await load();
      setStatus(`Deleted ${ticket.displayNumber}.`, 'success');
      announce(`Ticket ${ticket.displayNumber} deleted`);
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  /** Publishes a live-region announcement for assistive technology (FR-129). */
  function announce(message) {
    const node = view.elements.live;
    if (!node) return;
    node.textContent = message;
  }

  function synchronizeWorkspace() {
    const id = currentStudioId();
    if (view.workspaceId && view.workspaceId !== id) {
      view.selectionGeneration++;
      view.presentationGeneration++;
      view.selectedTicketId = '';
      view.selectedTicket = null;
      view.pendingTicketId = '';
      view.tickets = [];
      view.lastPage = null;
      view.outcomeAt = 0;
      if (view.elements.detail) view.elements.detail.hidden = true;
      if (view.elements.detailTitle) view.elements.detailTitle.textContent = '';
      view.elements.detailBody?.replaceChildren();
      view.elements.list?.replaceChildren();
      view.elements.board?.replaceChildren();
      if (view.elements.empty) view.elements.empty.hidden = true;
      updateCount();
    }
    view.workspaceId = id;
    return id;
  }

  /** Read-only presentation seam; the ticket module remains the sole owner. */
  function getPresentationState() {
    if (!view.initialized || view.workspaceId !== currentStudioId()) return null;
    return {
      ticket: view.pendingTicketId || view.selectedTicketId,
      tickets: view.filters.states.join(',') || 'all'
    };
  }

  function presentationChanged() {
    view.presentationGeneration++;
    view.pendingTicketId = '';
    if (
      typeof window === 'undefined' ||
      typeof window.dispatchEvent !== 'function' ||
      typeof CustomEvent !== 'function'
    )
      return;
    window.dispatchEvent(
      new CustomEvent('ori:ticket-view', { detail: { studioId: currentStudioId() } })
    );
  }

  async function applyPresentationState(state = {}) {
    if (!view.initialized) return false;
    const studioId = synchronizeWorkspace();
    const generation = ++view.presentationGeneration;
    const ticketId = String(state.ticket || '');
    view.pendingTicketId = ticketId;
    view.filters.states = [
      ...new Set(
        String(state.tickets || '')
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(value => TICKET_STATES.some(meta => meta.id === value))
      )
    ];
    paintFilterChips();
    if (ticketId !== view.selectedTicketId && view.elements.detail)
      view.elements.detail.hidden = true;
    await load();
    if (generation !== view.presentationGeneration || studioId !== currentStudioId()) return false;
    view.pendingTicketId = '';
    if (!ticketId) closeDetail({ notify: false });
    else {
      const preserveDraft =
        view.selectedTicketId === ticketId &&
        view.selectedTicket?.id === ticketId &&
        detailHasDraft();
      if (preserveDraft) view.elements.detail.hidden = false;
      else {
        const owner =
          view.tickets.find(ticket => ticket.id === ticketId)?.owningWorkspaceId ||
          (view.selectedTicket?.id === ticketId && view.selectedTicket.owningWorkspaceId) ||
          studioId;
        await openDetail(owner, ticketId, { notify: false });
      }
    }
    return true;
  }

  function closeDetail({ notify = true } = {}) {
    const openerId = view.selectedTicketId;
    view.selectionGeneration++;
    view.selectedTicketId = '';
    view.selectedTicket = null;
    if (notify) presentationChanged();
    if (view.elements.detail) view.elements.detail.hidden = true;

    // Focus returns to the card that opened the detail, not to the top of the
    // list — a keyboard user who closes a panel should be back where they
    // were, not re-navigating from the start (FR-130).
    const list = view.elements.list;
    if (!list) return;
    const opener =
      (openerId &&
        list.querySelector(`[data-ticket-id="${cssEscape(openerId)}"] .ticket-card-open`)) ||
      (list.firstElementChild && list.firstElementChild.querySelector('.ticket-card-open'));
    if (opener && opener.focus) opener.focus();
  }

  /** Minimal attribute-selector escaping for IDs used in querySelector. */
  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') {
      return CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, '\\$&');
  }

  /** The ticket view's door into Give work (PRD 760 FR-15). */
  function openGiveWorkHere() {
    const giveWork = typeof window !== 'undefined' ? window.OriGiveWork : null;
    const studioId = currentStudioId();
    if (!giveWork || !studioId) return;
    const workspace = (window.workspaceDetail && window.workspaceDetail.workspace) || {};
    giveWork.open({
      workspaceId: studioId,
      workspaceName: workspace.name || '',
      agents: workspace.agents || [],
      trigger: view.elements.giveWork || null,
      onSaved: () => void load()
    });
  }

  function init() {
    if (view.initialized || typeof document === 'undefined') return;
    // The surface lives at #workspace-detail-tickets-surface on the workspace
    // page. Resolve it by class as a fallback rather than a single hard-coded
    // id: binding to an id that the served markup does not use is a silent
    // no-op — the form simply never gets wired and every click does nothing.
    const container =
      el('workspace-detail-tickets-surface') ||
      (typeof document.querySelector === 'function'
        ? document.querySelector('.hub-tickets-container')
        : null);
    if (!container) return;

    view.elements = {
      container,
      list: el('hubTicketsList'),
      empty: el('hubTicketsEmpty'),
      count: el('hubTicketsCount'),
      status: el('hubTicketsStatus'),
      giveWork: el('hubTicketsGiveWork'),
      refresh: el('hubTicketsRefreshBtn'),
      detail: el('hubTicketDetail'),
      detailTitle: el('hubTicketDetailTitle'),
      detailBody: el('hubTicketDetailBody'),
      detailClose: el('hubTicketDetailClose'),
      live: el('hubTicketsLiveRegion'),
      filterBar: el('hubTicketsFilters'),
      search: el('hubTicketsSearch'),
      sort: el('hubTicketsSort'),
      archive: el('hubTicketsArchive'),
      rollUp: el('hubTicketsRollUp'),
      board: el('hubTicketsBoard'),
      listBtn: el('hubTicketsViewList'),
      boardBtn: el('hubTicketsViewBoard')
    };

    if (view.elements.giveWork) {
      view.elements.giveWork.addEventListener('click', () => openGiveWorkHere());
    }
    if (view.elements.refresh) {
      view.elements.refresh.addEventListener('click', () => void load());
    }
    if (view.elements.detailClose) {
      view.elements.detailClose.addEventListener('click', closeDetail);
    }
    if (view.elements.listBtn) {
      view.elements.listBtn.addEventListener('click', () => setBoardMode(false));
    }
    if (view.elements.boardBtn) {
      view.elements.boardBtn.addEventListener('click', () => setBoardMode(true));
    }
    wireFilterControls();
    synchronizeWorkspace();
    view.initialized = true;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const lookAgain = () => {
        void refreshBackupFact();
        void refreshHolds();
        void refreshShownHold();
      };
      ['focus', 'pageshow'].forEach(event => window.addEventListener(event, lookAgain));
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') lookAgain();
      });
    }
    void openDeepLinkedTicket();
  }

  /**
   * The canonical Ticket deep-link contract: `?ticket=<stable id>` on a
   * workspace URL opens that Ticket's detail (FR-83, FR-84).
   *
   * The stable ID is the link key, never the display number — numbers are
   * workspace-local, so a number in a URL would resolve to the wrong Ticket in
   * a different workspace. Every first-party surface that links to a Ticket
   * (Note page, search, Map, saved links) builds this shape.
   */
  async function openDeepLinkedTicket() {
    if (typeof window === 'undefined' || !window.location) return;
    let params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }

    const ticketId = params.get('ticket') || '';
    // `?tickets=<state>` opens the destination filtered to one state — the
    // shape every "Backlog", "Needs review", or count shortcut links to, so a
    // panel showing a number can hand the user the list behind it (FR-65,
    // FR-80, FR-81).
    const stateFilter = (params.get('tickets') || '').trim().toLowerCase();

    const studioId = currentStudioId();
    if (!studioId) return;
    if (!ticketId && !stateFilter) return;

    // History and initial arrivals use the same owner, with no synthetic click
    // or history push. A pending read cannot overwrite a later user selection.
    await applyPresentationState({ ticket: ticketId, tickets: stateFilter });
  }

  /**
   * Wires the filter bar. Each control mutates view.filters and re-queries the
   * server; nothing filters client-side, so a state chip and a search box
   * behave identically whether the workspace has ten tickets or ten thousand.
   */
  function wireFilterControls() {
    const { filterBar, search, sort, archive, rollUp } = view.elements;

    if (filterBar) {
      filterBar.addEventListener('click', event => {
        const chip = event.target.closest('[data-ticket-state-filter]');
        if (!chip) return;
        const value = chip.getAttribute('data-ticket-state-filter');
        if (value === 'all') {
          view.filters.states = [];
        } else {
          const active = new Set(view.filters.states);
          if (active.has(value)) active.delete(value);
          else active.add(value);
          view.filters.states = [...active];
        }
        paintFilterChips();
        presentationChanged();
        void load();
      });
    }

    if (search) {
      // Debounced: one request per pause in typing, not one per keystroke.
      let timer = null;
      search.addEventListener('input', () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          view.filters.search = search.value.trim();
          void load();
        }, 250);
      });
    }

    if (sort) {
      sort.addEventListener('change', () => {
        view.filters.sort = sort.value;
        void load();
      });
    }
    if (archive) {
      archive.addEventListener('change', () => {
        view.filters.archive = archive.checked ? 'archived' : '';
        void load();
      });
    }
    if (rollUp) {
      rollUp.addEventListener('change', () => {
        view.filters.includeDescendants = rollUp.checked;
        void load();
      });
    }

    paintFilterChips();
  }

  /**
   * Applies one state filter and reloads — the entry point a count shortcut
   * calls (FR-65, FR-80). Passing 'all' or nothing clears the filter.
   *
   * Exported rather than reached into: other surfaces drive the destination
   * through this, so they cannot develop their own idea of what "the Backlog
   * view" means.
   */
  function setFilterState(state) {
    init();
    const wanted = String(state || '')
      .trim()
      .toLowerCase();
    view.filters.states =
      wanted && wanted !== 'all' && TICKET_STATES.some(item => item.id === wanted) ? [wanted] : [];
    paintFilterChips();
    presentationChanged();
    return load();
  }

  /**
   * Drops the search, Archive only and Include sub-workspaces, so a state filter
   * set next lists this workspace's own tickets of that state and nothing else.
   */
  function clearOtherFilters() {
    init();
    const { search, archive, rollUp } = view.elements;
    Object.assign(view.filters, { search: '', archive: '', includeDescendants: false });
    if (search) search.value = '';
    if (archive) archive.checked = false;
    if (rollUp) rollUp.checked = false;
  }

  /**
   * Opens Give work: where an "Add to Backlog" affordance from another surface
   * lands. The user asked to capture something, so they arrive typing (FR-80).
   */
  function focusCreate() {
    init();
    openGiveWorkHere();
  }

  /** Reflects the active state filters onto the chips, including aria-pressed. */
  function paintFilterChips() {
    const bar = view.elements.filterBar;
    if (!bar || typeof bar.querySelectorAll !== 'function') return;
    const active = new Set(view.filters.states);
    bar.querySelectorAll('[data-ticket-state-filter]').forEach(chip => {
      const value = chip.getAttribute('data-ticket-state-filter');
      const on = value === 'all' ? active.size === 0 : active.has(value);
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  window.WorkspaceHubTickets = {
    TICKET_STATES,
    CAPTURE_STATES,
    TicketApiError,
    CHANGED_EVENT,
    ticketEditChanges,
    api,
    canStartThis,
    detailTransitionOptions,
    ticketKindSentence,
    questionOutcomeText,
    focusDetailActions,
    backupCoveredText,
    backupProtectionRoute,
    holdTagText,
    holdNoteText,
    sameHold,
    followUpStandingLabel,
    localDay,
    ticketSourceLabel,
    ticketAuthorLabel,
    suggestionReasons,
    assistantDraftResumeHref,
    canTransitionTo,
    formatQualifiedNumber,
    formatTicketNumber,
    normalizeTicket,
    normalizeTicketList,
    stateLabel,
    stateMeta,
    transitionOptions,
    BOARD_COLUMNS,
    setFilterState,
    clearOtherFilters,
    focusCreate,
    // View surface, exported so the page's view toggle and realtime refresh
    // can drive it without reaching into module internals.
    init,
    load,
    render,
    setBoardMode,
    openDetail,
    closeDetail,
    getPresentationState,
    applyPresentationState
  };
})();
