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
import logger from './logger.js';
import { createUsage } from './usage.js';

const DEFAULT_MODEL = 'claude-opus-5-5';
// Thinking tokens count toward this, so it is well above the longest reply.
const MAX_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_TOOL_ROUNDS = 3;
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

// Runs the first tool call in a response and returns the tool_result blocks.
// Only one call runs per round, so a round costs at most one tool result
// however many calls the model makes at once. A failed or unknown tool is
// reported to the model without the error text, which is only logged.
async function runTools(tools, content) {
    const results = [];
    for (const block of content) {
        if (block.type !== 'tool_use') continue;
        const result = { type: 'tool_result', tool_use_id: block.id };
        if (results.length) {
            result.content = 'Not run: one tool call at a time.';
            result.is_error = true;
        } else {
            try {
                const tool = tools.find((candidate) => candidate.name === block.name);
                if (!tool) throw new Error('unknown tool');
                result.content = String(await tool.run(block.input)) || 'No result.';
            } catch (err) {
                logger.error(`Tool ${briefError(block.name)} failed: ${briefError(err)}`);
                result.content = 'The tool failed.';
                result.is_error = true;
            }
        }
        results.push(result);
    }
    return results;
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
    // `tools` are { name, description, input_schema, run } objects the model may
    // call. `run(input)` returns the result as text. After MAX_TOOL_ROUNDS
    // rounds of calls the model has to answer. `toolMaxTokens` replaces
    // `maxTokens` once a tool has been used.
    async complete({ system, user, tools = [], thinking = false, effort = '', maxTokens = MAX_TOKENS, toolMaxTokens = maxTokens, timeoutMs = REQUEST_TIMEOUT_MS }) {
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
        if (tools.length) {
            params.tools = tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
        }
        let response = await this.send(params, timeoutMs);
        let toolRounds = 0;
        while (response.stop_reason === 'tool_use' && toolRounds < MAX_TOOL_ROUNDS) {
            toolRounds += 1;
            // The whole content goes back, thinking blocks included.
            params.messages.push(
                { role: 'assistant', content: response.content },
                { role: 'user', content: await runTools(tools, response.content) },
            );
            params.max_tokens = toolMaxTokens;
            // The last call may not use tools. The definitions stay in the
            // request, since the messages now hold tool calls.
            if (toolRounds === MAX_TOOL_ROUNDS) params.tool_choice = { type: 'none' };
            response = await this.send(params, timeoutMs);
        }
        const text = response.content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join('')
            .trim();
        if (!text) throw new Error('The model returned an empty response');
        return { text, model: response.model, toolRounds };
    }

    // One Messages API call. Every call is refused once the month's budget is
    // used up, and the cost of every response is added to the month's spend,
    // so nothing escapes the count.
    async send(params, timeoutMs) {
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
        return response;
    }
}
