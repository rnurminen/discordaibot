//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import Anthropic from '@anthropic-ai/sdk';
import { createUsage } from './usage.js';

const DEFAULT_MODEL = 'claude-opus-5-5';
// Thinking tokens count toward this, so it is well above the longest reply.
const MAX_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 30_000;
const ERROR_LIMIT = 240;

function briefError(err) {
    const message = String(err?.message || err || 'request failed').replace(/\s+/g, ' ').trim();
    if (!message) return 'request failed';
    if (message.length <= ERROR_LIMIT) return message;
    return `${message.slice(0, ERROR_LIMIT - 3)}...`;
}

function apiError(err) {
    if (!(err instanceof Anthropic.APIError)) return briefError(err);
    const detail = briefError(err.error?.error?.message || err);
    return err.status ? `${err.status} ${detail}` : detail;
}

export class Api {
    static fromEnv(env = process.env) {
        const apiKey = env.CLAUDE_API_KEY?.trim() || '';
        if (!apiKey) throw new Error('Set CLAUDE_API_KEY. See .env.example.');
        return new Api(apiKey, env.CLAUDE_MODEL?.trim(), createUsage(env));
    }

    constructor(apiKey, model, usage = createUsage()) {
        this.model = model || DEFAULT_MODEL;
        this.usage = usage;
        this.client = new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS });
    }

    // Callers may still pass `temperature`. It is not sent: the Messages API
    // rejects it with a 400, and requests sample at the default of 1 anyway.
    //
    // `thinking: true` asks for deeper reasoning. On claude-opus-5-5 thinking is
    // adaptive and always on, and `budget_tokens` is rejected, so the depth is
    // set with the effort level. `effort` sets that level directly, for a
    // call that wants less thinking than the model's default.
    //
    // Every call is refused once the month's budget is used up, and the cost of
    // every response is added to the month's spend, so nothing escapes the count.
    async complete({ system, user, thinking = false, effort = '', maxTokens = MAX_TOKENS, timeoutMs = REQUEST_TIMEOUT_MS }) {
        const params = {
            model: this.model,
            max_tokens: maxTokens,
            system,
            messages: [{ role: 'user', content: user }],
        };
        if (thinking) {
            params.thinking = { type: 'adaptive' };
            params.output_config = { effort: 'high' };
        }
        if (effort) params.output_config = { effort };
        if (await this.usage.paused()) throw new Error('Out of AI budget for this month');
        let response;
        try {
            response = await this.client.messages.create(params, { timeout: timeoutMs });
        } catch (err) {
            throw new Error(`Claude API error: ${apiError(err)}`);
        }
        // Refusals and empty replies are billed too, so this comes first.
        await this.usage.record(this.model, response.usage);
        if (response.stop_reason === 'refusal') throw new Error('The model declined the request');
        const text = response.content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join('')
            .trim();
        if (!text) throw new Error('The model returned an empty response');
        return { text, model: response.model };
    }
}
