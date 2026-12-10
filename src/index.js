//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


import 'dotenv/config';

import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';

import { Api } from './api.js';
import { createBacklog } from './backlog.js';
import { loadConfig } from './config.js';
import logger from './logger.js';
import { loadMembers } from './members.js';
import { fetchTextChannel, isHumanMessage, quietMessage } from './messages.js';
import { createPrompt } from './prompt.js';
import { createDailyRoast } from './roast.js';
import { createUsageCommand } from './usage.js';

let config;
let api;
try {
    config = loadConfig();
    api = Api.fromEnv();
} catch (err) {
    logger.error(err.message);
    process.exit(1);
}

if (!await loadMembers()) logger.info('Members: no data/members.json, running without background on the regulars');
const backlog = await createBacklog();
const roast = await createDailyRoast({ api, backlog });
const prompt = createPrompt({ api, backlog });
const usageCommand = createUsageCommand({ usage: api.usage });

let chatQueue = Promise.resolve();

function enqueueChat(task) {
    const run = chatQueue.then(task, task);
    chatQueue = run.then(() => undefined, () => undefined);
    return run;
}

async function handleChatMessage(message) {
    if (!isHumanMessage(message)) return;
    if (usageCommand.matches(message)) await usageCommand.handle(message);
    else if (prompt.matches(message)) await prompt.handle(message);
}

async function openChatChannel(readyClient) {
    const channel = await fetchTextChannel(readyClient, config.chatChannelId, 'chat channel');
    const chatName = channel.name ? `#${channel.name}` : config.chatChannelId;
    logger.info(`Chat channel ${chatName}: !ai <prompt> or @${readyClient.user.username} (${api.model})`);
    try {
        const { usd, budget, cutoff, paused } = await api.usage.status();
        logger.info(`Budget: $${usd.toFixed(2)} of $${budget} used this month, AI pauses at $${cutoff}${paused ? ' (paused now)' : ''}`);
    } catch (err) {
        logger.error(`Could not read data/usage.json: ${err.message}`);
    }
    api.usage.setNotifier((text) => channel.send(quietMessage(text)));
    await api.usage.announce();
    try {
        const added = await backlog.fill(channel);
        logger.info(`Backlog: backfilled ${added} messages from ${chatName}`);
    } catch (err) {
        logger.error(`Could not backfill ${chatName}: ${err.message}`);
    }
    roast.start(channel);
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
    // Edits and deletes of messages from before this run arrive as partials.
    partials: [Partials.Message],
});

client.on(Events.Error, (err) => {
    logger.error(`Discord error: ${err.message}`);
});

client.on(Events.Warn, (message) => {
    logger.warn(`Discord warning: ${message}`);
});

client.on(Events.ShardDisconnect, (event, shardId) => {
    logger.warn(`Discord shard ${shardId} disconnected (${event?.code ?? 'unknown'})`);
});

client.on(Events.ShardReconnecting, (shardId) => {
    logger.info(`Discord shard ${shardId} reconnecting`);
});

client.on(Events.ShardResume, (shardId, replayed) => {
    logger.info(`Discord shard ${shardId} resumed (${replayed} events replayed)`);
});

client.once(Events.ClientReady, async (readyClient) => {
    logger.info(`Logged in as ${readyClient.user.tag}`);
    await openChatChannel(readyClient);
});

client.on(Events.MessageCreate, (message) => {
    if (message.channelId !== config.chatChannelId) return;
    backlog.add(message);
    enqueueChat(() => handleChatMessage(message));
});

client.on(Events.MessageUpdate, (oldMessage, message) => {
    if (message.channelId === config.chatChannelId) backlog.update(message);
});

client.on(Events.MessageDelete, (message) => {
    if (message.channelId === config.chatChannelId) backlog.remove(message.id);
});

client.login(config.token).catch((err) => {
    logger.error(`Login failed: ${err.message}`);
    if (/disallowed intents/i.test(err.message)) {
        logger.error('In the developer portal, open Bot and turn on Message Content Intent under Privileged Gateway Intents, then start the bot again.');
    }
    process.exit(1);
});
