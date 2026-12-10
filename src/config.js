//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


export function loadConfig(env = process.env) {
    const token = env.DISCORD_TOKEN?.trim() || '';
    const chatChannelId = env.DISCORD_CHAT_CHANNEL_ID?.trim() || '';

    if (!token || !chatChannelId) {
        throw new Error('Set DISCORD_TOKEN and DISCORD_CHAT_CHANNEL_ID. See .env.example.');
    }

    return { token, chatChannelId };
}
