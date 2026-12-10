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
        return new Api(apiKey, env.CLAUDE_MODEL?.trim());
    }

    constructor(apiKey, model) {
        this.model = model || DEFAULT_MODEL;
        this.client = new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS });
    }

    // Callers may still pass `temperature`. It is not sent: the Messages API
    // rejects it with a 400, and requests sample at the default of 1 anyway.
    async complete({ system, user }) {
        let response;
        try {
            response = await this.client.messages.create({
                model: this.model,
                max_tokens: MAX_TOKENS,
                system,
                messages: [{ role: 'user', content: user }],
            });
        } catch (err) {
            throw new Error(`Claude API error: ${apiError(err)}`);
        }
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
