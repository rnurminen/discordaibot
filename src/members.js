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
