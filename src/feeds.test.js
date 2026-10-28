//
//
// Discord AI status bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//

import assert from 'node:assert/strict';
import test from 'node:test';

import {
    collapseIncidents,
    formatMessage,
    parseFeedXml,
    selectUpdates,
} from './feeds.js';

const INCIDENT = '9wc9210xpc2l';

function copy(component, slug, extra = {}) {
    return {
        guid: extra.guid ?? INCIDENT,
        title: `[${component}] Degraded Performance for Grok 4.5`,
        link: `https://status.x.ai/${slug}/${INCIDENT}`,
        status: extra.status ?? 'Resolved',
        excerpt: extra.excerpt ?? 'This incident has been resolved.',
        components: [],
    };
}

function copies() {
    return [
        copy('Cloud Agents', 'cloud-agents'),
        copy('CLI', 'cursor-cli'),
        copy('cursor.com', 'cursor-com'),
        copy('Cursor IDE (Desktop)', 'cursor-desktop'),
        copy('Automations', 'automations'),
        copy('Cursor IDE (iOS)', 'cursor-ios'),
    ];
}

test('one incident posted once, including when the copies are reordered', () => {
    const first = selectUpdates({}, copies(), { seeded: true });
    assert.equal(first.toPost.length, 1);
    assert.equal(first.toPost[0].guid, INCIDENT);
    assert.deepEqual(first.toPost[0].components, [
        'Automations',
        'CLI',
        'Cloud Agents',
        'Cursor IDE (Desktop)',
        'Cursor IDE (iOS)',
        'cursor.com',
    ]);
    assert.match(formatMessage('Cursor', first.toPost[0]), /Degraded Performance for Grok 4.5/);
    assert.doesNotMatch(formatMessage('Cursor', first.toPost[0]), /\[Cloud Agents\]/);

    const again = selectUpdates(first.next, copies().reverse(), { seeded: true });
    assert.deepEqual(again.toPost, []);

    const fewer = selectUpdates(again.next, copies().slice(0, 2), { seeded: true });
    assert.deepEqual(fewer.toPost, []);

    const dropped = selectUpdates(fewer.next, [], { seeded: true });
    const returned = selectUpdates(dropped.next, copies(), { seeded: true });
    assert.deepEqual(returned.toPost, []);
});

test('separate guids for the same incident still collapse to one message', () => {
    const items = copies().map((item) => ({ ...item, guid: item.link }));
    const first = selectUpdates({}, items, { seeded: true });
    assert.equal(first.toPost.length, 1);
    const second = selectUpdates(first.next, [...items].reverse(), { seeded: true });
    assert.deepEqual(second.toPost, []);
});

test('a saved fingerprint from an older build is not posted again', () => {
    const legacy = {
        [`https://status.cursor.com/incidents/${INCIDENT}`]: 'v2|deadbeefdeadbeef',
        [INCIDENT]: 'v3|cafebabecafebabe',
    };
    const result = selectUpdates(legacy, copies(), { seeded: true });
    assert.deepEqual(result.toPost, []);
    assert.equal(result.refreshed, 1);
    assert.match(result.next[INCIDENT], /^v4\|/);
    assert.equal(result.next[`https://status.cursor.com/incidents/${INCIDENT}`], undefined);
});

test('a real status change posts once', () => {
    const seen = selectUpdates({}, copies(), { seeded: true });
    const updated = copies().map((item) => ({ ...item, status: 'Investigating', excerpt: 'Errors are elevated.' }));
    const result = selectUpdates(seen.next, updated, { seeded: true });
    assert.equal(result.toPost.length, 1);
    assert.equal(result.toPost[0].status, 'Investigating');
    const quiet = selectUpdates(result.next, updated.reverse(), { seeded: true });
    assert.deepEqual(quiet.toPost, []);
});

test('the first recording of a feed posts nothing', () => {
    const result = selectUpdates({}, copies(), { seeded: false });
    assert.deepEqual(result.toPost, []);
    assert.match(result.next[INCIDENT], /^v4\|/);
});

test('collapse stays the same when run twice or in another order', () => {
    const once = collapseIncidents(copies());
    const twice = collapseIncidents(once);
    const shuffled = collapseIncidents(copies().reverse());
    assert.equal(once.length, 1);
    assert.equal(once[0].fingerprint, twice[0].fingerprint);
    assert.equal(once[0].fingerprint, shuffled[0].fingerprint);
    assert.equal(once[0].link, shuffled[0].link);
});

test('rss repeats of one incident survive a second poll', async () => {
    const description = '<h3>Status: RESOLVED</h3><p>Severity: disruption</p><h4>Updates:</h4><div><p><strong>Thu, 06 Aug 2026 20:27:32 GMT</strong></p><h3>Resolved</h3><p>This incident has been resolved.</p></div>';
    const item = (component, slug) => `
      <item>
        <title>[${component}] Degraded Performance for Grok 4.5</title>
        <link>https://status.x.ai/${slug}/${INCIDENT}</link>
        <guid isPermaLink="false">${INCIDENT}</guid>
        <description><![CDATA[${description}]]></description>
      </item>`;
    const xml = (order) => `<?xml version="1.0"?><rss version="2.0"><channel>
      ${order.map(([component, slug]) => item(component, slug)).join('')}
    </channel></rss>`;
    const forward = await parseFeedXml(xml([
        ['Cloud Agents', 'cloud-agents'],
        ['CLI', 'cursor-cli'],
        ['cursor.com', 'cursor-com'],
    ]));
    const backward = await parseFeedXml(xml([
        ['cursor.com', 'cursor-com'],
        ['CLI', 'cursor-cli'],
        ['Cloud Agents', 'cloud-agents'],
    ]));
    assert.equal(forward.length, 1);
    assert.equal(forward[0].fingerprint, backward[0].fingerprint);
    const first = selectUpdates({}, forward, { seeded: true });
    const second = selectUpdates(first.next, backward, { seeded: true });
    assert.equal(first.toPost.length, 1);
    assert.deepEqual(second.toPost, []);
});

test('remembered incidents stay bounded without dropping the current feed', () => {
    const prior = {};
    for (let i = 0; i < 10; i += 1) prior[`old-${i}`] = 'v4|aaaaaaaaaaaaaaaa';
    const result = selectUpdates(prior, copies(), { seeded: true, limit: 3 });
    assert.ok(result.next[INCIDENT]);
    assert.ok(Object.keys(result.next).length <= 3);
});
