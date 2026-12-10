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

The model can read the chat backlog (see Daily roast) with a `read_chat_history` tool when a question is about what people said, or asks for a roast of someone. It can filter by person and by how many hours back, and gets at most 300 messages per call, newest kept. A person is found by user id, by the name they go by in the transcript, or by an id or name in `data/members.json`. A question can use the tool up to three times, one call at a time, and gets at most 60,000 characters of chat from all its calls together. A roast asked for this way follows the daily roast's rules but leaves its state alone.

To keep one person from running up the bill, each user gets one request every 20 seconds, 15 per rolling hour, and 40 per UTC day. All users together get 150 per UTC day. A request counts once, however many times it uses the tool. Reading the chat history has its own limit: 5 requests per user and 20 for all users together, per UTC day. Over that, a question is still answered, but without the tool. A prompt may be at most 1000 characters, and an answer at most 800 tokens, or 1500 tokens when it used the tool. Answers run at low effort, so the model's thinking, which counts toward those tokens, stays short. When a limit is hit the bot says once when to try again, then ignores that user until the limit clears. The limits are constants at the top of `src/prompt.js` and are kept in memory, so a restart clears them.

Up to three questions are answered at the same time, one per user. A fourth gets `Busy, try again in a moment.` `!usage` never waits for an answer.

## Regulars

`data/members.json` gives the model background on the server and its regulars, for both answers and roasts. Copy `members.example.json` to start one. People are matched by Discord user id, or by display name or username for an entry whose id is not in view. The file is optional and is read again whenever it changes, so edits need no restart.

In every transcript the model reads, and as the asker of a question, a regular with a user id in the file goes by their first name in the file, whatever display name they use at the moment. Someone else who takes one of those names shows up as `Name (different user)`, so they cannot pass for the regular. A regular listed without an id cannot be told apart this way.

## Daily roast

The bot keeps today's and yesterday's chat messages (UTC) in `data/backlog.json`. Edits and deletes are applied to it. The bot's own posts are kept too, for context, but the bot is never a roast target. On startup it fetches what was posted while it was down, never further back than 00:00 UTC yesterday.

Once a day, at 15:00 UTC plus a random 0 to 20 minutes, it sends that two-day transcript to the model. The model writes three drafts, each from one of three offered angles or none, and the one it judges funniest is posted in the chat channel. The other drafts are only logged. If the bot starts after 15:00 UTC and has not roasted that day, it does so shortly after startup. It never roasts twice on the same UTC date.

Only people with at least 5 messages and 150 characters in the backlog can be picked. People not roasted recently come first. The day is skipped when the backlog has fewer than 20 messages, when nobody qualifies, or when the model finds nothing worth roasting. A reply the bot cannot read is retried once before the day is skipped. `data/roast-state.json` records the date of the last roast or skip, and the recent targets, angles, and roast texts.

`npm run roast:dry` runs the same selection and prompt against the saved backlog and prints all three drafts with their target and angle, and marks the one picked. It posts nothing and does not change the state file. Pass a guild id to pick a guild: `npm run roast:dry -- <guildId>`.

## Claude API

Roasts and answers use the Claude API. Create a key in the [Claude Console](https://platform.claude.com/settings/keys) and set `CLAUDE_API_KEY`. The bot exits at startup if it is missing. `CLAUDE_MODEL` is optional and defaults to `claude-opus-5-5`.

An answer or roast is posted with the name of the model that wrote it. If the API returns an error, the bot logs it and replies to the command with `Couldn't answer that right now.` A failed daily roast is only logged. It is tried again ten minutes later, and after three failures the day is skipped.

## Budget

The bot adds up what every Claude API call costs, roasts and answers alike, from the token counts in each response and the price table in `src/usage.js`. The running total for the current UTC month is kept in `data/usage.json` and starts again from zero on the 1st. A model missing from the price table is counted at the `claude-opus-5-5` prices.

- `BUDGET_USD` is the monthly budget. Default 100.
- `BUDGET_CUTOFF_USD` is the spend at which the AI is paused for the rest of the month. Default 95. Set it below `BUDGET_USD`, since the call that crosses it is still paid for.

While paused the bot makes no API calls. `!ai` and mentions get `Out of AI budget for this month. Back on the 1st.`, at most once an hour per user, and the daily roast is skipped. The bot posts one warning in the chat channel when the month's spend passes 80% of `BUDGET_USD`, and one notice when it reaches the cutoff.

`!usage` shows the month's spend, for example `$12.40 of $100 used this month`. It works while the AI is paused and can be used once every 10 seconds per user.
