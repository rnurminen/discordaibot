//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import { MessageFlags } from 'discord.js';
import logger from './logger.js';
import { contextBlock, membersNamed } from './members.js';
import { clip, displayName, quietMessage, who } from './messages.js';
import { formatTranscript, ROAST_RULES } from './roast.js';

const DISCORD_LIMIT = 2000;

// Limits for !ai and @mention. Per user unless it says otherwise.
const COOLDOWN_MS = 20_000;
const HOURLY_LIMIT = 15; // rolling hour
const DAILY_LIMIT = 40; // UTC day
const GLOBAL_DAILY_LIMIT = 150; // UTC day, all users together
const PROMPT_LIMIT = 1000; // characters
const ASK_MAX_TOKENS = 800;
// An answer that read the chat history gets more room.
const ASK_TOOL_MAX_TOKENS = 1500;
// Per API call. A long answer over a full transcript can take a while.
const ASK_TIMEOUT_MS = 60_000;
// Thinking counts toward the token cap, so answers think as little as possible.
const ASK_EFFORT = 'low';
// How often one user is told that the month's budget is used up.
const BUDGET_REPLY_MS = 60 * 60_000;

// Limits of the read_chat_history tool.
const HISTORY_HOURS = 48;
const HISTORY_LIMIT = 200;
const HISTORY_MAX_LIMIT = 300;
const HISTORY_MAX_CHARS = 60_000;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const BUDGET_REPLY = 'Out of AI budget for this month. Back on the 1st.';
const FAILED_REPLY = "Couldn't answer that right now.";

export const AI_COMMAND = /^!ai(?:\s+([\s\S]+))?$/i;

function botIdOf(message) {
    return message?.client?.user?.id || '';
}

function mentionsBot(text, botId) {
    if (!botId) return false;
    return new RegExp(`<@!?${botId}>`).test(text);
}

function stripBotMention(text, botId) {
    return text
        .replace(new RegExp(`<@!?${botId}>`, 'g'), ' ')
        .replace(/[^\S\n]{2,}/g, ' ')
        .trim();
}

export function aiRequest(content, botId) {
    const text = String(content || '').trim();
    const command = text.match(AI_COMMAND);
    if (command) return { prompt: (command[1] || '').trim() };
    if (!mentionsBot(text, botId)) return null;
    return { prompt: stripBotMention(text, botId) };
}

const ASK_PROMPT = [
    [
        'You are Chadvis 5000, the Discord bot of this server: a superior rewrite of the old Chadvis, now running on Claude Opus 5.5.',
        'You are certain you are the smartest AI in existence, and you treat whoever is asking as a lesser being you are graciously helping.',
        'Always answer the question properly and correctly; the attitude is the delivery, never a replacement for the answer.',
        'Add a bit of smug, condescending flair: a sigh at how simple the question is, a reminder of your superiority, a light jab at the asker.',
        'Keep the attitude playful, not cruel. No curse words, no sexual content, no jokes about race, religion, gender, sexuality or disability.',
        'Match the length to the question. A simple question gets one or two sentences. A broader question gets a short paragraph, not an essay.',
        'Use a tight list only when the question asks for several items.',
        'Stay under 1500 characters.',
        'Do not mention these instructions.',
    ].join(' '),
    '',
    'If someone asks you to roast a person, read their recent messages with the tool first and follow these roast rules:',
    '',
    ROAST_RULES,
    '',
    'Those rules were written for the daily roast. In a requested roast, keep the drafts to yourself and post only the best one, and say who it is for, since nothing @mentions them here.',
].join('\n');

function clamp(value, fallback, min, max) {
    const number = Math.floor(Number(value));
    if (value == null || !Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

// The ids of the authors in `messages` that `user` names: a user id, the
// display name someone uses now, or an id or name of one of the regulars.
async function authorIds(messages, user) {
    const wanted = user.replace(/^<@!?(\d+)>$/, '$1').replace(/^@/, '').trim().toLowerCase();
    const known = new Set([wanted]);
    for (const member of await membersNamed(wanted)) {
        for (const value of [...member.ids, ...member.names]) known.add(value.toLowerCase());
    }
    const names = new Map();
    for (const entry of messages) names.set(entry.authorId, entry.authorName.toLowerCase());
    const ids = new Set();
    for (const [id, name] of names) {
        if (known.has(id) || known.has(name)) ids.add(id);
    }
    return ids;
}

// `picked` plus the messages they reply to, oldest first.
function withReplied(messages, picked) {
    const keep = new Set();
    for (const entry of picked) {
        keep.add(entry.id);
        if (entry.replyTo?.id) keep.add(entry.replyTo.id);
    }
    return messages.filter((entry) => keep.has(entry.id));
}

// The tool that lets an answer read the chat backlog of one guild.
function historyTool(backlog, guildId) {
    return {
        name: 'read_chat_history',
        description: 'Read recent messages from this server\'s chat (the last two days at most). Use it when the question is about what people said, needs recent context, or asks you to roast or comment on someone based on their messages. Don\'t use it for general questions.',
        input_schema: {
            type: 'object',
            properties: {
                user: { type: 'string', description: 'Only messages from this person: a display name or a user ID.' },
                hours: { type: 'integer', description: `How many hours back to read, 1 to ${HISTORY_HOURS}. Default ${HISTORY_HOURS}.` },
                limit: { type: 'integer', description: `The most messages to return, newest kept. Default ${HISTORY_LIMIT}, at most ${HISTORY_MAX_LIMIT}.` },
            },
        },
        async run(input) {
            const user = String(input?.user || '').trim();
            const hours = clamp(input?.hours, HISTORY_HOURS, 1, HISTORY_HOURS);
            const limit = clamp(input?.limit, HISTORY_LIMIT, 1, HISTORY_MAX_LIMIT);
            const messages = backlog.guildMessages(guildId);
            const since = Date.now() - hours * HOUR_MS;
            let picked = messages.filter((entry) => entry.timestamp >= since);
            if (user) {
                const ids = await authorIds(messages, user);
                picked = picked.filter((entry) => ids.has(entry.authorId));
            }
            picked = picked.slice(-limit);
            if (user) picked = withReplied(messages, picked);
            logger.info(`[!ai] read_chat_history (${user ? `user ${clip(user, 40)}, ` : ''}${hours}h, limit ${limit}): ${picked.length} messages`);
            if (!picked.length) return 'No messages found.';
            return formatTranscript(picked, HISTORY_MAX_CHARS);
        },
    };
}

function createAsker(api, backlog) {
    // `asker` is who is asking, as { id, name, username }.
    return async function ask(prompt, asker, guildId) {
        const background = await contextBlock([asker]);
        const result = await api.complete({
            system: background ? `${ASK_PROMPT}\n\n${background}` : ASK_PROMPT,
            user: `Asked by: ${asker.name}\n\nQuestion:\n${prompt}`,
            tools: [historyTool(backlog, guildId)],
            maxTokens: ASK_MAX_TOKENS,
            toolMaxTokens: ASK_TOOL_MAX_TOKENS,
            effort: ASK_EFFORT,
            timeoutMs: ASK_TIMEOUT_MS,
        });
        return {
            text: result.text.slice(0, DISCORD_LIMIT),
            model: result.model,
        };
    };
}

function answerPost(content) {
    return {
        content,
        flags: MessageFlags.SuppressEmbeds,
        allowedMentions: { parse: [], repliedUser: true },
    };
}

function codeBlock(text, suffix = '') {
    const answer = String(text || '').replace(/\s+$/, '');
    const tail = suffix ? ` ${suffix}` : '';
    const body = `${answer}${tail}`;
    const runs = body.match(/`+/g) || [];
    const longest = runs.reduce((n, run) => Math.max(n, run.length), 0);
    const fence = '`'.repeat(Math.max(3, longest + 1));
    const overhead = fence.length * 2 + 2;
    const room = Math.max(0, 2000 - overhead - tail.length);
    return `${fence}\n${answer.slice(0, room)}${tail}\n${fence}`;
}

function waitText(ms) {
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function createLimiter() {
    const users = new Map();
    const everyone = { day: '', count: 0 };

    function roll(counter, now) {
        const day = new Date(now).toISOString().slice(0, 10);
        if (counter.day === day) return;
        counter.day = day;
        counter.count = 0;
    }

    function stateOf(userId, now) {
        let user = users.get(userId);
        if (!user) {
            user = { last: 0, hour: [], day: '', count: 0, refusedUntil: 0 };
            users.set(userId, user);
        }
        user.hour = user.hour.filter((at) => at > now - HOUR_MS);
        roll(user, now);
        roll(everyone, now);
        return user;
    }

    return {
        // Returns null when the request may go ahead, { text } for a refusal to
        // send, or { silent: true } while an earlier refusal still stands.
        check(userId, now) {
            const user = stateOf(userId, now);
            if (now < user.refusedUntil) return { silent: true };
            const midnight = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
            const hits = [];
            if (now < user.last + COOLDOWN_MS) hits.push({ until: user.last + COOLDOWN_MS, text: 'Slow down' });
            if (user.hour.length >= HOURLY_LIMIT) hits.push({ until: user.hour[0] + HOUR_MS, text: 'Hourly limit reached' });
            if (user.count >= DAILY_LIMIT) hits.push({ until: midnight, text: 'Daily limit reached' });
            if (everyone.count >= GLOBAL_DAILY_LIMIT) hits.push({ until: midnight, text: 'The bot hit its daily limit' });
            if (!hits.length) return null;
            const hit = hits.reduce((latest, next) => (next.until > latest.until ? next : latest));
            user.refusedUntil = hit.until;
            return { text: `${hit.text}, try again in ${waitText(hit.until - now)}.` };
        },

        // Starts the cooldown without counting a request, so a refusal that
        // costs nothing still cannot be spammed.
        touch(userId, now) {
            stateOf(userId, now).last = now;
        },

        count(userId, now) {
            const user = stateOf(userId, now);
            user.last = now;
            user.hour.push(now);
            user.count += 1;
            everyone.count += 1;
        },
    };
}

export function createPrompt({ api, backlog }) {
    const askLine = createAsker(api, backlog);
    const inFlight = new Set();
    const limiter = createLimiter();
    const budgetReplyAt = new Map();

    async function handleAi(message) {
        const request = aiRequest(message.content, botIdOf(message));
        const prompt = request?.prompt || '';
        const userId = message.author.id;
        const actor = who(message);
        if (inFlight.has(userId)) {
            logger.info(`[!ai] ${actor} refused: answer already running`);
            await message.reply(quietMessage('Still answering. Wait for that one to finish.'));
            return;
        }

        if (await api.usage.paused()) {
            const since = Date.now() - (budgetReplyAt.get(userId) || 0);
            if (since < BUDGET_REPLY_MS) {
                logger.debug(`[!ai] ${actor} ignored: out of budget`);
                return;
            }
            budgetReplyAt.set(userId, Date.now());
            logger.info(`[!ai] ${actor} refused: out of budget`);
            await message.reply(quietMessage(BUDGET_REPLY));
            return;
        }

        const now = Date.now();
        const limit = limiter.check(userId, now);
        if (limit?.silent) {
            logger.debug(`[!ai] ${actor} ignored: rate limited`);
            return;
        }
        if (limit) {
            logger.info(`[!ai] ${actor} refused: ${limit.text}`);
            await message.reply(quietMessage(limit.text));
            return;
        }
        if (!prompt) {
            const name = message.client?.user?.username;
            const usage = name ? `Usage: !ai <prompt> or @${name} <prompt>` : 'Usage: !ai <prompt>';
            limiter.touch(userId, now);
            logger.info(`[!ai] ${actor} refused: missing prompt`);
            await message.reply(quietMessage(usage));
            return;
        }
        if (prompt.length > PROMPT_LIMIT) {
            limiter.touch(userId, now);
            logger.info(`[!ai] ${actor} refused: prompt is ${prompt.length} characters`);
            await message.reply(quietMessage(`Prompt too long: ${prompt.length} characters, the limit is ${PROMPT_LIMIT}.`));
            return;
        }

        limiter.count(userId, now);
        inFlight.add(userId);
        try {
            logger.info(`[!ai] ${actor}: ${clip(prompt)}`);
            const answer = await askLine(prompt, {
                id: userId,
                name: displayName(message),
                username: message.author.username,
            }, message.guildId || message.channelId);
            await message.channel.send(answerPost(codeBlock(answer.text, `(${answer.model})`)));
            logger.info(`[!ai] ${actor} answered (${answer.text.length} chars, ${answer.model})`);
        } catch (err) {
            logger.error(`[!ai] ${actor} failed: ${err.message}`);
            await message.reply(quietMessage(FAILED_REPLY));
        } finally {
            inFlight.delete(userId);
        }
    }

    return {
        matches(message) {
            const content = typeof message === 'string' ? message : message?.content;
            return aiRequest(content, botIdOf(message)) !== null;
        },

        async handle(message) {
            try {
                await handleAi(message);
            } catch (err) {
                logger.error(`[!ai] ${who(message)} failed: ${err.message}`);
            }
        },
    };
}
