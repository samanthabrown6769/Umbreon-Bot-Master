const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function setup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, catchbot_end INTEGER);
    CREATE TABLE catchbot_data (user_id TEXT PRIMARY KEY, running_until INTEGER, completion_notified_until INTEGER);
  `);
  let now = 1000;
  let deliveryError = null;
  const timers = new Map();
  const cleared = [];
  const fetches = [];
  const messages = [];
  const errors = [];
  const ctx = vm.createContext({
    db, PREFIX: '.', Date: { now: () => now },
    getCatchbotData: () => {},
    client: { users: { fetch: async (id) => {
      fetches.push(id);
      return { send: async (message) => {
        if (deliveryError) throw deliveryError;
        messages.push([id, message]);
      } };
    } } },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, unref() {} };
      timers.set(timer, timer);
      return timer;
    },
    clearTimeout: (timer) => { cleared.push(timer); timers.delete(timer); },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract('const catchbotReminderTimers =', '\nfunction normalizeSlashCommandOptions('), ctx);
  const addUser = (id, runningUntil = 1000) => {
    db.prepare('INSERT INTO users VALUES (?, ?)').run(id, runningUntil);
    db.prepare('INSERT INTO catchbot_data VALUES (?, ?, 0)').run(id, runningUntil);
  };
  const runTimer = async () => {
    const [timer] = timers.values();
    assert.ok(timer);
    timers.delete(timer);
    await timer.callback();
  };
  return { db, ctx, timers, cleared, fetches, messages, errors, addUser, runTimer,
    setError: (error) => { deliveryError = error; }, setNow: (value) => { now = value; } };
}

test('listed users never schedule or send CatchBot reminders', () => {
  const { db, ctx, timers, fetches, messages, addUser } = setup();
  try {
    const ids = ['742260826576257035', '1275245954248736778', '892242482719514644',
      '638310928189751302', '1579988532494078086'];
    for (const id of ids) {
      addUser(id);
      ctx.scheduleCatchbotReminder(id, 1000);
    }
    assert.equal(timers.size, 0);
    assert.deepEqual(fetches, []);
    assert.deepEqual(messages, []);
  } finally { db.close(); }
});

test('no mutual guilds disables future reminders persistently and marks the run handled', async () => {
  const { db, ctx, timers, fetches, messages, errors, addUser, runTimer, setError } = setup();
  try {
    addUser('other');
    setError(Object.assign(new Error('Cannot send messages to this user due to having no mutual guilds'), { code: 50278 }));
    ctx.scheduleCatchbotReminder('other', 1000);
    await runTimer();
    assert.deepEqual(fetches, ['other']);
    assert.deepEqual(messages, []);
    assert.deepEqual(errors, []);
    assert.equal(db.prepare('SELECT value FROM bot_settings WHERE key = ?')
      .get('catchbot_reminder_disabled:other').value, 'true');
    assert.equal(db.prepare('SELECT completion_notified_until FROM catchbot_data WHERE user_id = ?')
      .get('other').completion_notified_until, 1000);
    ctx.scheduleCatchbotReminder('other', 1000);
    ctx.scheduleCatchbotReminder('other', 2000);
    assert.equal(timers.size, 0);
    assert.deepEqual(fetches, ['other']);
  } finally { db.close(); }
});

test('successful reminders are sent once and unexpected failures stay visible', async () => {
  const { db, ctx, timers, fetches, messages, errors, addUser, runTimer, setError } = setup();
  try {
    addUser('success');
    ctx.scheduleCatchbotReminder('success', 1000);
    await runTimer();
    assert.deepEqual(fetches, ['success']);
    assert.match(messages[0][1], /CatchBot run has finished.*\.cb claim/);
    assert.equal(db.prepare('SELECT completion_notified_until FROM catchbot_data WHERE user_id = ?')
      .get('success').completion_notified_until, 1000);
    ctx.scheduleCatchbotReminder('success', 1000);
    await runTimer();
    assert.deepEqual(fetches, ['success']);

    addUser('unexpected');
    setError(Object.assign(new Error('Network failure'), { code: 500 }));
    ctx.scheduleCatchbotReminder('unexpected', 1000);
    await runTimer();
    assert.equal(errors.length, 1);
    assert.match(errors[0][0], /Failed to send CatchBot completion reminder to user unexpected/);
    assert.equal(errors[0][1].code, 500);
    assert.equal(db.prepare('SELECT 1 FROM bot_settings WHERE key = ?')
      .get('catchbot_reminder_disabled:unexpected'), undefined);
    assert.equal(db.prepare('SELECT completion_notified_until FROM catchbot_data WHERE user_id = ?')
      .get('unexpected').completion_notified_until, 0);
    assert.equal(timers.size, 0);
  } finally { db.close(); }
});
