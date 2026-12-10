//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import logger from './logger.js';
import { dataDir } from './state.js';

const MEMBERS_FILE = 'members.json';
const membersPath = join(dataDir, MEMBERS_FILE);

const GUIDANCE = [
    'Use this the way a friend who knows these people would: to get references, read the room, and land jokes that fit the person.',
    'Never recite or summarize it, never say you were told it, and never quote it back.',
    'In roasts, what someone said or did is the target; their age, nationality or gender is never the joke by itself.',
    'Someone\'s self-image (like a self-proclaimed title) is fair game.',
].join(' ');

let cache = { mtime: 0, data: null };

function strings(value) {
    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

function parseMembers(text) {
    const raw = JSON.parse(text);
    const members = (Array.isArray(raw?.members) ? raw.members : [])
        .map((entry) => ({
            ids: strings(entry?.ids),
            names: strings(entry?.names),
            about: typeof entry?.about === 'string' ? entry.about.trim() : '',
        }))
        .filter((entry) => entry.about);
    return { server: typeof raw?.server === 'string' ? raw.server.trim() : '', members };
}

// The regulars in data/members.json, or null when there is no file. The file
// is read again when its mtime changes. A file that cannot be read keeps the
// last good version.
export async function loadMembers() {
    let mtime;
    try {
        mtime = (await stat(membersPath)).mtimeMs;
    } catch (err) {
        if (err.code !== 'ENOENT') {
            logger.error(`Could not read data/${MEMBERS_FILE}: ${err.message}`);
            return cache.data;
        }
        if (cache.data) logger.info(`Members: data/${MEMBERS_FILE} is gone, carrying on without it`);
        cache = { mtime: 0, data: null };
        return null;
    }
    if (mtime === cache.mtime) return cache.data;
    try {
        const data = parseMembers(await readFile(membersPath, 'utf8'));
        cache = { mtime, data };
        logger.info(`Members: loaded ${data.members.length} from data/${MEMBERS_FILE}`);
    } catch (err) {
        cache.mtime = mtime;
        logger.error(`Could not read data/${MEMBERS_FILE}: ${err.message}`);
    }
    return cache.data;
}

// The regulars that `query` names, by user id or by name, case-insensitive.
export async function membersNamed(query) {
    const data = await loadMembers();
    const wanted = String(query || '').trim().toLowerCase();
    if (!data || !wanted) return [];
    return data.members.filter((entry) => entry.ids.includes(wanted)
        || entry.names.some((name) => name.toLowerCase() === wanted));
}

// The regulars that can be told apart by user id: the name each id goes by,
// and every name they have in the file, lowercased.
async function regulars() {
    const data = await loadMembers();
    const byId = new Map();
    const taken = new Set();
    for (const entry of data?.members || []) {
        if (!entry.ids.length || !entry.names.length) continue;
        for (const id of entry.ids) byId.set(id, entry.names[0]);
        for (const name of entry.names) taken.add(name.toLowerCase());
    }
    return { byId, taken };
}

function labelOf({ byId, taken }, id, name) {
    if (byId.has(id)) return byId.get(id);
    return taken.has(String(name).trim().toLowerCase()) ? `${name} (different user)` : name;
}

// The name a person goes by in prompts and transcripts. A regular, known by
// user id, goes by their first name in data/members.json whatever display
// name they use now, so nobody can pass for them by taking their name. Anyone
// else keeps their display name, marked when it is one of a regular's names.
export async function memberLabel(id, name) {
    return labelOf(await regulars(), id, name);
}

// Copies of backlog entries named that way, the reply targets too. A regular
// keeps the display name they used as `alias`.
export async function withMemberNames(messages) {
    const known = await regulars();
    const byMessage = new Map(messages.map((entry) => [entry.id, entry]));
    return messages.map((entry) => {
        const copy = { ...entry, authorName: labelOf(known, entry.authorId, entry.authorName) };
        if (known.byId.has(entry.authorId)) copy.alias = entry.authorName;
        const target = byMessage.get(entry.replyTo?.id);
        if (target) {
            copy.replyTo = { ...entry.replyTo, authorName: labelOf(known, target.authorId, target.authorName) };
        }
        return copy;
    });
}

// Pairs each member with the person in view, by user id first. Members left
// without an id match are then tried by display name or username.
function matchPeople(members, people) {
    const found = new Map();
    const taken = new Set();
    const pair = (entry, person) => {
        if (!person) return;
        found.set(entry, person);
        taken.add(person);
    };
    for (const entry of members) {
        pair(entry, people.find((person) => person.id && entry.ids.includes(person.id)));
    }
    for (const entry of members) {
        if (found.has(entry)) continue;
        const names = entry.names.map((name) => name.toLowerCase());
        pair(entry, people.find((person) => !taken.has(person)
            && [person.name, person.username].some((name) => name && names.includes(name.toLowerCase()))));
    }
    return found;
}

// The background block for the prompts, or '' when there is nothing to say.
// `people` are the users in view, as { id, name, username }: the authors of a
// transcript, or whoever is asking. A member among them is listed under the
// display name they use right now.
export async function contextBlock(people = []) {
    const data = await loadMembers();
    if (!data) return '';
    const found = matchPeople(data.members, people);
    const lines = data.members
        .map((entry) => {
            const name = found.get(entry)?.name || entry.names[0];
            return name ? `${name}: ${entry.about}` : '';
        })
        .filter(Boolean);
    if (!data.server && !lines.length) return '';
    return [
        'Background (for your understanding only):',
        ...(data.server ? [data.server] : []),
        ...lines,
        '',
        GUIDANCE,
    ].join('\n');
}
