import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxPriority, matchesSession } from '../public/projects.js';

test('pending requests come before unread failures and completions', () => {
  const rows = [
    { status: 'idle' }, { status: 'failed', unseen: false }, { status: 'running', unseen: true },
    { status: 'done', unseen: true }, { status: 'waiting', unseen: false }, { status: 'failed', unseen: true },
  ];
  const inbox = rows.filter(inboxPriority).sort((a, b) => inboxPriority(a) - inboxPriority(b));
  assert.deepEqual(inbox.map((row) => row.status), ['waiting', 'failed', 'done']);
});

test('session search combines project, original and custom names, tags and model', () => {
  const session = { title: 'İzin akışı', model: 'MINI' };
  const meta = { title: 'Ödeme', tags: ['öncelikli'] };
  assert.ok(matchesSession(session, 'Atlas', meta, ' atlas  izin ÖDEME öncelikli mini '));
  assert.ok(matchesSession(session, 'Atlas', undefined, ''));
  assert.ok(!matchesSession(session, 'Atlas', meta, 'Atlas başka'));
});
