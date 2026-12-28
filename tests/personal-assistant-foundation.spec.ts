import { test, expect } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

test.describe('Personal Assistant Foundation first value', () => {
  test('fresh no-model install hires, replaces preview, and creates one deterministic result', async ({
    page
  }) => {
    await installLocalCdn(page);
    let relationshipVersion = 1;
    let previewVersion = 0;
    let previewId = '';
    let currentPreview: any = null;
    let applyCalls = 0;
    let onboardingComplete = false;
    // needs_hq is the state between hire and a built Personal HQ: hiring no
    // longer creates HQ in the same transaction (guided-hq-map-quest).
    let relationshipState = 'needs_hire';
    let hqValid = false;
    let hqSetupCalls = 0;
    let hireCalls = 0;
    let hireBody: any = null;
    let firstAssignmentCompleted = false;
    let firstQuestDeferred = false;
    let hqQuestDeferred = false;
    const externalWrites: string[] = [];
    const memoryRequests: string[] = [];

    page.on('request', request => {
      if (/\/knowledge\/provider-(preview|choice)/.test(request.url()))
        memoryRequests.push(request.url());
      if (
        request.method() !== 'GET' &&
        /calendar|gmail|email|connection|oauth/i.test(new URL(request.url()).pathname)
      ) {
        externalWrites.push(`${request.method()} ${request.url()}`);
      }
    });

    await page.route('**/api/onboarding/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          needs_onboarding: !onboardingComplete,
          current_step: onboardingComplete ? 3 : 0,
          completed: onboardingComplete,
          skipped: false,
          steps_completed: [],
          user_name: '',
          assistant_name: 'Ori',
          timezone: 'UTC'
        })
      })
    );
    await page.route('**/api/settings/workspace-root', async route => {
      const confirmed = route.request().method() === 'POST';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: confirmed || undefined,
          workspace_root: confirmed ? '/tmp/paf-workspaces' : '',
          effective_workspace_root: '/tmp/paf-workspaces',
          default_workspace_root: '/tmp/paf-workspaces',
          source: confirmed ? 'settings' : 'unconfirmed',
          confirmed
        })
      });
    });
    await page.route('**/api/onboarding/names', async route => {
      const body = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user_name: body.user_name || '', assistant_name: 'Ori' })
      });
    });
    await page.route('**/api/onboarding/timezone', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"timezone":"UTC"}' })
    );
    await page.route('**/api/onboarding/step', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' })
    );
    await page.route('**/api/onboarding/complete', async route => {
      onboardingComplete = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"success":true}'
      });
    });
    await page.route('**/api/providers', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"providers":[]}' })
    );
    await page.route('**/api/project-templates', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"templates":[]}' })
    );
    // A real hire creates the identity immediately, so assistant_id/display_name
    // are populated from the moment relationshipState leaves needs_hire — only
    // the HQ fields wait for a confirmed Build My HQ.
    const hired = () => relationshipState !== 'needs_hire';
    const active = () => relationshipState === 'active';
    const nextAction = () =>
      relationshipState === 'needs_hire'
        ? 'hire'
        : relationshipState === 'needs_hq'
          ? 'build_hq'
          : 'ask';
    await page.route('**/api/personal-assistant', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            state: relationshipState,
            state_version: relationshipVersion,
            next_action: nextAction(),
            assistant_id: hired() ? 'assistant-1' : undefined,
            display_name: hired() ? 'Atlas' : undefined,
            global_agent_profile_name: hired() ? 'Atlas' : undefined,
            hq_workspace_id: active() ? 'hq-1' : undefined,
            hq_entry_agent_instance_id: active() ? 'entry-1' : undefined,
            first_assignment_status: firstAssignmentCompleted ? 'completed' : 'not_started',
            daily_brief: active()
              ? { timezone: 'UTC', schedule_days: ['mon'], schedule_time: '08:00' }
              : undefined,
            availability: {
              model: { status: 'not_configured', available: false },
              calendar: { status: 'not_configured', available: false },
              email: { status: 'not_configured', available: false }
            }
          }
        })
      })
    );
    // The simulated hire never reaches the backing server. Its Today response
    // must follow the same relationship when the drawer opens after a reload.
    await page.route('**/api/personal-assistant/today', route =>
      route.fulfill({
        json: {
          today: {
            state: relationshipState,
            relationship_state: relationshipState,
            display_name: hired() ? 'Atlas' : undefined,
            hq_workspace_id: active() ? 'hq-1' : undefined,
            model: { status: 'not_configured', available: false }
          }
        }
      })
    );
    // The preset's model block: one provider with a recommended model.
    await page.route('**/api/providers', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          providers: [{ name: 'openai', display_name: 'OpenAI', available: true }]
        })
      })
    );
    await page.route('**/api/settings/available-models?provider=openai', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          provider: 'openai',
          approved_memory_allowed: false,
          available: true,
          model_options: [{ id: 'gpt-small', label: 'Small', recommended: true }]
        })
      })
    );
    await page.route('**/api/personal-assistant/hire', async route => {
      hireCalls += 1;
      hireBody = route.request().postDataJSON();
      relationshipVersion += 1;
      relationshipState = 'needs_hq';
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            status: 'awaiting_hq',
            state: 'needs_hq',
            next_action: 'build_hq',
            assistant_id: 'assistant-1',
            display_name: 'Atlas',
            global_agent_profile_name: 'Atlas',
            state_version: relationshipVersion,
            first_assignment_status: 'not_started',
            resumed: false
          }
        })
      });
    });
    // The guided quest's sole consequence. The client supplies no assistant,
    // profile, or workspace identity — only the bounded form fields plus a
    // request id and the current version.
    await page.route('**/api/personal-assistant/hq', async route => {
      hqSetupCalls += 1;
      relationshipVersion += 1;
      relationshipState = 'active';
      hqValid = true;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            status: 'active',
            state: 'active',
            next_action: 'ask',
            assistant_id: 'assistant-1',
            display_name: 'Atlas',
            global_agent_profile_name: 'Atlas',
            hq_workspace_id: 'hq-1',
            hq_entry_agent_instance_id: 'entry-1',
            state_version: relationshipVersion,
            first_assignment_status: 'not_started',
            daily_brief: { timezone: 'UTC', schedule_days: ['mon'], schedule_time: '08:00' },
            resumed: false
          }
        })
      });
    });
    await page.route('**/api/personal-hq/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: {
            user_id: 'local',
            valid: hqValid,
            workspace_id: hqValid ? 'hq-1' : undefined,
            hq_onboarding_state: hqValid ? 'completed' : hqQuestDeferred ? 'skipped' : 'unseen'
          }
        })
      })
    );
    await page.route('**/api/personal-hq/onboarding-state', async route => {
      const body = route.request().postDataJSON();
      if (body && body.state === 'skipped') hqQuestDeferred = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"success":true}'
      });
    });
    await page.route('**/api/progression', route => {
      // The Quests list, as the server resolves it: one list of firsts, no
      // tiers. Meet your assistant is the hire. The HQ is a lock, not a quest:
      // until it is built, what needs it waits "After you build your HQ" and
      // carries the fix the server names. "Show your assistant a folder" is
      // already done here so this journey stays about the plan branch of
      // "Plan my first day", which is what a plan-focused hire gets.
      const lock = active()
        ? {}
        : {
            locked: true,
            locked_reason: 'After you build your HQ',
            locked_action: { kind: 'hq_card', label: 'Build My HQ' }
          };
      const missions: any[] = [
        {
          id: 'pa-meet-assistant',
          order: 1,
          section: 'firsts',
          title: 'Meet your assistant',
          why: 'Your assistant is the one agent that owns your ongoing work. Make them yours.',
          status: hired() ? 'completed' : 'available',
          reward_craft: 7,
          action_url: '/?quest=meet-assistant',
          action_label: 'Start',
          optional: false
        },
        {
          id: 'pa-show-folder',
          order: 2,
          section: 'firsts',
          title: 'Show your assistant a folder',
          why: 'Point Ori at a folder and it will tell you what it can do with it.',
          status: active() ? 'completed' : 'available',
          reward_craft: 7,
          action_url: '/?quest=show-folder',
          action_label: 'Start',
          optional: true,
          ...lock
        },
        {
          id: 'pa-connect-source',
          order: 3,
          section: 'firsts',
          title: 'Plan my first day',
          why: 'Prepare a useful Daily Brief.',
          status: firstAssignmentCompleted
            ? 'completed'
            : firstQuestDeferred
              ? 'skipped'
              : 'available',
          reward_craft: 7,
          action_url: '/?quest=plan-first-day',
          action_label: 'Start',
          optional: true,
          ...lock
        },
        {
          id: 'pa-first-brief',
          order: 4,
          section: 'firsts',
          title: 'Read your first Daily Brief',
          why: 'Ori pulls your priorities into one morning brief.',
          status: 'available',
          reward_craft: 7,
          action_url: '/?panel=today',
          action_label: 'Open Daily Brief',
          optional: true,
          ...lock
        }
      ];
      // Next up, by the server's rule: the first open quest that can start; one
      // put off only when none can; else the first lock that has a fix.
      const nextQuest =
        missions.find(m => m.status === 'available' && !m.locked) ??
        missions.find(m => m.status === 'skipped' && !m.locked) ??
        missions.find(m => m.status !== 'completed' && m.locked && m.locked_action) ??
        null;
      const completed = missions.filter(m => m.status === 'completed').length;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          total_count: missions.length,
          completed_count: completed,
          all_complete: completed === missions.length,
          dismissed: false,
          next_quest: nextQuest,
          missions
        })
      });
    });
    await page.route('**/api/progression/skip', async route => {
      const body = route.request().postDataJSON();
      if (body && body.quest_id === 'pa-connect-source') firstQuestDeferred = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"success":true}'
      });
    });
    await page.route('**/api/personal-assistant/first-assignment', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          first_assignment: {
            state_version: relationshipVersion,
            status: currentPreview ? 'previewed' : '',
            preview: currentPreview
          }
        })
      })
    );
    await page.route('**/api/personal-assistant/first-assignment/preview', async route => {
      const body = route.request().postDataJSON();
      previewVersion += 1;
      relationshipVersion += 1;
      previewId = `preview-${previewVersion}`;
      const items = body.rows.map((row: any, index: number) => ({
        id: `${previewId}-item-${index}`,
        input_type: row.type,
        record_type:
          row.type === 'priority' || (row.type === 'fixed_commitment' && row.action)
            ? 'ticket'
            : 'follow_up',
        category:
          row.type === 'priority'
            ? 'today_priority'
            : row.type === 'fixed_commitment'
              ? row.action
                ? 'fixed_commitment_action'
                : 'needs_decision'
              : row.type,
        state: row.type === 'priority' || row.action ? 'ready' : 'active',
        title: row.action || row.title,
        detail:
          row.type === 'fixed_commitment' && row.action ? `Fixed commitment: ${row.title}` : '',
        counterparty: row.counterparty || '',
        due: row.due || '',
        awaiting_execution_intent: row.type === 'priority' || Boolean(row.action)
      }));
      currentPreview = {
        preview_id: previewId,
        assignment_version: previewVersion,
        payload_hash: `hash-${previewVersion}`,
        items,
        count: items.length
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          first_assignment: {
            preview: currentPreview,
            state_version: relationshipVersion,
            first_assignment_status: 'previewed'
          }
        })
      });
    });
    await page.route('**/api/personal-assistant/first-assignment/apply', async route => {
      applyCalls += 1;
      const body = route.request().postDataJSON();
      expect(body.preview_id).toBe(previewId);
      expect(body.preview_version).toBe(previewVersion);
      await new Promise(resolve => setTimeout(resolve, 350));
      relationshipVersion += 2;
      firstAssignmentCompleted = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          first_assignment: {
            preview_id: previewId,
            assignment_version: previewVersion + 4,
            state_version: relationshipVersion,
            status: 'completed',
            applied_count: currentPreview.items.length,
            total_count: currentPreview.items.length,
            outcome: 'complete',
            retryable: false,
            created_canonical_refs: [
              { kind: 'ticket', workspace_id: 'hq-1', id: 'ticket-1' },
              { kind: 'follow_up', workspace_id: 'hq-1', id: 'followup-1' }
            ],
            brief: {
              request_id: 'brief-request-1',
              revision_id: 'brief-revision-1',
              status: 'succeeded',
              route: '/api/personal-hq/brief/current',
              top_items: [
                {
                  title: 'Review the launch',
                  ref: { workspace_id: 'hq-1', entity_type: 'task', entity_id: 'ticket-1' }
                },
                {
                  title: 'Send Maya the draft',
                  ref: { workspace_id: 'hq-1', entity_type: 'follow_up', entity_id: 'followup-1' }
                }
              ],
              next_scheduled_check_in: '2026-10-21T08:00:00Z'
            }
          }
        })
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.locator('#onboardingModal')).toBeVisible();
    // Onboarding is Welcome only. Neither the hire nor the model is in the modal.
    await expect(page.locator('#onboardingStepLabel')).toHaveText('Step 1 of 1');
    await expect(page.locator('#pafHireBtn')).toHaveCount(0);
    await page.locator('#onboardingUserName').fill('Jordan');
    await page.locator('#welcomeNextBtn').click();
    await expect(page.locator('#onboardingModal')).toBeHidden();
    await expect.poll(() => onboardingComplete).toBe(true);
    expect(hireCalls).toBe(0);

    // The modal hands over to Home itself: no dimmed briefing or seven-click
    // walkthrough. The empty map's welcome card carries Mission 01's one step
    // (assistant-hq-onboarding 1.3, 2.4).
    const layer = page.locator('#oriSpotlight');
    await expect(page).toHaveURL(url => !url.search.includes('quest='));
    const welcome = page.locator('#cockpitWelcome [data-home-welcome]');
    await expect(welcome).toBeVisible();
    await expect(layer).toHaveCount(0);
    await expect(page.locator('#oriGuidePanel')).toBeHidden();
    await welcome.locator('[data-home-welcome-action="primary"]').click();

    // Meet opens the personal-assistant configuration directly: no Agents nav
    // entry, New Agent or Hire to find first, and no callout over the form.
    await page.waitForURL(url => url.pathname === '/agents');
    await expect(page.locator('#addAgentModal')).toBeVisible();
    await expect(page.locator('#cr-name')).toBeFocused();
    await expect(page.locator('#oriSpotlight .ori-spotlight__callout')).toHaveCount(0);
    for (const absent of ['#cr-role', '#cr-description']) {
      await expect(page.locator(absent)).toHaveCount(0);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      )
    ).toBe(false);
    // The face and the name lead, then the model, all without opening
    // anything. Focus and this week wait behind one disclosure, defaults set.
    await expect(page.locator('#cr-appearance-character-choose')).toBeVisible();
    await expect(page.locator('#cr-model')).toBeVisible();
    await expect(page.locator('#cr-model')).toHaveValue('gpt-small');
    const more = page.locator('#cr-more');
    await expect(more).not.toHaveAttribute('open', '');
    await expect(page.locator('#cr-focus-group')).toBeHidden();
    await page.locator('#cr-name').fill('Atlas');
    await more.locator('summary').click();
    await expect(page.locator('#cr-focus-group')).toBeVisible();
    await page.locator('#cr-focus-group input[value="prepare_for_meetings"]').check();
    await page.locator('#cr-mandate').fill('Keep the week realistic.');
    await page.locator('#cr-model').selectOption('gpt-small');
    await expect(page.locator('#cr-model-memory')).toContainText(
      'Sharing approved facts with OpenAI is off'
    );
    expect(hireCalls).toBe(0);
    await page.locator('#createSubmit').click();

    // One hire, with what the preset collected, then back to Home.
    await page.waitForURL(url => url.pathname === '/');
    expect(hireCalls).toBe(1);
    expect(memoryRequests).toEqual([]);
    expect(hireBody).not.toHaveProperty('memory');
    expect(hireBody.display_name).toBe('Atlas');
    expect(hireBody.mandate).toBe('Keep the week realistic.');
    expect(hireBody.focus_areas).toContain('prepare_for_meetings');
    expect(hireBody.model).toEqual({
      provider: 'openai',
      model: 'gpt-small',
      reasoning_effort: ''
    });
    expect(hireBody.request_id).toBeTruthy();
    expect(relationshipState).toBe('needs_hq');
    expect(hqSetupCalls).toBe(0);

    // The hand-over survives a closed landing and reload. The first press
    // shows the card; the Map quest remains an explicitly chosen alternate.
    const launcher = page.locator('#personalAssistantLauncher');
    await expect(launcher).toHaveAccessibleName(/Has a plan for your HQ.*Unread HQ plan/);
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    await page.reload();
    await expect(launcher).toHaveAccessibleName(/Has a plan for your HQ.*Unread HQ plan/);
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    await launcher.click();
    await expect(page.locator('#personalAssistantHQCard')).toBeVisible();
    await expect(page.locator('#personalAssistantHQEyebrow')).toHaveText('✓ Meet your assistant');
    await page.locator('#personalAssistantClose').click();
    await expect(layer).toBeHidden();
    await page.goto('/?quest=build-hq');
    const hqBriefing = layer.locator('.ori-spotlight__briefing');
    if (await hqBriefing.isVisible()) {
      await expect(hqBriefing.locator('.ori-spotlight__greeting')).toHaveText(
        'That’s your assistant. Now let’s give them a home.'
      );
      await expect(hqBriefing.locator('.ori-spotlight__step')).toHaveCount(3);
      await hqBriefing.locator('[data-ori-spotlight="start"]').press('Enter');
    }
    await expect(page.locator('#oriGuidePanel')).toBeHidden();

    // Step 1: the Map dimmed around the reserved site.
    await expect(layer).toHaveAttribute('data-mode', 'spotlight');
    await expect(layer.locator('.ori-spotlight__callout-step')).toHaveText('Step 1 of 3');
    const hqSite = page.locator('[data-hq-site]');
    await expect(hqSite).toBeVisible();
    // The Map re-mounts the site a few frames after Ori focuses it; focus must
    // survive that, or a keyboard user is left on <body>.
    await expect(hqSite).toBeFocused();
    await page.waitForTimeout(500);
    await expect(hqSite).toBeFocused();
    expect(relationshipState).toBe('needs_hq');

    // The user selects the site with the keyboard — never the walkthrough.
    await hqSite.press('Enter');

    // Step 2: the context dialog is open; Ori highlights Build My HQ. On a
    // phone the dialog fills the width, with no room beside it for Ori's
    // callout, so the rest of the walkthrough is in Ori's panel.
    await expect(layer).toHaveCount(0);
    const buildAction = page.locator('[data-hq-action="build"]');
    await expect(buildAction).toBeVisible();
    await expect(page.locator('#oriGuideReply')).toContainText('open Build My HQ');
    await expect(page.locator('#oriGuideReply')).toContainText('Step 2 of 3');
    expect(hqSetupCalls).toBe(0);

    await buildAction.click();

    // Step 3: the existing form owns editing and confirmation from here.
    await expect(page.locator('#hqBuildModal')).toBeVisible();
    await expect(page.locator('#oriGuideReply')).toContainText(
      'Nothing is created until you confirm'
    );
    await expect(page.locator('#hqBuildAssistantIntro')).toContainText('Atlas');
    expect(hqSetupCalls).toBe(0);

    await page.locator('#hqBuildName').fill('Command Post');
    await page.locator('#hqBuildSubmitBtn').click();

    await expect.poll(() => hqSetupCalls).toBe(1);
    expect(relationshipState).toBe('active');
    await expect(page.locator('#hqBuildModal')).toBeHidden();

    await expect(page.locator('#cockpitQuestsToggle')).toBeVisible();
    await page.locator('#cockpitQuestsToggle').click();
    await expect(page.locator('[data-role="first-mission-title"]')).toHaveText('Plan my first day');
    await expect(page.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
    // The hire and the folder are done; the plan and the brief are open.
    await expect(page.locator('#cockpitQuestsToggle')).toContainText('· 2/4');
    await page.locator('[data-role="first-mission-action"]').click();

    await expect(page.locator('#onboardingPersonalAssistantAssignment')).toBeVisible();
    await expect(page.locator('[data-paf-assignment-step="0"]')).toBeFocused();
    await expect(page.locator('#pafAssignmentStepLabel')).toContainText('Quest step 1 of 4');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      )
    ).toBe(false);
    await page.locator('#pafAssignmentBackBtn').click();
    await expect(page.locator('#onboardingModal')).toBeHidden();
    await page.locator('#cockpitQuestsToggle').click();
    // A deferred quest never blocks the next one: Next up moves on to the
    // brief, and the deferred plan is an ordinary open row beneath, still a link
    // that starts it (no "Skipped" label, no Resume, no Skip).
    await expect(page.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
    await expect(page.locator('[data-role="first-mission-title"]')).toHaveText(
      'Read your first Daily Brief'
    );
    await expect(page.locator('[data-role="first-mission-status"]')).toBeHidden();
    const deferredRow = page
      .locator('[data-role="quests"] .quest-item')
      .filter({ hasText: 'Plan my first day' });
    await expect(deferredRow).toHaveCount(1);
    await expect(deferredRow).not.toContainText('Skipped');
    await expect(deferredRow.locator('.quest-resume')).toHaveCount(0);
    await expect(deferredRow.getByRole('button')).toHaveCount(0);
    await expect(deferredRow.locator('a.quest-title')).toHaveAttribute(
      'href',
      '/?quest=plan-first-day'
    );
    await deferredRow.locator('a.quest-title').click();
    await expect(page.locator('#onboardingPersonalAssistantAssignment')).toBeVisible();
    await page.locator('#pafPriorityRows [data-field="title"]').first().fill('Review the launch');
    await page.locator('#pafPreviewAssignmentBtn').click();
    await expect(page.locator('[data-paf-assignment-step="1"]')).toBeFocused();
    await expect(page.locator('#pafAssignmentStepLabel')).toContainText('Quest step 2 of 4');
    await page.locator('#pafAssignmentBackBtn').click();
    await expect(page.locator('#pafPriorityRows [data-field="title"]').first()).toHaveValue(
      'Review the launch'
    );
    await page.locator('#pafPreviewAssignmentBtn').click();
    await page
      .locator('#pafCommitmentRows [data-paf-assignment-row="i_owe"] [data-field="title"]')
      .fill('Send Maya the draft');
    await page
      .locator('#pafCommitmentRows [data-paf-assignment-row="i_owe"] [data-field="counterparty"]')
      .fill('Maya');
    await page
      .locator('#pafCommitmentRows [data-paf-assignment-row="waiting_on"] [data-field="title"]')
      .fill('Design approval');
    await page.locator('#pafPreviewAssignmentBtn').click();
    await expect(page.locator('#pafAssignmentStepLabel')).toContainText('Quest step 3 of 4');
    await page.locator('#pafFixedRows [data-field="title"]').fill('Call at 15:00');
    await page.locator('#pafFixedRows [data-field="action"]').fill('Prepare call notes');
    await page.locator('#pafPreviewAssignmentBtn').click();

    await expect(page.locator('#pafAssignmentPreview')).toBeVisible();
    const originalPreviewId = previewId;
    await page
      .locator('#pafAssignmentPreviewRows [data-field="title"]')
      .first()
      .fill('Review launch plan');
    await page.locator('#pafReplacePreviewBtn').click();
    await expect.poll(() => previewId).not.toBe(originalPreviewId);

    await page.locator('#pafAssignmentConfirm').check();
    await page.locator('#pafApplyAssignmentBtn').dblclick();
    await expect(page.locator('#pafAssignmentStatus')).toContainText('Generating');
    await expect(page.locator('#pafAssignmentResult')).toBeVisible();
    await expect(page.locator('#pafAssignmentResultSummary')).toContainText('saved');
    await expect(page.locator('#pafAssignmentResultItems')).toContainText('Review the launch');

    expect(applyCalls).toBe(1);
    expect(externalWrites).toEqual([]);
    expect(currentPreview.items.filter((item: any) => item.record_type === 'ticket')).toHaveLength(
      2
    );
    expect(
      currentPreview.items.filter((item: any) => item.record_type === 'follow_up')
    ).toHaveLength(2);
  });

  test('Map-first Home keeps Today on demand, Ori Help isolated, and handoff confirmable', async ({
    page
  }, testInfo) => {
    let assistantName = 'Atlas';
    let relationshipState = 'active';
    let stateVersion = 7;
    let rememberWrites = 0;
    let routeCalls = 0;
    let askCalls = 0;
    let emailOpsReadPartial = false;
    const briefConfig = {
      timezone: 'UTC',
      schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      schedule_time: '08:00',
      schedule_enabled: true,
      scope: 'all',
      selected_workspace_ids: [],
      include_future_workspaces: true,
      notify_on_ready: false,
      config_revision: 3,
      next_generation_at: '2026-09-01T08:00:00Z'
    };

    await page.route('**/api/onboarding/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          needs_onboarding: false,
          current_step: 4,
          completed: true,
          skipped: false,
          steps_completed: ['step-done']
        })
      })
    );
    await page.route('**/api/personal-hq/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: {
            valid: true,
            workspace_id: 'hq-1',
            workspace: { folder_slug: 'personal-hq' }
          }
        })
      })
    );
    await page.route('**/api/personal-hq/brief/config', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ config: briefConfig })
      })
    );
    await page.route('**/api/personal-hq/brief/current', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          revision: {
            local_date: new Date().toISOString().slice(0, 10),
            status: 'succeeded',
            generated_at: new Date().toISOString(),
            content_json: JSON.stringify({
              opening_summary: 'Your launch review is ready.',
              needs_attention: [
                {
                  title: "Waiting for Alex's signed agreement",
                  workspace_name: 'Email Ops',
                  reason: 'follow_up_stale',
                  ref: {
                    workspace_id: 'email-ops-1',
                    workspace_slug: 'email-ops',
                    entity_type: 'follow_up',
                    entity_id: 'follow-email-1'
                  }
                }
              ]
            })
          }
        })
      })
    );
    await page.route('**/api/personal-hq/brief/history', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ history: [{ local_date: '2026-09-01', status: 'succeeded' }] })
      })
    );
    await page.route('**/api/personal-assistant', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            state: relationshipState,
            state_version: stateVersion,
            assistant_id: 'assistant-stable',
            display_name: assistantName,
            hq_workspace_id: 'hq-1',
            mandate: 'Keep launch work visible.',
            focus_areas: ['plan_my_day'],
            daily_brief: briefConfig,
            appearance: { mode: 'generated', generated: { color: '#446688' } },
            availability: { model: { status: 'available', available: true } }
          }
        })
      })
    );
    await page.route('**/api/personal-assistant/capabilities', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          capabilities: {
            state: relationshipState,
            cards: [
              {
                key: 'email',
                label: 'Email',
                status: 'not_configured',
                can_read: 'Attention signals from linked email.',
                can_propose: 'Follow-ups and draft replies.',
                requires_confirmation:
                  'No external email write is mapped in Personal Assistant v1.',
                mapped_write: false,
                action_label: 'Set up email',
                action_route: '/settings#google-account'
              },
              {
                key: 'projects',
                label: 'Projects and workspaces',
                status: 'available',
                can_read: 'Bounded task and result summaries.',
                can_propose: 'Internal tasks and follow-ups.',
                requires_confirmation: 'Existing work gates apply.',
                mapped_write: true,
                action_label: 'Open workspace Map',
                action_route: '/'
              }
            ]
          }
        })
      })
    );
    await page.route('**/api/personal-assistant/working-agreement', async route => {
      const body = route.request().postDataJSON();
      briefConfig.timezone = body.timezone;
      briefConfig.schedule_days = body.schedule_days;
      briefConfig.schedule_time = body.schedule_time;
      briefConfig.schedule_enabled = body.schedule_enabled;
      briefConfig.scope = body.scope;
      briefConfig.selected_workspace_ids = body.selected_workspace_ids;
      briefConfig.include_future_workspaces = body.include_future_workspaces;
      briefConfig.notify_on_ready = body.notify_on_ready;
      briefConfig.config_revision += 1;
      stateVersion += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            state: relationshipState,
            state_version: stateVersion,
            assistant_id: 'assistant-stable',
            display_name: assistantName,
            hq_workspace_id: 'hq-1',
            mandate: body.mandate,
            focus_areas: body.focus_areas,
            daily_brief: briefConfig,
            availability: { model: { status: 'available', available: true } }
          }
        })
      });
    });
    await page.route('**/api/personal-assistant/rename', async route => {
      assistantName = String(route.request().postDataJSON()?.name || assistantName);
      stateVersion += 3;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            state: relationshipState,
            state_version: stateVersion,
            assistant_id: 'assistant-stable',
            display_name: assistantName,
            hq_workspace_id: 'hq-1',
            mandate: 'Keep launch work visible.',
            focus_areas: ['plan_my_day'],
            daily_brief: briefConfig,
            availability: { model: { status: 'available', available: true } }
          }
        })
      });
    });
    await page.route(/\/api\/personal-assistant\/(pause|resume)$/, async route => {
      relationshipState = route.request().url().endsWith('/pause') ? 'paused' : 'active';
      stateVersion += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          personal_assistant: {
            state: relationshipState,
            state_version: stateVersion,
            assistant_id: 'assistant-stable',
            display_name: assistantName,
            hq_workspace_id: 'hq-1',
            mandate: 'Keep launch work visible.',
            focus_areas: ['plan_my_day'],
            daily_brief: briefConfig,
            availability: { model: { status: 'available', available: true } }
          }
        })
      });
    });
    await page.route('**/api/personal-assistant/today', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          today: {
            state: relationshipState,
            relationship_state: relationshipState,
            display_name: assistantName,
            hq_workspace_id: 'hq-1',
            hq_workspace_slug: 'personal-hq',
            model: { status: 'available', available: true },
            brief: {
              health: { status: 'available' },
              revision_id: 'brief-1',
              opening_summary: 'Two confirmed items need attention.',
              items: []
            },
            decisions: {
              health: { status: emailOpsReadPartial ? 'partial' : 'available' },
              items: [
                {
                  id: 'follow-email-1',
                  kind: 'follow_up',
                  title: "Waiting for Alex's signed agreement",
                  attribution: 'Email Ops',
                  route: '/workspaces/email-ops?follow_up=follow-email-1'
                }
              ]
            },
            priorities: {
              health: { status: 'available' },
              items: [
                {
                  id: 'ticket-1',
                  kind: 'ticket',
                  title: 'Review launch plan',
                  route: '/workspaces/personal-hq?ticket=ticket-1'
                }
              ]
            },
            follow_ups: {
              health: { status: emailOpsReadPartial ? 'partial' : 'available' },
              items: [
                {
                  id: 'follow-email-1',
                  kind: 'follow_up',
                  title: "Waiting for Alex's signed agreement",
                  attribution: 'Email Ops',
                  route: '/workspaces/email-ops?follow_up=follow-email-1'
                },
                {
                  id: 'follow-hq-1',
                  kind: 'follow_up',
                  title: 'Confirm the launch room',
                  attribution: 'Personal HQ',
                  route: '/workspaces/personal-hq?follow_up=follow-hq-1'
                }
              ]
            },
            results: { health: { status: 'healthy_empty' }, items: [] },
            working_on: {
              health: { status: 'available' },
              items: [{ kind: 'hq_status', title: 'Personal HQ', route: '/workspaces/personal-hq' }]
            },
            needs_you: {
              health: { status: emailOpsReadPartial ? 'partial' : 'available' },
              items: [
                {
                  kind: 'ticket',
                  title: 'Review launch plan',
                  route: '/workspaces/personal-hq?ticket=ticket-1'
                },
                {
                  kind: 'follow_up',
                  title: "Waiting for Alex's signed agreement",
                  route: '/workspaces/email-ops?follow_up=follow-email-1'
                },
                {
                  kind: 'follow_up',
                  title: 'Confirm the launch room',
                  route: '/workspaces/personal-hq?follow_up=follow-hq-1'
                }
              ]
            },
            done: { health: { status: 'healthy_empty' }, items: [] },
            unavailable_sources: emailOpsReadPartial ? ['follow-ups', 'decisions'] : [],
            next_check_in: '2026-09-01T08:00:00Z',
            links: {
              personal_hq: '/workspaces/personal-hq',
              working_agreement: '/?personal-assistant=working-agreement',
              memory: '/workspaces/personal-hq#memory',
              advanced: '/agents'
            }
          }
        })
      })
    );
    await page.route('**/api/ori-guide', async route => {
      const question = String(route.request().postDataJSON()?.question || '');
      const work = /^create|^send|^draft/i.test(question);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          work
            ? {
                status: 'answered',
                topic_key: 'workspace-manager',
                answer: 'That is personal work. Review the handoff before sending it.',
                actions: [{ type: 'handoff', label: 'Send this as work', handoff_text: question }]
              }
            : {
                status: 'answered',
                topic_key: 'settings',
                location: 'Home',
                answer: 'Settings contains global configuration.',
                actions: [
                  {
                    type: 'navigate',
                    label: 'Open Settings',
                    href: '/settings',
                    nav_key: 'settings'
                  }
                ]
              }
        )
      });
    });
    await page.route('**/api/home-assistant/route', route => {
      routeCalls += 1;
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          intent: 'app_introspection',
          intent_label: 'current work',
          routing_policy: 'assistant_only',
          context_mode: 'direct',
          handoff_policy: 'assistant',
          matched_agent: assistantName,
          requires_creation: false,
          workspace_recommended: false,
          route_mode: 'home_inline',
          target_surface: 'current',
          assistant_name: assistantName,
          personal_assistant_state: relationshipState
        })
      });
    });
    await page.route('**/api/home-assistant/ask', route => {
      askCalls += 1;
      const body = route.request().postDataJSON() || {};
      if (body.confirmed_action?.type === 'remember') {
        rememberWrites += 1;
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            response: 'Saved that explicit memory.',
            intent: 'app_introspection',
            identity: {
              display_name: assistantName,
              role: 'Personal Assistant',
              state: relationshipState
            },
            actions: [
              {
                id: 'open-saved-memory',
                type: 'navigate',
                label: 'Review saved memory',
                href: '/workspaces/personal-hq#memory'
              }
            ]
          })
        });
        return;
      }
      if (
        String(body.prompt || '')
          .toLowerCase()
          .startsWith('remember that ')
      ) {
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            response: 'Review this memory before saving it.',
            intent: 'app_introspection',
            identity: {
              display_name: assistantName,
              role: 'Personal Assistant',
              state: relationshipState
            },
            requires_confirmation: true,
            confirmation: {
              action_id: 'remember-explicit',
              action_type: 'remember',
              summary: 'Remember “Friday launches need a Thursday review” in Personal HQ Memory?',
              arguments: {
                state_version: stateVersion,
                destination: 'personal_hq',
                text: 'Friday launches need a Thursday review'
              }
            }
          })
        });
        return;
      }
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          response: 'Your launch review is ready.',
          intent: 'app_introspection',
          identity: {
            display_name: assistantName,
            role: 'Personal Assistant',
            state: relationshipState
          },
          actions: []
        })
      });
    });

    await page.goto('/');
    await expect(page.locator('#personalAssistantToday')).toBeHidden();
    await expect(page.locator('.ws-map-canvas[data-ws-map-viewport]')).toBeInViewport();

    const closedLayout = await page.evaluate(() => {
      const cockpit = document.getElementById('homeCockpit')!.getBoundingClientRect();
      return {
        cockpit: { x: cockpit.x, y: cockpit.y, width: cockpit.width, height: cockpit.height },
        viewportHeight: window.innerHeight,
        documentHeight: document.documentElement.scrollHeight,
        bodyHeight: document.body.scrollHeight,
        mainOverflow: getComputedStyle(document.querySelector('.home-command-main')!).overflow,
        camera: window.OriWorkspaceMap?.getCamera?.() || null,
        selectedWorkspace:
          document.querySelector('.ws-map-tile.is-selected')?.getAttribute('data-workspace-id') ||
          null
      };
    });
    expect(closedLayout.documentHeight).toBeLessThanOrEqual(closedLayout.viewportHeight + 2);
    expect(closedLayout.bodyHeight).toBeLessThanOrEqual(closedLayout.viewportHeight + 2);
    expect(closedLayout.mainOverflow).toBe('hidden');

    await expect(page.locator('#personalAssistantLauncher')).toBeVisible();
    await expect(page.locator('#personalAssistantLauncherName')).toHaveText('Atlas');
    await expect(page.locator('#personalAssistantLauncherAvatar .agent-avatar')).toHaveCount(1);
    await page.locator('#personalAssistantLauncher').click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    // One view: no tabs, and the composer is ready the moment the drawer opens.
    await expect(page.locator('#personalAssistantPanel [role="tab"]')).toHaveCount(0);
    await expect(page.locator('#personalAssistantInput')).toBeFocused();
    await expect(page.locator('#personalAssistantToday')).toBeVisible();
    await expect(page.locator('#personalAssistantTodayTitle')).toHaveText('Today from Atlas');
    // The header says when the next check-in is, in place of the fixed role.
    await expect(page.locator('#personalAssistantCheckIn')).not.toHaveText('Personal Assistant');
    await expect(page.locator('#personalAssistantCheckIn')).toContainText(
      /Next check-in|No check-in scheduled/
    );
    // Ready attention is compact until the user explicitly asks for it.
    await expect(page.locator('#personalAssistantTodaySections')).toBeHidden();
    await expect(page.locator('#personalAssistantTodayStrip')).toContainText('Needs you ·');
    await page.locator('#personalAssistantTodayStripToggle').click();
    await expect(page.locator('#personalAssistantNeedsYouItems')).toContainText(
      'Review launch plan'
    );
    await expect(
      page.locator('#personalAssistantNeedsYouItems a').filter({ hasText: 'Waiting for Alex' })
    ).toHaveAttribute('href', '/workspaces/email-ops?follow_up=follow-email-1');
    // The full Daily Brief is not in the drawer. One row stands for it and
    // links to the Daily Brief station in My HQ, where the brief is read.
    await expect(page.locator('#homeDailyBrief')).toHaveCount(0);
    const briefRow = page.locator('#personalAssistantBriefRow');
    await expect(briefRow).toBeVisible();
    await expect(briefRow).toContainText("Today's brief");
    await expect(briefRow).toContainText('ready since');
    await expect(briefRow).toContainText('Open in My HQ');
    await expect(briefRow).toHaveAttribute('href', '/workspaces/personal-hq?station=daily-brief');
    await page.screenshot({ path: testInfo.outputPath('today-email-ops-owner-links.png') });
    await expect(page.locator('#personalAssistantTodayHQ')).toHaveAttribute(
      'href',
      '/workspaces/personal-hq'
    );
    const openState = await page.evaluate(() => {
      const cockpit = document.getElementById('homeCockpit')!.getBoundingClientRect();
      return {
        cockpit: { x: cockpit.x, y: cockpit.y, width: cockpit.width, height: cockpit.height },
        camera: window.OriWorkspaceMap?.getCamera?.() || null,
        selectedWorkspace:
          document.querySelector('.ws-map-tile.is-selected')?.getAttribute('data-workspace-id') ||
          null
      };
    });
    expect(openState.cockpit).toEqual(closedLayout.cockpit);
    expect(openState.camera).toEqual(closedLayout.camera);
    expect(openState.selectedWorkspace).toBe(closedLayout.selectedWorkspace);

    // The More menu is the topmost surface while it is open. Escape closes only
    // it, leaves the drawer open, and returns focus to the menu's button; a
    // second Escape closes the drawer and returns focus to the launcher.
    const more = page.locator('#personalAssistantMore > summary');
    await more.click();
    await expect(page.locator('#personalAssistantTodayAgreement')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#personalAssistantTodayAgreement')).toBeHidden();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(more).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    await expect(page.locator('#personalAssistantLauncher')).toBeFocused();

    await page.locator('#oriGuideLauncher').click();
    await expect(page.locator('#oriGuidePanel')).toBeVisible();
    await expect(page.locator('#oriGuideTitle')).toHaveText('Help');
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();

    await page.locator('#oriGuideInput').fill('Where are global settings?');
    await page.locator('#oriGuideSend').click();
    await expect(page.locator('#oriGuideReply')).toContainText('Settings contains');

    const handoffText = 'Create a launch review for Friday';
    await page.locator('#oriGuideInput').fill(handoffText);
    await page.locator('#oriGuideSend').click();
    await expect(page.getByRole('button', { name: 'Open Atlas', exact: true })).toBeVisible();
    expect(routeCalls).toBe(0);
    await page.getByRole('button', { name: 'Open Atlas', exact: true }).click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(page.locator('#oriGuidePanel')).toBeHidden();
    await expect(page.locator('#personalAssistantInput')).toBeFocused();
    await expect(page.locator('#personalAssistantInput')).toHaveValue(handoffText);
    expect(routeCalls).toBe(0);

    // Cancel once: closing the panel keeps this only as an assistant draft and
    // never routes it. Help's search and reviewed answer stay in Help.
    await page.locator('#personalAssistantClose').click();
    expect(routeCalls).toBe(0);
    await page.locator('#personalAssistantLauncher').click();
    // The draft is still in the composer, which is right there with focus.
    await expect(page.locator('#personalAssistantInput')).toBeFocused();
    await expect(page.locator('#personalAssistantInput')).toHaveValue(handoffText);
    await expect(page.locator('#personalAssistantPanel #oriGuideActivity')).toHaveCount(0);
    await expect(page.locator('#oriGuidePanel #homeAssistantConversation')).toHaveCount(0);

    await page.locator('#personalAssistantSend').click();
    await expect.poll(() => routeCalls).toBe(1);
    await expect.poll(() => askCalls).toBe(1);
    await page.locator('#personalAssistantClose').click();

    // Working agreement edits reuse canonical schedule values, rename the same
    // stable identity, and survive reload.
    await page.locator('#personalAssistantLauncher').click();
    await page.locator('#personalAssistantMore > summary').click();
    await page.locator('#personalAssistantTodayAgreement').click();
    await expect(page.locator('#personalAssistantContinuity')).toBeVisible();
    await expect(page.locator('#personalAssistantCapabilities')).toContainText(
      'No external email write is mapped in Personal Assistant v1'
    );
    await page.locator('#personalAssistantContinuityName').fill('Nova');
    await page
      .locator('#personalAssistantContinuityMandate')
      .fill('Keep launch decisions visible.');
    await page.locator('#personalAssistantContinuityTimezone').fill('America/New_York');
    await page.locator('#personalAssistantContinuityTime').fill('09:15');
    await page.locator('#personalAssistantContinuityScope').selectOption('personal_hq');
    await page.locator('#personalAssistantContinuityFuture').uncheck();
    await page.locator('#personalAssistantContinuitySave').click();
    await expect(page.locator('#personalAssistantContinuityStatus')).toContainText(
      'Working agreement saved'
    );
    await expect(page.locator('#personalAssistantLauncherName')).toHaveText('Nova');
    expect(briefConfig.schedule_enabled).toBe(true);
    expect(briefConfig.schedule_time).toBe('09:15');
    expect(briefConfig.scope).toBe('selected');
    expect(briefConfig.selected_workspace_ids).toEqual(['hq-1']);
    expect(briefConfig.include_future_workspaces).toBe(false);

    await page.reload();
    await expect(page.locator('#personalAssistantLauncherName')).toHaveText('Nova');
    await page.locator('#personalAssistantLauncher').click();
    await page.locator('#personalAssistantMore > summary').click();
    await page.locator('#personalAssistantTodayAgreement').click();
    await expect(page.locator('#personalAssistantContinuityName')).toHaveValue('Nova');
    await page.locator('#personalAssistantContinuityPause').click();
    await expect(page.locator('#personalAssistantContinuityStatus')).toContainText(
      'Your schedule, history, memory, connections, and permissions were preserved'
    );
    expect(relationshipState).toBe('paused');
    expect(briefConfig.schedule_enabled).toBe(true);
    await page.locator('#personalAssistantContinuityPause').click();
    await expect(page.locator('#personalAssistantContinuityStatus')).toContainText(
      'Resumed with the preserved Daily Brief rhythm'
    );
    expect(relationshipState).toBe('active');
    // Closing the working agreement goes back to the drawer it was opened from.
    await page.locator('#personalAssistantContinuityClose').click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(page.locator('#personalAssistantInput')).toBeFocused();

    // Explicit memory is confirmation-gated. Cancel once, then confirm exactly
    // once; ordinary Help never receives or executes this action.
    await page
      .locator('#personalAssistantInput')
      .fill('remember that Friday launches need a Thursday review');
    await page.locator('#personalAssistantSend').click();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(rememberWrites).toBe(0);
    await page
      .locator('#personalAssistantInput')
      .fill('remember that Friday launches need a Thursday review');
    await page.locator('#personalAssistantSend').click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(() => rememberWrites).toBe(1);
    await expect(page.getByRole('button', { name: 'Review saved memory' })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    ).toBe(true);

    // One owner read can fail without suppressing the verified cross-workspace
    // card or silently presenting the section as fully healthy.
    emailOpsReadPartial = true;
    await page.reload();
    // The tab-local open presentation is restored; the launcher is hidden
    // while the same drawer is open, including on narrow screens.
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(page.locator('#personalAssistantTodayFooter')).toContainText(
      "Couldn't read: follow-ups, decisions."
    );
    await expect(page.locator('#personalAssistantNeedsYouItems')).toContainText(
      "Waiting for Alex's signed agreement"
    );
    await expect(page.locator('#personalAssistantNeedsYouItems')).toContainText(
      'Confirm the launch room'
    );
    await expect(page.locator('#personalAssistantPanel')).not.toContainText('Source unavailable');
    const todayText = await page.locator('#personalAssistantToday').innerText();
    expect(todayText).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/);
    expect(todayText).not.toContain('Source unavailable');
    await expect(page.locator('#personalAssistantTodaySections')).toBeHidden();
    await page.locator('#personalAssistantTodayStripToggle').click();
    await page.locator('#personalAssistantNeedsYouQueue > summary').click();
    await expect(page.locator('#personalAssistantNeedsYouItems')).toBeVisible();
    await page.locator('#personalAssistantNeedsYouItems').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('today-email-ops-partial.png') });
  });

  test('Email Ops owner route focuses and completes the exact canonical follow-up', async ({
    page
  }, testInfo) => {
    let rows = [
      {
        id: 'follow-email-1',
        workspace_id: 'email-ops-1',
        user_id: 'local',
        source: 'manual',
        status: 'active',
        title: "Waiting for Alex's signed agreement",
        detail: 'Expected by Friday',
        counterparty: 'Alex',
        category: 'waiting_on'
      },
      {
        id: 'follow-email-2',
        workspace_id: 'email-ops-1',
        user_id: 'local',
        source: 'manual',
        status: 'active',
        title: 'Send the revised timeline',
        category: 'you_owe'
      }
    ];
    let completedID = '';

    await page.route(/\/workspaces\/email-ops\?follow_up=follow-email-1$/, route =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html>
          <html><head><link rel="stylesheet" href="/css/workspace-hub.css"></head>
          <body data-workspace-id="email-ops-1" style="--primary-color:#176b4d;--primary-light:rgba(23,107,77,.2);--border-color:#c7bda8;--radius-md:10px;--bg-secondary:#fffaf0;--text-primary:#26372d;--text-secondary:#68756d;background:#f4efe4;padding:2rem">
            <main style="max-width:760px;margin:auto"><section id="workspaceFollowupMount" class="workspace-followup-mount" style="background:#fffdf8;border:1px solid #c7bda8;border-radius:12px;padding:1.25rem" hidden></section></main>
            <script>window.currentWorkspaceId = 'email-ops-1';</script>
            <script type="module" src="/js/modules/workspace-followups.js"></script>
          </body></html>`
      })
    );
    await page.route('**/api/workspaces/email-ops-1/followups', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ followups: rows })
      })
    );
    await page.route('**/api/personal-hq/followups/complete', async route => {
      completedID = String(route.request().postDataJSON()?.id || '');
      rows = rows.filter(row => row.id !== completedID);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ followup: { id: completedID, status: 'completed' } })
      });
    });

    await page.goto('/workspaces/email-ops?follow_up=follow-email-1');
    const selected = page.locator('[data-followup-id="follow-email-1"]');
    await expect(selected).toBeFocused();
    await expect(selected).toHaveClass(/is-deep-linked/);
    await expect(selected).toHaveAttribute(
      'aria-label',
      "Selected follow-up: Waiting for Alex's signed agreement"
    );
    await page.screenshot({ path: testInfo.outputPath('email-ops-exact-follow-up.png') });

    await selected.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => completedID).toBe('follow-email-1');
    await expect(page.locator('[data-followup-id="follow-email-1"]')).toHaveCount(0);
    await expect(page.locator('[data-followup-id="follow-email-2"]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('email-ops-after-completion.png') });
  });
});
