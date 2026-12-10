//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import { SnowflakeUtil } from 'discord.js';
import logger from './logger.js';
import { isHumanMessage } from './messages.js';
import { readData, writeData } from './state.js';

const BACKLOG_FILE = 'backlog.json';
const SAVE_DELAY_MS = 5000;
const FETCH_LIMIT = 100;

// The backlog keeps today's and yesterday's messages (UTC).
export function windowStart(now = Date.now()) {
    const date = new Date(now);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - 1);
}

function byTime(a, b) {
    return a.timestamp - b.timestamp || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
}

// The stored messages inside the window, oldest first.
export async function loadBacklog() {
    const saved = await readData(BACKLOG_FILE, {});
    const start = windowStart();
    const seen = new Set();
    const messages = [];
    for (const entry of Array.isArray(saved.messages) ? saved.messages : []) {
        if (!entry?.id || seen.has(entry.id) || !(entry.timestamp >= start)) continue;
        seen.add(entry.id);
        messages.push(entry);
    }
    return messages.sort(byTime);
}

function displayName(member, user) {
    return member?.displayName || user?.globalName || user?.username || '';
}

export async function createBacklog() {
    const messages = new Map();
    const lastAtLoad = new Map();
    for (const entry of await loadBacklog()) {
        messages.set(entry.id, entry);
        lastAtLoad.set(entry.channelId, entry.id);
    }
    let saveTimer = null;

    function prune() {
        const start = windowStart();
        for (const [id, entry] of messages) {
            if (entry.timestamp < start) messages.delete(id);
        }
    }

    async function save() {
        saveTimer = null;
        prune();
        try {
            await writeData(BACKLOG_FILE, { messages: [...messages.values()].sort(byTime) });
        } catch (err) {
            logger.error(`Could not save the backlog: ${err.message}`);
        }
    }

    function scheduleSave() {
        if (!saveTimer) saveTimer = setTimeout(save, SAVE_DELAY_MS);
    }

    function replyOf(message) {
        const id = message.reference?.messageId;
        if (!id) return null;
        const user = message.mentions?.repliedUser;
        const authorName = messages.get(id)?.authorName
            || displayName(message.mentions?.members?.get(user?.id), user);
        return { id, authorName };
    }

    function add(message) {
        if (!isHumanMessage(message) || messages.has(message.id)) return false;
        if (message.createdTimestamp < windowStart()) return false;
        const content = (message.cleanContent || '').trim()
            || (message.attachments?.size ? '[attachment]' : '');
        if (!content) return false;
        messages.set(message.id, {
            id: message.id,
            guildId: message.guildId || message.channelId,
            channelId: message.channelId,
            channelName: message.channel?.name || '',
            authorId: message.author.id,
            authorName: displayName(message.member, message.author) || 'someone',
            timestamp: message.createdTimestamp,
            content,
            replyTo: replyOf(message),
        });
        scheduleSave();
        return true;
    }

    // Fetches what was posted while the bot was down, never from before the window.
    async function fill(channel) {
        const floor = SnowflakeUtil.generate({ timestamp: windowStart() }).toString();
        const last = lastAtLoad.get(channel.id);
        let after = last && BigInt(last) > BigInt(floor) ? last : floor;
        let added = 0;
        for (;;) {
            const batch = await channel.messages.fetch({ limit: FETCH_LIMIT, after });
            const ordered = [...batch.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
            for (const message of ordered) {
                if (add(message)) added += 1;
            }
            if (ordered.length < FETCH_LIMIT) break;
            after = ordered[ordered.length - 1].id;
        }
        return added;
    }

    prune();
    scheduleSave();

    return {
        add,
        fill,

        guildMessages(guildId) {
            const start = windowStart();
            return [...messages.values()]
                .filter((entry) => entry.guildId === guildId && entry.timestamp >= start)
                .sort(byTime);
        },
    };
}
