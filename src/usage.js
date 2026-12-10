//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


// Tracks what the Claude API calls cost this month and pauses the AI at the cutoff.

import logger from './logger.js';
import { quietMessage, who } from './messages.js';
import { readData, writeData } from './state.js';

const USAGE_FILE = 'usage.json';
const DEFAULT_BUDGET_USD = 100;
const DEFAULT_CUTOFF_USD = 95;
// Share of BUDGET_USD at which the warning is posted.
const WARN_AT = 0.8;
const USAGE_COOLDOWN_MS = 10_000;

// USD per million tokens. A missing cache price is derived from the input price.
const PRICES = {
    'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};
// Unknown models are counted at these prices: better to overcount.
const FALLBACK_MODEL = 'claude-opus-5-5';
const CACHE_WRITE_FACTOR = 1.25;
const CACHE_READ_FACTOR = 0.1;

export const USAGE_COMMAND = /^!usage$/i;

const unpriced = new Set();

function costUsd(model, tokens) {
    let price = PRICES[model];
    if (!price) {
        if (!unpriced.has(model)) {
            unpriced.add(model);
            logger.warn(`[usage] no price for model ${model}, counting it at ${FALLBACK_MODEL} prices`);
        }
        price = PRICES[FALLBACK_MODEL];
    }
    const cacheWrite = price.cacheWrite ?? price.input * CACHE_WRITE_FACTOR;
    const cacheRead = price.cacheRead ?? price.input * CACHE_READ_FACTOR;
    return (
        (tokens?.input_tokens || 0) * price.input
        + (tokens?.output_tokens || 0) * price.output
        + (tokens?.cache_creation_input_tokens || 0) * cacheWrite
        + (tokens?.cache_read_input_tokens || 0) * cacheRead
    ) / 1_000_000;
}

function utcMonth(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 7);
}

function envUsd(value, fallback) {
    const amount = Number(value);
    return value?.trim() && Number.isFinite(amount) && amount > 0 ? amount : fallback;
}

function spent(usd) {
    return `$${usd.toFixed(2)}`;
}

function limit(usd) {
    return `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;
}

export function createUsage(env = process.env) {
    const budget = envUsd(env.BUDGET_USD, DEFAULT_BUDGET_USD);
    const cutoff = envUsd(env.BUDGET_CUTOFF_USD, DEFAULT_CUTOFF_USD);
    if (cutoff > budget) logger.warn(`[usage] BUDGET_CUTOFF_USD (${cutoff}) is above BUDGET_USD (${budget})`);

    let notify = null;
    let queue = Promise.resolve();

    // The file is read every time, so a dry run or a hand edit is picked up
    // without a restart. A new UTC month starts again from zero.
    async function load() {
        const month = utcMonth();
        const saved = await readData(USAGE_FILE, {});
        if (saved?.month !== month) return { month, usd: 0 };
        return { ...saved, usd: Number(saved.usd) || 0 };
    }

    function serial(task) {
        const run = queue.then(task, task);
        queue = run.then(() => undefined, () => undefined);
        return run;
    }

    // Posts the 80% warning or the cutoff notice if it is due and not sent yet
    // this month. Returns true when the state changed.
    async function postNotice(state) {
        if (!notify) return false;
        const total = `${spent(state.usd)} of ${limit(budget)} used`;
        let text = '';
        if (state.usd >= cutoff && !state.cutoffNotified) {
            text = `Out of AI budget for this month (${total}). Back on the 1st.`;
        } else if (state.usd >= budget * WARN_AT && !state.warned) {
            text = `AI budget warning: ${total} this month.`;
        }
        if (!text) return false;
        try {
            await notify(text);
        } catch (err) {
            logger.error(`[usage] could not post budget notice: ${err.message}`);
            return false;
        }
        logger.info(`[usage] posted: ${text}`);
        state.warned = true;
        if (state.usd >= cutoff) state.cutoffNotified = true;
        return true;
    }

    function announce() {
        return serial(async () => {
            try {
                const state = await load();
                if (await postNotice(state)) await writeData(USAGE_FILE, state);
            } catch (err) {
                logger.error(`[usage] could not check budget notices: ${err.message}`);
            }
        });
    }

    async function status() {
        const state = await load();
        return { usd: state.usd, budget, cutoff, paused: state.usd >= cutoff };
    }

    return {
        status,
        announce,

        // `send(text)` posts a budget notice in the chat channel.
        setNotifier(send) {
            notify = send;
        },

        // True when this month's spend is at or above the cutoff. Also makes
        // sure the cutoff notice has gone out.
        async paused() {
            const { paused } = await status();
            if (paused) await announce();
            return paused;
        },

        // Adds one response's cost to the month. Never throws.
        record(model, tokens) {
            return serial(async () => {
                try {
                    const cost = costUsd(model, tokens);
                    const state = await load();
                    state.usd = Math.round((state.usd + cost) * 1e6) / 1e6;
                    await writeData(USAGE_FILE, state);
                    logger.info(`[usage] +$${cost.toFixed(4)} (${model}), ${spent(state.usd)} of ${limit(budget)} this month`);
                    if (await postNotice(state)) await writeData(USAGE_FILE, state);
                } catch (err) {
                    logger.error(`[usage] could not record spend: ${err.message}`);
                }
            });
        },
    };
}

export function createUsageCommand({ usage }) {
    const lastAt = new Map();

    return {
        matches(message) {
            return USAGE_COMMAND.test(String(message?.content || '').trim());
        },

        async handle(message) {
            const userId = message.author.id;
            const now = Date.now();
            if (now - (lastAt.get(userId) || 0) < USAGE_COOLDOWN_MS) return;
            lastAt.set(userId, now);
            try {
                const { usd, budget, paused } = await usage.status();
                const suffix = paused ? ' (AI paused)' : '';
                await message.reply(quietMessage(`${spent(usd)} of ${limit(budget)} used this month${suffix}`));
            } catch (err) {
                logger.error(`[!usage] ${who(message)} failed: ${err.message}`);
            }
        },
    };
}
