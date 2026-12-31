// The manager asks, in its own chat, what the names in Documents can't say.
//
// The questions, the answers and the review are drawn here and stay on this
// device until the owner saves them. No answer is a chat message. A saved guide
// goes to the manager's model with every chat here, so words the owner typed get
// the private records check when they save. Their own questions are sent as
// ordinary chat, which has that check already.
import { guideRequest } from './base-guide-request.js';
import { askAboutNames, namesToAskAbout } from './documents-chat-names.js';
import { reviewContent } from './documents-chat-review.js';
import { localThread } from './documents-chat-thread.js';
import { nameChoices } from './documents-request.js';
import {
  askFirst,
  explain,
  guideLimit,
  interview,
  mentions,
  namesOf,
  oneLine,
  openTopic,
  openTopics,
  plainTitle,
  reviewRows,
  sameMatter,
  settledTopics,
  size,
  skippedTopic
} from './documents-questions.js';

const numbers = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];
const amount = (n, thing) => `${numbers[n] || n} ${thing}${n === 1 ? '' : 's'}`;
const capital = text => text[0].toUpperCase() + text.slice(1);

// The host accepts a short plain title. A name can hold more than that.
export function titleFor(text, sections = [], names = []) {
  const named = list =>
    list.filter(name => mentions(text, name)).sort((a, b) => b.length - a.length)[0];
  const plain = plainTitle(named(names) || '');
  return named(sections) || Array.from(plain).slice(0, 80).join('') || 'How I work';
}

const talks = new Map();

// One conversation for each manager. The page draws its Overview again often,
// and must not lose an answer when it does.
export function documentsTalk(context) {
  const key = `${context.id}\n${context.manager.name}`;
  const talk = talks.get(key) || conversation(context.id, context.manager);
  talks.set(key, talk);
  talk.use(context);
  return talk;
}

function conversation(id, manager) {
  const fresh = () => ({
    talk: interview(),
    guesses: [],
    evidence: null,
    own: [],
    kept: new Map()
  });
  const panel = () => globalThis.PersonalAssistantPanel;
  const local = {
    workspaceId: id,
    manager: manager.name,
    placeholder: () => expects?.placeholder || '',
    take,
    draw,
    clear() {
      listen('');
      return thread.clear();
    }
  };
  const thread = localThread({ manager, shown: () => Boolean(panel()?.showsLocalTalk?.(local)) });
  const { node, button, primary, choice, group } = thread;
  const leftOut = nameChoices(`ori.documentsLook.leftOut.${id}`); // names not to send
  const drafts = {}; // edits in the guide window, while the owner looks in here
  const notes = new Map(); // the line under each answer
  let ctx = {};
  let state = null; // the guide as saved
  let round = fresh(); // what this visit asked and answered
  let expects = null; // what the message box is for, when it is not chat
  let open = null; // the card the owner acts on, and how to draw it again
  let doubt = null;
  let passing = '';
  let stop = () => {};
  let turn = 0;
  let arriving = false;
  let paint = () => {};

  const saved = () => state?.project_guide?.projects || [];
  const unsaved = () => round.own.length > 0 || round.talk.questions().some(round.talk.answered);
  const seeGuide = () => button('See my guide', () => ctx.openGuide());

  function listen(placeholder, use, remembering = false) {
    expects = placeholder ? { placeholder, use, remembering } : null;
    panel()?.setLocalTalk?.(local);
  }
  // `stale` cards say how things stood. They are drawn afresh, never resumed.
  function present(row, show, stale = false) {
    open = { row, show, stale };
    thread.focus(row);
  }
  function close(remove = false) {
    thread.remove(doubt);
    if (open?.row) (remove ? thread.remove : thread.settle)(open.row);
    open = null;
  }

  // How much is waiting, for the button that opens this.
  function changed() {
    const waiting = openTopics(state?.topics).filter(
      topic =>
        !round.talk
          .questions()
          .some(q => round.talk.answered(q) && sameMatter(namesOf(q), namesOf(topic.question)))
    ).length;
    paint(
      waiting
        ? `${waiting} ${waiting === 1 ? 'question' : 'questions'}`
        : unsaved()
          ? 'Not saved yet'
          : ''
    );
  }

  async function load() {
    const next = await guideRequest(id);
    if (next.manager !== manager.name || next.guide_file === 'unavailable')
      throw Error('Check the Documents workspace and its manager, then try again.');
    state = next;
    // A new answer takes the place of the words an earlier one left behind.
    for (const q of round.talk.questions().filter(q => !q.again))
      q.earlier = state.topics?.find(
        t => t.state === 'answered' && sameMatter(namesOf(t.question), namesOf(q))
      )?.question;
    changed();
  }
  function trouble(error, again) {
    present(
      thread.card(
        [
          node('p', `I couldn’t open your guide. ${error.status ? error.message : ''}`.trim()),
          group('row', button('Try again', again))
        ],
        'I couldn’t open your guide'
      ),
      again,
      true
    );
  }
  // A BASE.md the owner has not approved is never used, added to or replaced.
  function unapproved(then) {
    if (!['found', 'changed'].includes(state.guide_file)) return false;
    present(
      thread.card(
        [
          node(
            'p',
            state.guide_file === 'changed'
              ? 'BASE.md changed outside Ori, so I’m not using it. Check it first, then we can go on.'
              : 'This workspace already has a BASE.md. I won’t use it until you check it.'
          ),
          group(
            'row',
            primary('Check BASE.md', () => ctx.openGuide())
          )
        ],
        'Check BASE.md first'
      ),
      then,
      true
    );
    return true;
  }

  async function greet() {
    const mine = ++turn;
    close(true);
    try {
      await load();
    } catch (error) {
      if (mine === turn) trouble(error, greet);
      return;
    }
    if (mine !== turn) return;
    // Whatever got in between, their answers come first. Nothing else drops them.
    if (unsaved()) return next();
    if (unapproved(greet)) return;
    const waiting = openTopics(state.topics);
    if (saved().length || waiting.length) comeBack(waiting);
    else
      askNames([
        'Hi. I’ve seen the names in Documents. A name only tells me so much, so I’d like to ask before I guess.'
      ]);
  }

  function comeBack(waiting) {
    const taught = saved().length;
    const many = waiting.length;
    const lines = [
      node(
        'p',
        [
          taught
            ? `You’ve taught me ${amount(taught, 'thing')} about Documents.`
            : 'You haven’t saved anything for me yet.',
          many === 1
            ? 'One question is still open:'
            : many
              ? `${capital(amount(many, 'question'))} are still open.`
              : ''
        ]
          .join(' ')
          .trim()
      )
    ];
    if (many === 1) lines.push(node('p', openTopic(waiting[0]).question, 'documents-talk__ask'));
    const choices = group('choices');
    if (many)
      choices.append(
        choice(many === 1 ? 'Answer it now' : 'Answer them now', () => {
          close();
          round = fresh();
          for (const topic of waiting) round.talk.add(openTopic(topic));
          next();
        })
      );
    choices.append(choice('Tell you something new', tell));
    if (namesToAskAbout(ctx.look?.()).length)
      choices.append(
        choice('Look for new questions', () => {
          close();
          askNames([]);
        })
      );
    if (taught) choices.append(choice('See my guide', () => ctx.openGuide()));
    present(thread.card([...lines, choices], 'What would you like to do?'), greet, true);
  }

  function askNames(greeting) {
    const look = ctx.look?.();
    if (!namesToAskAbout(look).length) {
      const actions = group('row', button('Tell you something', tell));
      if (!look && ctx.firstLook) actions.prepend(primary('Take a first look', ctx.firstLook));
      present(
        thread.card(
          [
            node(
              'p',
              look
                ? 'There are no names in Documents I can ask about yet. You can still tell me something a name can’t.'
                : 'I haven’t looked at the names in Documents yet. You can still tell me something a name can’t.'
            ),
            actions
          ],
          'Nothing to ask about yet'
        ),
        greet,
        true
      );
      return;
    }
    for (const name of look.withheld || []) leftOut.out.add(name);
    stop();
    stop = askAboutNames(thread, {
      id,
      manager: manager.name,
      look,
      choices: leftOut,
      greeting,
      present,
      received: guide => void received(guide),
      instead: tell,
      again() {
        close(true);
        askNames(greeting);
      }
    });
  }

  async function received(guide) {
    open = null;
    notes.clear();
    round = {
      ...fresh(),
      talk: interview(guide.questions),
      guesses: guide.sections || [],
      evidence: guide.evidence
    };
    // The questions still work when the guide can't be read. Saving checks it.
    await load().catch(() => {});
    const count = round.talk.plan().length;
    if (count) {
      thread.say(
        `Thanks. I have ${amount(count, 'question')}. You can tap an answer or type your own, and nothing is kept until you say so at the end.`
      );
      next();
      return;
    }
    thread.say(
      saved().length || state?.topics?.length
        ? 'I don’t have any new questions.'
        : 'I don’t have any questions. I can tell everything here apart by name.',
      round.guesses.length
        ? 'This is what I’d guess from the names. Check what’s right, or tell me something I couldn’t know from a name.'
        : 'You can still tell me something I couldn’t know from a name.'
    );
    listen('Tell me something I couldn’t know…', remember, true);
    if (round.guesses.length) void review();
  }

  function next() {
    const { talk } = round;
    changed();
    const q = talk.plan().find(item => !talk.answered(item) && !talk.skipped(item));
    if (q) return question(q);
    listen('');
    void review();
  }

  function question(q) {
    const { talk } = round;
    talk.show(q);
    const plan = talk.plan();
    const heading = node('h3', q.question);
    const content = [heading];
    if (plan.length > 1)
      content.unshift(
        node('small', `Question ${plan.indexOf(q) + 1} of ${plan.length}`, 'documents-talk__place')
      );
    for (const line of [q.context, q.changed])
      if (line) content.push(node('p', line, 'documents-talk__why'));
    const choices = q.choices || [];
    if (choices.length)
      content.push(
        group(
          'choices',
          ...choices.map((item, i) => choice(item.label, () => answer(q, i))),
          choice('Ask me each time', () => answer(q, askFirst))
        )
      );
    const left = plan.filter(item => !talk.answered(item) && !talk.skipped(item)).length;
    const again = q.again === 'answered';
    content.push(
      group(
        'under',
        node('span', choices.length ? 'Or type your own answer below.' : 'Type your answer below.'),
        // The rest stays open, and waits on the Teach button.
        group(
          'leave',
          ...(left > 1 || unsaved() ? [button('Enough for now', enough)] : []),
          button(again ? 'Keep my answer' : 'Skip', () => skip(q))
        )
      )
    );
    const row = thread.card(content, heading);
    listen(choices.length ? 'Or answer in your own words…' : 'Answer in your own words…', words =>
      answer(q, explain, words)
    );
    present(row, () => question(q));
  }

  function enough() {
    listen('');
    void review();
  }

  const redo = (label, q) => {
    const control = button(label, () => {
      close(true);
      for (const item of [round.talk.followUp(q), q]) {
        thread.remove(notes.get(item));
        notes.delete(item);
      }
      round.talk.clear(q);
      question(q);
    });
    control.setAttribute('aria-label', `${label}: ${q.question}`);
    return control;
  };
  function answer(q, pick, words = '') {
    close();
    round.talk.choose(q, pick, words);
    thread.owner(words || (pick === askFirst ? 'Ask me each time' : q.choices[pick].label));
    notes.set(
      q,
      thread.note(`I’ll remember about ${q.section}`, round.talk.text(q), redo('Change', q))
    );
    next();
  }

  // A skip is kept at once, so it holds even when no guide is saved.
  function skip(q) {
    const topic = skippedTopic(round.talk, q);
    close();
    round.talk.skip(q);
    const kept = q.again === 'answered';
    const row = thread.note(
      kept ? 'No change' : 'Skipped',
      kept ? 'Your guide stays as it is.' : 'I won’t assume anything. I’ll ask when it comes up.',
      redo('Answer', q),
      true
    );
    notes.set(q, row);
    if (!kept && !q.parent && state)
      dismiss(topic, round.evidence).catch(() => {
        row.querySelector('span span').textContent =
          'I couldn’t save that you skipped this, so I may ask it again.';
      });
    next();
  }

  // A guide saved elsewhere in the meantime is no reason to lose a skip.
  async function dismiss(topic, evidence, retry = true) {
    try {
      const result = await guideRequest(id, {
        action: 'skip_guide_topic',
        revision: state.revision,
        topics: [topic],
        ...(evidence && { evidence })
      });
      if (state.revision !== result.revision) return;
      state.topics = result.topics;
      changed();
    } catch (error) {
      if (error.status !== 409 || !retry) throw error;
      await load();
      await dismiss(topic, evidence, false);
    }
  }

  function tell() {
    close();
    thread.say('Go ahead, in your own words. I’ll show you what I’d remember before I keep it.');
    listen('What should I know?', remember, true);
    open = { row: null, show: greet, stale: true };
    panel()?.focusComposer?.();
  }
  function remember(text) {
    const look = ctx.look?.() || {};
    close(true);
    thread.owner(text);
    const names = [...(look.folders || []), ...(look.files || []).map(file => file.name)];
    const title = titleFor(
      text,
      saved().map(p => p.title),
      names
    );
    const same = round.own.find(item => item.title === title);
    if (same) same.text = `${same.text}${/[.!?]$/.test(same.text) ? '' : '.'} ${text}`;
    else round.own.push({ title, text });
    listen('');
    changed();
    void review();
  }

  // Every word typed while something is asked stays here, unless the owner
  // says it was a question. Returns false to let the drawer send it, or why
  // it can't be kept.
  function take(text) {
    if (!expects || text === passing) return false;
    const { use, remembering } = expects;
    const over = size(text) - guideLimit;
    const asks = /\?\s*$/.test(text);
    if (asks && over > 0) return false;
    if (over > 0)
      return `I can keep up to ${guideLimit} characters at a time. Shorten this by ${over}.`;
    thread.remove(doubt);
    if (!asks) {
      use(oneLine(text));
      return true;
    }
    const settle = () => thread.remove(doubt);
    doubt = thread.card(
      [
        node('p', `“${oneLine(text)}”`),
        node(
          'p',
          remembering
            ? 'Is that something to remember, or a question for me?'
            : 'Is that your answer, or a question for me?'
        ),
        group(
          'row',
          button(remembering ? 'Remember it' : 'Use as my answer', () => {
            settle();
            use(oneLine(text));
          }),
          button(`Ask ${manager.name}`, () => {
            passing = text;
            const sent = panel()?.sendTyped?.(text);
            passing = '';
            if (sent) settle();
          })
        )
      ],
      'Your answer, or a question?'
    );
    return true;
  }

  async function review(notice = '') {
    const mine = ++turn;
    close(true);
    open = { row: null, show: () => void review(), stale: false };
    if (!state)
      try {
        await load();
      } catch (error) {
        if (mine === turn) trouble(error, () => void review());
        return;
      }
    if (mine !== turn || unapproved(() => void review())) return;
    const rows = reviewRows({
      saved: saved(),
      guesses: round.guesses,
      talk: round.talk,
      settled: (state.topics || []).filter(t => t.state === 'answered').map(t => t.question),
      own: round.own,
      kept: round.kept
    });
    if (!rows.some(row => row.kind !== 'saved')) {
      round = fresh();
      open = null;
      thread.say(
        `There’s nothing to keep this time. Press Teach ${manager.name} when you want to come back to this.`
      );
      return;
    }
    const told = rows.some(row => row.kind === 'told');
    const title =
      told && node('h3', saved().length ? 'Here’s what I’d add' : 'Here’s what I’d remember');
    const row = thread.card(
      reviewContent(thread, {
        rows,
        manager: manager.name,
        kept: round.kept,
        original: state.project_guide,
        title,
        notice,
        save,
        later() {
          close(true);
          listen('');
          open = { row: null, show: () => void review(), stale: false };
          thread.say(
            `No problem, nothing was saved. Press Teach ${manager.name} when you want to come back to this.`
          );
        }
      }),
      title || 'My guesses'
    );
    present(row, () => void review());
  }

  async function save(guide, rows, words) {
    const topics = settledTopics(round.talk, rows);
    try {
      const result = await guideRequest(id, {
        action: state.guide_file === 'saved' ? 'replace_documents_guide' : 'save_documents_guide',
        revision: state.revision,
        write_base_md: true,
        project_guide: guide,
        ...(topics.length && { topics }),
        ...(topics.length && round.evidence && { evidence: round.evidence })
      });
      if (
        result.guide_file !== 'saved' ||
        !result.file_approved ||
        !result.project_guide ||
        result.manager !== manager.name
      )
        return 'I couldn’t confirm the save. Open your guide to check it.';
      state = result;
      done(rows, words);
      return '';
    } catch (error) {
      if (error.status !== 409)
        return error.status
          ? error.message
          : 'I couldn’t confirm the save. Open your guide to check it.';
      await load().catch(() => {});
      void review('Your guide changed, so nothing was saved. Check this again, then save.');
      return '';
    }
  }

  function done(rows, words) {
    const kept = rows.filter(row => row.kind !== 'saved' && row.checked);
    // A tapped answer settles its example for sure. The owner’s words may not.
    const own = q => round.talk.picked(q) === explain;
    const tries = kept
      .flatMap(row => (row.questions || []).filter(q => q.example).map(q => ({ row, q })))
      .sort((a, b) => own(a.q) - own(b.q))
      .slice(0, 2);
    for (const row of notes.values()) row.querySelector('button')?.remove();
    notes.clear();
    round = fresh();
    close(true);
    listen('');
    changed();
    thread.owner(words);
    const count = kept.length;
    const content = [
      node(
        'p',
        count
          ? `Saved. I’ll use ${count === 1 ? 'it' : count === 2 ? 'both' : `all ${numbers[count] || count}`} in every chat here, starting now.`
          : 'Saved. I’ll go by this in every chat here, starting now.'
      )
    ];
    if (tries.length)
      content.push(
        node('p', 'Want to check I got it? Ask me something:'),
        group('choices', ...tries.map(tryIt))
      );
    content.push(group('under', node('span', 'To change any of this, just tell me.'), seeGuide()));
    present(thread.card(content, 'Saved'), greet, true);
  }

  // The manager suggested these words, so they go out as they are. Anything
  // the owner types is checked for private records first.
  function tryIt({ row, q: { example: ask } }) {
    const control = choice(ask, async () => {
      control.disabled = true;
      const sent = await panel()?.sendPrepared?.(ask);
      control.disabled = false;
      if (!sent) return;
      control.remove();
      const answered = event => {
        if (event.detail?.busy !== false) return;
        document.removeEventListener('personal-assistant:busy', answered);
        // The guide's own words, to compare the reply with.
        setTimeout(() => thread.note(`Your guide on ${row.title}`, row.body, null), 0);
      };
      document.addEventListener('personal-assistant:busy', answered);
    });
    return control;
  }

  // The drawer drew its thread again. An unfinished interview goes back in
  // whole. Of a finished one, only what can still be used.
  function draw() {
    if (!open || open.stale) thread.keep(row => row === open?.row);
    const lost = thread.draw();
    if (lost && arriving) thread.focus(open?.row);
    arriving = false;
  }
  globalThis.document?.addEventListener?.('personal-assistant:busy', event => {
    if (event.detail?.busy !== false || !open?.row || open.stale) return;
    setTimeout(() => thread.raise(open?.row, true), 0);
  });

  return {
    choices: leftOut,
    drafts,
    use(context) {
      ctx = context;
    },
    // Opens the chat where the owner left off. False when it can't be used.
    start(trigger, topic) {
      const drawer = panel();
      if (
        !drawer?.openManager?.(trigger, id, manager.name, {
          preserveConversation: true,
          focus: false
        })
      )
        return false;
      drawer.setLocalTalk(local);
      arriving = true;
      if (topic) {
        const names = namesOf(topic.question);
        const { talk } = round;
        const q =
          talk.questions().find(item => sameMatter(namesOf(item.parent || item), names)) ||
          talk.add(openTopic(topic));
        thread.remove(notes.get(q));
        notes.delete(q);
        talk.clear(q);
        close(true);
        question(q);
      } else if (!open || open.stale) void greet();
      else if (thread.has(open.row)) {
        thread.raise(open.row);
        thread.focus(open.row);
      } else open.show();
      return true;
    },
    // The guide was saved in its own window.
    refreshed() {
      const { row, show } = open || {};
      load().then(
        () => {
          if (!row || open?.row !== row) return;
          close(true);
          show();
        },
        () => {}
      );
    },
    watch(fn) {
      paint = fn;
      changed();
      if (!state) load().catch(() => {});
    }
  };
}
