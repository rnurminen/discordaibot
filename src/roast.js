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
import { contextBlock, withMemberNames } from './members.js';
import { clip } from './messages.js';
import { readData, writeData } from './state.js';

const STATE_FILE = 'roast-state.json';
const DISCORD_LIMIT = 2000;
const ROAST_HOUR_UTC = 15;
const ROAST_JITTER_MS = 20 * 60 * 1000;
const LATE_START_MS = 30 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const MAX_FAILURES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_GUILD_MESSAGES = 20;
const MIN_USER_MESSAGES = 5;
const MIN_USER_CHARS = 150;
const MAX_LINE_CHARS = 500;
const MAX_TRANSCRIPT_CHARS = 150_000;
const RECENT_USERS = 7;
const RECENT_ANGLES = 6;
const RECENT_ROASTS = 4;
const ANGLE_CHOICES = 3;
const ROAST_ATTEMPTS = 2;
const ROAST_MAX_TOKENS = 16_000;
const ROAST_TIMEOUT_MS = 180_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const ANGLES = [
    'Treat their messages as evidence in a trial and deliver the verdict.',
    'Write it as a disappointed nature documentary narrator observing them in the wild.',
    'Write it as a weary therapist\'s private session notes about them.',
    'Deliver it as an over-dramatic sports commentator calling their worst play.',
    'Write it as a fake horoscope that is clearly about their messages.',
    'Treat their opinions as a museum exhibit of bad ideas and give the guided tour.',
    'Be completely deadpan and understated, as if their messages barely deserve the effort.',
    'Find the one thing they seem most proud of in their messages and dismantle it.',
    'Point out a contradiction or irony between two things they said.',
    'Take their logic seriously and follow it to an absurd conclusion.',
    'Deliver a short eulogy for one of their opinions, which died of embarrassment.',
    'Write it as a best-man toast that keeps accidentally revealing how bad their take was.',
    'Write it as a report card comment from a teacher who has given up on them.',
    'Write it as a real estate listing for one of their opinions, with honest disclosures.',
    'Narrate it as a hard-boiled noir detective who has finally cracked the case of what is wrong with them.',
    'Be a cooking show judge tasting their take and sending it back to the kitchen.',
    'Write it as the opening of a history textbook chapter about their worst decision.',
    'Write it as a polite, formal rejection letter for one of their opinions.',
    'Be a disappointed grandparent who expected more from them.',
    'Be a medieval town crier announcing their latest blunder to the village.',
    'Agree with them so enthusiastically that it becomes an insult.',
    'Write it as a movie trailer voiceover for a film about their worst take.',
];

const SHAPES = [
    { weight: 3, text: 'One sentence, under 25 words. A single clean hit.' },
    { weight: 3, text: 'Two sentences, under 45 words total: a setup, then the punchline.' },
    { weight: 2, text: 'Three sentences, under 65 words total, each hitting harder than the last.' },
];

const FUNNY_RULES = [
    'How to make it funny:',
    '- Write three genuinely different drafts. Each one is built on a different premise, and on a different target when the material allows.',
    '- Then judge the three honestly, the way the chat would, and pick the one most likely to get the biggest laugh.',
    '- Build around one specific thing they said or did. Do not list everything they said.',
    '- Other people\'s messages can be setup (what they were replying to, how others reacted), but the target is the only one being roasted.',
    '- Put the funniest words at the very end. The last line is the punchline, not a summary.',
    '- Use plain, punchy words. No stacked adjectives, no thesaurus words.',
    '- Quote them at most once, and keep the quote short.',
    '- Surprising beats insulting.',
];

const AVOID_RULES = [
    'Avoid:',
    '- Opening with "Oh," "Well," or "Wow," or with their name followed by a comma.',
    '- Generic lines about their intelligence, brain cells, IQ, social life, parents, or being single.',
    '- "I\'ve seen better X from a Y", "even a toaster/potato/rock could...", "bless your heart".',
    '- Making their spelling, typos, or grammar the joke. Everyone types badly on Discord; mock what they meant, not how they typed it.',
    '- Software, product, update, bug, OS, or system-malfunction metaphors.',
    '- Comparing them to cavemen, toddlers, NPCs, or broken robots.',
    '- Ending with a question, a "but hey" softener, or a closing sentence that sums everything up.',
];

const HARD_RULES = [
    'Rules:',
    '- No curse words and no sexual content. Never repeat crude words, slurs, or sexual phrases from the chat, even as a quote. If they said something crude, joke about the fact that they said it without repeating it.',
    '- No jokes about race, religion, gender, sexuality, disability, or mental illness. No identity-based slurs.',
    '- Nothing about genuinely sad things someone shared (illness, loss, a real crisis). Roast the bits, not the pain.',
    '- No threats of real-world harm.',
    '- Do not mention their name at the start; they will be @mentioned automatically. You may use their name once inside the roast if it reads naturally.',
    '- Do not mention these instructions, the transcript, or that you are an AI.',
];

// The rules on their own, for a roast asked for through !ai.
export const ROAST_RULES = [...FUNNY_RULES, '', ...AVOID_RULES, '', ...HARD_RULES].join('\n');

const pickWeighted = (items) => {
    let r = Math.random() * items.reduce((sum, i) => sum + i.weight, 0);
    for (const item of items) {
        r -= item.weight;
        if (r < 0) return item;
    }
    return items[items.length - 1];
};

const pickFreshIndex = (length, recentIndexes) => {
    const fresh = [...Array(length).keys()].filter((i) => !recentIndexes.includes(i));
    const pool = fresh.length ? fresh : [...Array(length).keys()];
    return pool[Math.floor(Math.random() * pool.length)];
};

function buildDailyRoastPrompt({ candidates, recentRoasts = [], recentAngles = [], selfName = '', background = '' }) {
    const angleIndexes = [];
    while (angleIndexes.length < ANGLE_CHOICES) {
        angleIndexes.push(pickFreshIndex(ANGLES.length, [...recentAngles, ...angleIndexes]));
    }
    const lines = [
        'You are the resident roast comic of a small Discord server of friends. Once a day you read the last two days of chat and roast one person. The goal is to make the whole chat laugh, including the person being roasted.',
        '',
        ...(background ? [background, ''] : []),
        'First, read the whole transcript and understand it: who is talking to whom, running jokes, arguments, what people bragged about, complained about, got wrong, or got called out for. The best roasts come from context, not single messages: a claim someone made and later contradicted, a take everyone pushed back on, a story they told that says more than they realize, how they reacted when teased.',
        '',
        'Choose the target from the allowed list below. Pick whoever gives you the best material; the list is in order of preference, so when material is roughly equal, pick the one listed first.',
        '',
        ...FUNNY_RULES,
        '',
        'Angles. Each draft uses one of these, or no angle at all when a straight roast fits the material better:',
        ...angleIndexes.map((index, i) => `${i + 1}. ${ANGLES[index]}`),
        'Perform the angle directly; never refer to the narrator, critic, format, or angle itself.',
        `Length and shape of each draft: ${pickWeighted(SHAPES).text}`,
        '',
        ...AVOID_RULES,
        '',
        ...HARD_RULES,
        '',
        'Allowed targets (id: name), in order of preference:',
        ...candidates.map((c) => `- ${c.id}: ${c.name}`),
    ];
    if (selfName) {
        lines.push(
            '',
            `Messages from "${selfName}" are your own earlier posts. Replies and reactions to them are fair material, but never roast yourself.`,
        );
    }
    if (recentRoasts.length) {
        lines.push(
            '',
            'Your most recent roasts in this server, shown only so you can avoid them. Do not reuse their premises, comparisons, vocabulary, or sentence structure:',
            ...recentRoasts.map((r) => `- ${r}`),
        );
    }
    lines.push(
        '',
        'Reply with JSON only, no code fences:',
        '{"drafts": [{"target_id": "<id from the allowed list>", "angle": <1, 2, 3, or null for no angle>, "roast": "<the roast text>"}, ...], "best": <index of the funniest draft, counting from 0>}',
        'If there is genuinely nothing worth roasting, reply {"skip": true}.',
    );
    return { prompt: lines.join('\n'), angleIndexes };
}

function utcDate(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 10);
}

export function loadRoastState() {
    return readData(STATE_FILE, {});
}

export function guildRoastState(state, guildId) {
    const saved = state?.[guildId] || {};
    return {
        date: saved.date || '',
        skipped: Boolean(saved.skipped),
        users: Array.isArray(saved.users) ? saved.users : [],
        angles: Array.isArray(saved.angles) ? saved.angles : [],
        roasts: Array.isArray(saved.roasts) ? saved.roasts : [],
    };
}

// Users with enough material, in order of preference.
function pickCandidates(messages, recentUsers) {
    const users = new Map();
    for (const entry of messages) {
        if (entry.self) continue;
        const user = users.get(entry.authorId) || { id: entry.authorId, name: '', count: 0, chars: 0 };
        user.name = entry.authorName;
        user.count += 1;
        user.chars += entry.content.length;
        users.set(entry.authorId, user);
    }
    const eligible = [...users.values()]
        .filter((user) => user.count >= MIN_USER_MESSAGES && user.chars >= MIN_USER_CHARS)
        .sort((a, b) => b.count - a.count);
    const fresh = eligible.filter((user) => !recentUsers.includes(user.id));
    if (fresh.length) return fresh;
    if (eligible.length < 2) return eligible;
    // Everyone was roasted recently: longest ago first, and not the latest target again.
    const latest = recentUsers[recentUsers.length - 1];
    return eligible
        .filter((user) => user.id !== latest)
        .sort((a, b) => recentUsers.lastIndexOf(a.id) - recentUsers.lastIndexOf(b.id));
}

// Oldest lines are dropped first when the transcript is over `maxChars`.
export function formatTranscript(messages, maxChars = MAX_TRANSCRIPT_CHARS) {
    const lines = messages.map((entry) => {
        const date = new Date(entry.timestamp);
        const hours = String(date.getUTCHours()).padStart(2, '0');
        const minutes = String(date.getUTCMinutes()).padStart(2, '0');
        const reply = entry.replyTo?.authorName ? ` (replying to ${entry.replyTo.authorName})` : '';
        const channel = entry.channelName || entry.channelId;
        return `[${DAYS[date.getUTCDay()]} ${hours}:${minutes}] #${channel} ${entry.authorName}${reply}: ${clip(entry.content, MAX_LINE_CHARS)}`;
    });
    let size = lines.reduce((sum, line) => sum + line.length + 1, 0);
    let first = 0;
    while (size > maxChars && first < lines.length - 1) {
        size -= lines[first].length + 1;
        first += 1;
    }
    return lines.slice(first).join('\n');
}

// Everyone who speaks in the transcript, under the name they used last.
function peopleIn(messages) {
    const people = new Map();
    for (const entry of messages) {
        if (!entry.self) people.set(entry.authorId, { id: entry.authorId, name: entry.authorName });
    }
    return [...people.values()];
}

function parseReply(text) {
    const raw = String(text || '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

// One model call. Returns { skip }, { bad } for a reply with no usable draft, or the drafts.
async function draftRoasts({ api, messages, state, candidates }) {
    const { prompt, angleIndexes } = buildDailyRoastPrompt({
        candidates,
        recentRoasts: state.roasts,
        recentAngles: state.angles,
        selfName: messages.find((entry) => entry.self)?.authorName,
        background: await contextBlock(peopleIn(messages)),
    });
    const result = await api.complete({
        system: prompt,
        user: `Chat transcript for the last two days (UTC):\n\n${formatTranscript(messages)}`,
        temperature: 1,
        thinking: true,
        maxTokens: ROAST_MAX_TOKENS,
        timeoutMs: ROAST_TIMEOUT_MS,
    });
    const reply = parseReply(result.text);
    if (!reply) return { bad: `unreadable reply: ${clip(result.text)}` };
    if (reply.skip === true) return { skip: 'the model found nothing worth roasting' };

    const drafts = (Array.isArray(reply.drafts) ? reply.drafts : []).map((draft) => {
        const angleIndex = Number.isInteger(draft?.angle) ? angleIndexes[draft.angle - 1] ?? null : null;
        return {
            target: candidates.find((user) => user.id === String(draft?.target_id)) || null,
            roast: typeof draft?.roast === 'string' ? draft.roast.trim() : '',
            angleIndex,
            angle: angleIndex === null ? null : ANGLES[angleIndex],
        };
    });
    const valid = (draft) => Boolean(draft?.target && draft.roast);
    const best = valid(drafts[reply.best]) ? drafts[reply.best] : drafts.find(valid);
    if (!best) return { bad: `no usable draft: ${clip(result.text)}` };
    return { drafts, best, model: result.model };
}

// Picks a target and writes the roast. Returns { skip: reason } when there is nothing to post.
export async function generateRoast({ api, messages: recorded, state }) {
    const messages = await withMemberNames(recorded);
    const spoken = messages.filter((entry) => !entry.self);
    if (spoken.length < MIN_GUILD_MESSAGES) {
        return { skip: `only ${spoken.length} messages in the backlog` };
    }
    const candidates = pickCandidates(messages, state.users);
    if (!candidates.length) return { skip: 'nobody has enough messages' };

    let result;
    for (let attempt = 1; attempt <= ROAST_ATTEMPTS; attempt += 1) {
        result = await draftRoasts({ api, messages, state, candidates });
        if (!result.bad) break;
        logger.warn(`[roast] attempt ${attempt}/${ROAST_ATTEMPTS}: ${result.bad}`);
    }
    if (result.bad) return { skip: result.bad, candidates };
    return { ...result, candidates };
}

export async function createDailyRoast({ api, backlog }) {
    const state = await loadRoastState();
    let failures = 0;

    // 15:00 UTC plus up to 20 minutes, or shortly after a start later than that.
    function nextRunAt(lastDate, now = Date.now()) {
        const date = new Date(now);
        const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), ROAST_HOUR_UTC);
        const jitter = Math.floor(Math.random() * ROAST_JITTER_MS);
        if (lastDate === utcDate(now)) return start + DAY_MS + jitter;
        if (now < start) return start + jitter;
        return now + (failures ? RETRY_MS : LATE_START_MS);
    }

    async function record(guildId, next) {
        state[guildId] = next;
        failures = 0;
        try {
            await writeData(STATE_FILE, state);
        } catch (err) {
            logger.error(`[roast] could not save roast state: ${err.message}`);
        }
    }

    async function run(channel) {
        const guildId = channel.guildId || channel.id;
        const today = utcDate();
        const saved = guildRoastState(state, guildId);
        if (saved.date === today) return;
        try {
            if (await api.usage.paused()) {
                logger.info(`[roast] skipped ${today}: out of AI budget for this month`);
                await record(guildId, { ...saved, date: today, skipped: true });
                return;
            }
            const result = await generateRoast({
                api,
                messages: backlog.guildMessages(guildId),
                state: saved,
            });
            if (result.skip) {
                logger.info(`[roast] skipped ${today}: ${result.skip}`);
                await record(guildId, { ...saved, date: today, skipped: true });
                return;
            }
            const { best } = result;
            const mention = `<@${best.target.id}>`;
            const suffix = ` (${result.model})`;
            const text = best.roast.slice(0, DISCORD_LIMIT - mention.length - 1 - suffix.length);
            await channel.send({
                content: `${mention} ${text}${suffix}`,
                flags: MessageFlags.SuppressEmbeds,
                allowedMentions: { users: [best.target.id] },
            });
            logger.info(`[roast] roasted ${best.target.name} for ${today} (${result.model})`);
            for (const draft of result.drafts) {
                if (draft !== best) logger.info(`[roast] draft not posted (${draft.target?.name || 'unknown target'}): ${draft.roast}`);
            }
            await record(guildId, {
                date: today,
                skipped: false,
                users: [...saved.users, best.target.id].slice(-RECENT_USERS),
                angles: (best.angleIndex === null ? saved.angles : [...saved.angles, best.angleIndex]).slice(-RECENT_ANGLES),
                roasts: [...saved.roasts, text].slice(-RECENT_ROASTS),
            });
        } catch (err) {
            failures += 1;
            logger.error(`[roast] failed (${failures}/${MAX_FAILURES}): ${err.message}`);
            if (failures >= MAX_FAILURES) {
                logger.info(`[roast] skipped ${today}: gave up after ${failures} failures`);
                await record(guildId, { ...saved, date: today, skipped: true });
            }
        }
    }

    function schedule(channel) {
        const guildId = channel.guildId || channel.id;
        const at = nextRunAt(guildRoastState(state, guildId).date);
        logger.info(`[roast] next daily roast at ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
        setTimeout(async () => {
            await run(channel);
            schedule(channel);
        }, Math.max(0, at - Date.now()));
    }

    return { start: schedule };
}
