//
//
// Discord AI bot
//
// Copyright 2026 Riku Nurminen <riku@nurminen.dev>
//
// SPDX-License-Identifier: GPL-3.0-or-later
//
//


// Runs the daily roast against the saved backlog and prints the result.
// Posts nothing to Discord and leaves the roast state file alone.

import 'dotenv/config';

import { Api } from './api.js';
import { loadBacklog } from './backlog.js';
import { generateRoast, guildRoastState, loadRoastState } from './roast.js';

const backlog = await loadBacklog();
const guildId = process.argv[2] || backlog[0]?.guildId;
if (!guildId) {
    console.error('data/backlog.json has no messages from today or yesterday (UTC). Run the bot first.');
    process.exit(1);
}

const messages = backlog.filter((entry) => entry.guildId === guildId);
const state = guildRoastState(await loadRoastState(), guildId);
console.log(`Guild ${guildId}: ${messages.length} messages in the backlog`);

let result;
try {
    result = await generateRoast({ api: Api.fromEnv(), messages, state });
} catch (err) {
    console.error(err.message);
    process.exit(1);
}

if (result.candidates) {
    console.log(`Candidates: ${result.candidates.map((user) => `${user.name} (${user.count} messages)`).join(', ')}`);
}
if (result.skip) {
    console.log(`Skipped: ${result.skip}`);
} else {
    result.drafts.forEach((draft, i) => {
        const picked = draft === result.best ? '  <-- picked' : '';
        console.log(`\nDraft ${i + 1}${picked}`);
        console.log(`Target: ${draft.target ? `${draft.target.name} (${draft.target.id})` : 'not a candidate'}`);
        console.log(`Angle: ${draft.angle || 'none'}`);
        console.log(`Roast: ${draft.roast}`);
    });
    console.log(`\nModel: ${result.model}`);
}
