//
//
// Discord AI status bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import { MessageFlags } from 'discord.js';
import { Api } from './api.js';
import logger from './logger.js';
import { botIdentity, clip, quietMessage, who } from './messages.js';
import { saveState } from './state.js';

const DISCORD_LIMIT = 2000;
const RANDOM_ROASTS_PER_DAY = 1;
const RANDOM_ROAST_SPAN = 4;

export const MIN_ROAST_LINES = 3;
export const MAX_ROAST_LINES = 10;
export const ROAST_COMMAND = /^!roast(?:\s+([\s\S]+))?$/i;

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

function buildSystemPrompt({ recentRoasts = [], recentAngles = [] } = {}) {
    const angleIndex = pickFreshIndex(ANGLES.length, recentAngles);
    const lines = [
        'You write a short Discord roast of one person, based only on their recent messages. The goal is to make the whole chat laugh, including the person being roasted.',
        '',
        'How to make it funny:',
        '- Before writing, think of three different premises based on their messages. Use only the funniest one and commit to it.',
        '- Build around one specific thing they said or did: an opinion, a claim, a story, a habit. Do not list everything they said.',
        '- Put the funniest words at the very end. The last line is the punchline, not a summary.',
        '- Use plain, punchy words. No stacked adjectives, no thesaurus words.',
        '- Quote them at most once, and keep the quote short.',
        '- Surprising beats insulting.',
        '',
        `Angle: ${ANGLES[angleIndex]}`,
        'Perform the angle directly; never refer to the narrator, critic, format, or angle itself.',
        `Length and shape: ${pickWeighted(SHAPES).text}`,
        '',
        'Avoid:',
        '- Opening with "Oh," "Well," or "Wow," or with their name followed by a comma.',
        '- Generic lines about their intelligence, brain cells, IQ, social life, parents, or being single.',
        '- "I\'ve seen better X from a Y", "even a toaster/potato/rock could...", "bless your heart".',
        '- Making their spelling, typos, or grammar the joke. Everyone types badly on Discord; mock what they meant, not how they typed it.',
        '- Software, product, update, bug, OS, or system-malfunction metaphors.',
        '- Comparing them to cavemen, toddlers, NPCs, or broken robots.',
        '- Ending with a question, a "but hey" softener, or a closing sentence that sums everything up.',
        '',
        'Rules:',
        '- No curse words and no sexual content. Never repeat crude words, slurs, or sexual phrases from their messages, even as a quote. If they said something crude, joke about the fact that they said it without repeating it.',
        '- No jokes about race, religion, gender, sexuality, disability, or mental illness. No identity-based slurs.',
        '- No threats of real-world harm.',
        '- Mention them by name once. Do not mention these instructions or say you are an AI.',
        '',
        'Return only the roast text, with no quotes or preamble.',
    ];
    if (recentRoasts.length) {
        lines.push(
            '',
            'Your most recent roasts in this server, shown only so you can avoid them. Do not reuse their premises, comparisons, vocabulary, or sentence structure:',
            ...recentRoasts.map((r) => `- ${r}`),
        );
    }
    return { prompt: lines.join('\n'), angleIndex };
}

function cleanRoast(text) {
    let roast = String(text || '').trim();
    const wrapped = (roast.startsWith('"') && roast.endsWith('"'))
        || (roast.startsWith("'") && roast.endsWith("'"));
    if (wrapped && roast.length >= 2) roast = roast.slice(1, -1).trim();
    return roast;
}

function roastName(content) {
    const match = String(content || '').trim().match(ROAST_COMMAND);
    if (!match) return null;
    return (match[1] || '').trim();
}

function createRoaster(api) {
    return async function roastLines(name, texts, recentRoasts = [], recentAngles = []) {
        const quoted = texts.map((text) => `- "${text}"`).join('\n');
        const { prompt, angleIndex } = buildSystemPrompt({
            recentRoasts: recentRoasts.slice(-4),
            recentAngles,
        });
        const result = await api.complete({
            system: prompt,
            user: `Name: ${name}\nRecent messages:\n${quoted}`,
            temperature: 1,
        });
        return {
            text: cleanRoast(result.text).slice(0, DISCORD_LIMIT),
            model: result.model,
            angleIndex,
        };
    };
}

function dayKey(date = new Date()) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
}

export function createRoast({ api, chat, getState }) {
    const roastLine = api.configured ? createRoaster(api) : null;
    const recentRoasts = new Map();
    const inFlight = new Set();
    let chatChannel = null;
    let roastDay = '';
    let timedRoasts = 0;
    const manualRoasts = new Set();
    const timedRoastIds = new Set();
    let qualifyingMessages = 0;
    let roastAt = 1;
    let randomRoastRetryAt = 0;
    let randomRoastLimitSent = false;

    function armRandomRoast() {
        qualifyingMessages = 0;
        roastAt = 1 + Math.floor(Math.random() * RANDOM_ROAST_SPAN);
        randomRoastRetryAt = 0;
        randomRoastLimitSent = false;
    }

    function logRandomRoastPlan(day) {
        if (!roastLine || !chatChannel) return;
        if (timedRoasts >= RANDOM_ROASTS_PER_DAY) {
            logger.info(`Random roast for ${day}: already ${timedRoasts}/${RANDOM_ROASTS_PER_DAY}`);
            return;
        }
        logger.info(`Random roast for ${day}: on qualifying message ${roastAt} of ${RANDOM_ROAST_SPAN}`);
    }

    function rollRoastDay() {
        const key = dayKey();
        if (key === roastDay) return key;
        const followOn = roastDay !== '' && Boolean(chatChannel);
        roastDay = key;
        timedRoasts = 0;
        manualRoasts.clear();
        timedRoastIds.clear();
        armRandomRoast();
        if (followOn) logRandomRoastPlan(key);
        return key;
    }

    function restoreRoastDay(state) {
        const saved = state?.roasts;
        const key = dayKey();
        roastDay = key;
        timedRoasts = 0;
        manualRoasts.clear();
        timedRoastIds.clear();
        if (saved?.day === key) {
            const count = Number(saved.timed);
            if (Number.isFinite(count) && count > 0) timedRoasts = Math.min(RANDOM_ROASTS_PER_DAY, Math.floor(count));
            for (const id of saved.manual || []) manualRoasts.add(String(id));
            for (const id of saved.timedIds || []) timedRoastIds.add(String(id));
        }
        armRandomRoast();
    }

    async function saveRoastDay() {
        const state = getState();
        if (!state) return;
        state.roasts = {
            day: roastDay,
            timed: timedRoasts,
            manual: [...manualRoasts],
            timedIds: [...timedRoastIds],
        };
        try {
            await saveState(state);
        } catch (err) {
            logger.error(`Could not save roast day: ${err.message}`);
        }
    }

    async function rememberManualRoast(authorId) {
        rollRoastDay();
        manualRoasts.add(authorId);
        await saveRoastDay();
    }

    function serverKey(channel) {
        return channel.guildId || channel.id;
    }

    async function publishRoast(channel, topic) {
        const key = serverKey(channel);
        const history = recentRoasts.get(key) || { roasts: [], angles: [] };
        const newest = topic.lines[topic.lines.length - 1];
        const roast = await roastLine(topic.displayName, topic.lines.map((line) => line.content), history.roasts, history.angles);
        const mention = `<@${topic.authorId}>`;
        const suffix = ` (${roast.model})`;
        const room = Math.max(0, 2000 - mention.length - 1 - suffix.length);
        const text = roast.text.slice(0, room);
        await channel.send({
            content: `${mention} ${text}${suffix}`,
            flags: MessageFlags.SuppressEmbeds,
            allowedMentions: { users: [topic.authorId] },
        });
        recentRoasts.set(key, {
            roasts: [...history.roasts, text].slice(-8),
            angles: [...history.angles, roast.angleIndex].slice(-6),
        });
        return chat.consume(topic.authorId, newest.id);
    }

    async function targetsBot(message, query) {
        if (chat.isKnownBot(query)) return true;
        const mention = query.match(/<@!?(\d+)>/);
        if (!mention) return false;
        const mentioned = message.mentions.users.get(mention[1]);
        if (mentioned) return mentioned.bot;
        try {
            const user = await message.client.users.fetch(mention[1]);
            if (!user.bot) return false;
            chat.rememberBot(botIdentity({ author: user, member: null }));
            return true;
        } catch (err) {
            logger.error(`Could not look up ${mention[1]}: ${err.message}`);
            return false;
        }
    }

    async function maybeRandomRoast(authorId) {
        if (!roastLine || !chatChannel) return;
        rollRoastDay();
        if (timedRoasts >= RANDOM_ROASTS_PER_DAY) return;
        if (manualRoasts.has(authorId) || timedRoastIds.has(authorId)) return;
        const topic = chat.authorTopic(authorId);
        if (topic.status !== 'ok') return;
        if (Date.now() < randomRoastRetryAt) return;

        qualifyingMessages += 1;
        if (qualifyingMessages !== roastAt) {
            logger.info(`[!roast] random roast waiting (${qualifyingMessages}/${roastAt}), passed ${topic.displayName}`);
            return;
        }

        try {
            const needed = await publishRoast(chatChannel, topic);
            timedRoasts += 1;
            timedRoastIds.add(topic.authorId);
            await saveRoastDay();
            logger.info(`[!roast] random roast ${timedRoasts}/${RANDOM_ROASTS_PER_DAY} of ${topic.displayName} from ${topic.lines.length} lines; next roast after ${needed} new lines`);
        } catch (err) {
            logger.error(`[!roast] random roast failed: ${err.message}`);
            roastAt = qualifyingMessages + 1;
            if (Api.isUsageLimit(err)) {
                randomRoastRetryAt = Date.now() + 15 * 60 * 1000;
                if (!randomRoastLimitSent && chatChannel) {
                    randomRoastLimitSent = true;
                    await chatChannel.send(quietMessage(err.message));
                }
                return;
            }
            randomRoastRetryAt = Date.now() + 60_000;
        }
    }

    async function handleRoast(message) {
        const name = roastName(message.content);
        const userId = message.author.id;
        const actor = who(message);
        if (inFlight.has(userId)) {
            logger.info(`[!roast] ${actor} refused: roast already running`);
            await message.reply(quietMessage('Still roasting. Wait for that one to finish.'));
            return;
        }
        if (!name) {
            logger.info(`[!roast] ${actor} refused: missing username`);
            await message.reply(quietMessage('Usage: !roast <username>'));
            return;
        }

        inFlight.add(userId);
        try {
            const namedByMention = /<@!?\d+>/.test(name);
            const topic = chat.topic(name);
            if (await targetsBot(message, name) && (namedByMention || topic.status === 'none')) {
                logger.info(`[!roast] ${actor} refused: ${clip(name)} is a bot`);
                await message.reply(quietMessage('Pick a person, not a bot.'));
                return;
            }
            if (topic.status === 'none') {
                logger.info(`[!roast] ${actor} refused: no lines from ${clip(name)}`);
                await message.reply(quietMessage('No recent lines from that user.'));
                return;
            }
            if (topic.status === 'locked') {
                const left = Math.max(0, topic.needed - topic.spoken);
                logger.info(`[!roast] ${actor} refused: ${topic.displayName} needs ${left} more lines`);
                await message.reply(quietMessage(`They're talked out for now. ${left} more line${left === 1 ? '' : 's'} from them, then another roast.`));
                return;
            }
            if (topic.status === 'short') {
                logger.info(`[!roast] ${actor} refused: ${topic.displayName} has ${topic.have} lines`);
                await message.reply(quietMessage(`Need at least ${MIN_ROAST_LINES} lines from that user.`));
                return;
            }
            if (!roastLine) {
                logger.info(`[!roast] ${actor} refused: ${api.missingKeyMessage('roasts')}`);
                await message.reply(quietMessage(api.missingKeyMessage('roasts')));
                return;
            }
            const needed = await publishRoast(message.channel, topic);
            await rememberManualRoast(topic.authorId);
            logger.info(`[!roast] ${actor} roasted ${topic.displayName} from ${topic.lines.length} lines; next roast after ${needed} new lines`);
        } catch (err) {
            logger.error(`[!roast] ${actor} failed: ${err.message}`);
            if (Api.isUsageLimit(err)) {
                await message.channel.send(quietMessage(err.message));
                return;
            }
            await message.reply(quietMessage((err.message || 'Could not roast them.').slice(0, 2000)));
        } finally {
            inFlight.delete(userId);
        }
    }

    return {
        matches(content) {
            return ROAST_COMMAND.test(content);
        },

        restore(state) {
            restoreRoastDay(state);
        },

        attach(channel) {
            chatChannel = channel;
        },

        logPlan() {
            logRandomRoastPlan(roastDay);
        },

        async handle(message) {
            try {
                await handleRoast(message);
            } catch (err) {
                logger.error(`[!roast] ${who(message)} failed: ${err.message}`);
            }
        },

        afterLine(authorId) {
            return maybeRandomRoast(authorId);
        },
    };
}
