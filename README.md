# Discord roast and AI bot

Answers questions and roasts people in one Discord channel, using the Claude API.

## Setup

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and add a bot. Copy the bot token.
2. Invite the bot to your server with the `bot` scope and the Send Messages permission. Under **Bot → Privileged Gateway Intents**, turn on **Message Content Intent**. The bot needs that to read the chat. In the chat channel, also allow View Channel and Read Message History.
3. Turn on Developer Mode in Discord, then copy the chat channel id.
4. Install and configure:

```bash
cp .env.example .env
# set DISCORD_TOKEN, DISCORD_CHAT_CHANNEL_ID, and CLAUDE_API_KEY
npm install
npm start
```

The bot only reads and answers in the channel named by `DISCORD_CHAT_CHANNEL_ID`.

## Asking the AI

`!ai <prompt>` asks that question. Mentioning the bot does the same thing: `@Botname <prompt>`. The text after the mention is the question. The bot tells it to keep the answer short: a sentence or two for a simple question, a short paragraph for a broader one. The reply names the model that answered.

## Daily roast

The bot keeps today's and yesterday's chat messages (UTC) in `data/backlog.json`. On startup it fetches what was posted while it was down, never further back than 00:00 UTC yesterday.

Once a day, at 15:00 UTC plus a random 0 to 20 minutes, it sends that two-day transcript to the model, which picks one person and roasts them in the chat channel. If the bot starts after 15:00 UTC and has not roasted that day, it does so shortly after startup. It never roasts twice on the same UTC date.

Only people with at least 5 messages and 150 characters in the backlog can be picked. People not roasted recently come first. The day is skipped when the backlog has fewer than 20 messages, when nobody qualifies, or when the model finds nothing worth roasting. `data/roast-state.json` records the date of the last roast or skip, and the recent targets, angles, and roast texts.

`npm run roast:dry` runs the same selection and prompt against the saved backlog and prints the target, the angle, and the roast. It posts nothing and does not change the state file. Pass a guild id to pick a guild: `npm run roast:dry -- <guildId>`.

## Claude API

Roasts and answers use the Claude API. Create a key in the [Claude Console](https://platform.claude.com/settings/keys) and set `CLAUDE_API_KEY`. The bot exits at startup if it is missing. `CLAUDE_MODEL` is optional and defaults to `claude-opus-5-5`.

An answer or roast is posted with the name of the model that wrote it. If the API returns an error, the bot logs it and replies to the command with `Claude API error: <error>`. A failed daily roast is only logged. It is tried again ten minutes later, and after three failures the day is skipped.
