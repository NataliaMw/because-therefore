const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
const ROUNDS_DIR = path.join(__dirname, '..', 'rounds');
let server;

async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json() };
}

function builtInRounds() {
  return fs.readdirSync(ROUNDS_DIR).map(file => JSON.parse(fs.readFileSync(path.join(ROUNDS_DIR, file), 'utf8')));
}

function trueChain(round) {
  return round.cards.filter(card => card.order !== undefined).sort((a, b) => a.order - b.order).map(card => card.id);
}

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), OPENAI_API_KEY: '' },
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch (e) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error('server did not start');
});

after(() => server.kill());

test('health and index page respond', async () => {
  const health = await call('GET', '/api/health');
  assert.strictEqual(health.status, 200);
  const page = await fetch(BASE + '/');
  assert.strictEqual(page.status, 200);
  assert.match(await page.text(), /Because, Therefore/);
});

test('every built-in round has a full chain and a trap card', () => {
  const rounds = builtInRounds();
  assert.strictEqual(rounds.length, 3);
  for (const round of rounds) {
    assert.ok(trueChain(round).length >= 6, `${round.id} has a chain`);
    assert.ok(round.trap, `${round.id} has a trap`);
  }
});

test('each built-in round scores a perfect chain and punishes the trap', async () => {
  const seen = new Set();
  const created = await call('POST', '/api/rooms', { name: 'Tester', quickPlay: false });
  const code = created.data.room.code;
  const playerId = created.data.playerId;
  for (let i = 0; i < 3; i++) {
    const started = await call('POST', `/api/rooms/${code}/start`, {});
    const title = started.data.room.round.title;
    const round = builtInRounds().find(r => r.title === title);
    assert.ok(round, `round ${title} is built in`);
    seen.add(round.id);

    const perfect = await call('POST', `/api/rooms/${code}/submit`, { playerId, chain: trueChain(round) });
    assert.strictEqual(perfect.status, 200);
    assert.strictEqual(perfect.data.submission.score.perfect, true);
    assert.strictEqual(perfect.data.submission.score.trapExcluded, true);

    const second = await call('POST', '/api/rooms', { name: 'Trap tester', quickPlay: false });
    const trapRoom = second.data.room.code;
    for (let j = 0; j < 3; j++) {
      const s = await call('POST', `/api/rooms/${trapRoom}/start`, {});
      if (s.data.room.round.title === title) break;
    }
    const withTrap = trueChain(round).slice(0, -1).concat(round.trap.id);
    const bad = await call('POST', `/api/rooms/${trapRoom}/submit`, { playerId: second.data.playerId, chain: withTrap });
    assert.strictEqual(bad.data.submission.score.trapExcluded, false);
    assert.ok(bad.data.submission.score.score < perfect.data.submission.score.score);
  }
  assert.strictEqual(seen.size, 3);
});

test('quick play deals a round with bots and no key', async () => {
  const created = await call('POST', '/api/rooms', { name: 'Tester', quickPlay: true });
  const room = created.data.room;
  assert.strictEqual(room.phase, 'ROUND');
  assert.ok(room.players.length >= 3);
  assert.ok(room.round.cards.length >= 7);
});

test('a custom topic without a key falls back to a labelled offline round', async () => {
  const created = await call('POST', '/api/rooms', { name: 'Tester', quickPlay: false });
  const res = await call('POST', `/api/rooms/${created.data.room.code}/custom-round`, { topic: 'The Suez Canal blockage' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.fallback, true);
  assert.strictEqual(res.data.generated, false);
});
