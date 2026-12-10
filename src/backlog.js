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

    function isSelf(message, user) {
        return Boolean(user?.id) && user.id === message.client?.user?.id;
    }

    // The bot's own posts are kept for context, under a name the prompt explains.
    function nameOf(message, member, user) {
        const name = displayName(member, user);
        return isSelf(message, user) && name ? `${name} (you)` : name;
    }

    function contentOf(message) {
        return (message.cleanContent || '').trim()
            || (message.attachments?.size ? '[attachment]' : '');
    }

    function replyOf(message) {
        const id = message.reference?.messageId;
        if (!id) return null;
        const user = message.mentions?.repliedUser;
        const authorName = messages.get(id)?.authorName
            || nameOf(message, message.mentions?.members?.get(user?.id), user);
        return { id, authorName };
    }

    function add(message) {
        const self = isSelf(message, message.author) && !message.system;
        if (!self && !isHumanMessage(message)) return false;
        if (messages.has(message.id) || message.createdTimestamp < windowStart()) return false;
        const content = contentOf(message);
        if (!content) return false;
        const entry = {
            id: message.id,
            guildId: message.guildId || message.channelId,
            channelId: message.channelId,
            channelName: message.channel?.name || '',
            authorId: message.author.id,
            authorName: nameOf(message, message.member, message.author) || 'someone',
            timestamp: message.createdTimestamp,
            content,
            replyTo: replyOf(message),
        };
        if (self) entry.self = true;
        messages.set(message.id, entry);
        scheduleSave();
        return true;
    }

    function remove(id) {
        if (messages.delete(id)) scheduleSave();
    }

    // An edit. A partial update without the new text is ignored.
    function update(message) {
        const entry = messages.get(message.id);
        if (!entry || typeof message.content !== 'string') return;
        const content = contentOf(message);
        if (!content) {
            remove(message.id);
            return;
        }
        if (content === entry.content) return;
        entry.content = content;
        scheduleSave();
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
        remove,
        update,
        fill,

        guildMessages(guildId) {
            const start = windowStart();
            return [...messages.values()]
                .filter((entry) => entry.guildId === guildId && entry.timestamp >= start)
                .sort(byTime);
        },
    };
}
