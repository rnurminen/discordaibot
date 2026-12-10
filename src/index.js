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

import { Client, Events, GatewayIntentBits } from 'discord.js';

import { Api } from './api.js';
import { createBacklog } from './backlog.js';
import { loadConfig } from './config.js';
import logger from './logger.js';
import { fetchTextChannel, isHumanMessage } from './messages.js';
import { createPrompt } from './prompt.js';
import { createDailyRoast } from './roast.js';

let config;
let api;
try {
    config = loadConfig();
    api = Api.fromEnv();
} catch (err) {
    logger.error(err.message);
    process.exit(1);
}

const backlog = await createBacklog();
const roast = await createDailyRoast({ api, backlog });
const prompt = createPrompt({ api });

let chatQueue = Promise.resolve();

function enqueueChat(task) {
    const run = chatQueue.then(task, task);
    chatQueue = run.then(() => undefined, () => undefined);
    return run;
}

async function handleChatMessage(message) {
    if (!isHumanMessage(message)) return;
    if (prompt.matches(message)) await prompt.handle(message);
}

async function openChatChannel(readyClient) {
    const channel = await fetchTextChannel(readyClient, config.chatChannelId, 'chat channel');
    const chatName = channel.name ? `#${channel.name}` : config.chatChannelId;
    logger.info(`Chat channel ${chatName}: !ai <prompt> or @${readyClient.user.username} (${api.model})`);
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

client.login(config.token).catch((err) => {
    logger.error(`Login failed: ${err.message}`);
    if (/disallowed intents/i.test(err.message)) {
        logger.error('In the developer portal, open Bot and turn on Message Content Intent under Privileged Gateway Intents, then start the bot again.');
    }
    process.exit(1);
});
