---
title: Connect SUMods to Claude, ChatGPT or Gemini
description: Let your AI assistant look up Sabancı courses, seats, exams and free rooms, and build a timetable you can open in SUMods.
updated: 2026-12-25
order: 7
tag: AI
---
AI assistants don't know this term's schedule, so they guess. Connect yours to SUMods and it can look things up instead. There is no account and nothing to install; you add one address:

`https://sumods.com/mcp`

## Claude

1. Open [Connectors](https://claude.ai/customize/connectors) on the web.
2. Choose **+ Add**, then **Add custom connector**.
3. Paste the address and choose **Continue**. For the sign-in method, pick **No sign-in**.
4. Choose **Add**.

In a chat, turn SUMods on under **+ → Connectors**. The free plan allows one custom connector. On a Team or Enterprise plan, an owner has to add it first.

## ChatGPT

1. Open [Plugins](https://chatgpt.com/plugins) on the web.
2. Choose **+**, then **Add custom MCP server**.
3. Enter a name, such as SUMods, and paste the address under **Connection**.
4. For authentication, pick **No authentication**.
5. Read the warning, tick **I understand and want to continue**, then choose **Create as a plugin**.
6. Install the plugin. In a new chat, type **@** and pick SUMods.

If you don't see **Add custom MCP server**, your plan doesn't have it. OpenAI's help page names Business, Enterprise and Edu; on a Business plan an admin has to add it.

## Gemini

Google offers this only to people aged 18 or over in the US, in English, with a personal Google account and **History** on. A school account doesn't work. If that fits you:

1. Open [Gemini](https://gemini.google.com) on the web.
2. Go to **Settings → Connected Apps**. If it isn't there, open **Personal Intelligence** first.
3. Under **Custom apps**, paste the address and choose **Next**, then follow the steps.
4. In a chat, type **@** and pick SUMods. It then works in the mobile app too.

### Gemini CLI

If you use Gemini in the terminal, add SUMods with one command:

`gemini mcp add --scope user --transport http sumods https://sumods.com/mcp`

## If yours can't connect

Open **More → Tools → Ask an AI** in SUMods and copy the prompt. It carries your timetable, plan and remaining requirements as text, so it works in any assistant, on any plan. It can't look up new seats or build a timetable for you.

Any other app that takes a remote MCP server works with the same address, with no key.

## Things to ask

- "Which core electives of Computer Science are open next term, and which still have seats?"
- "Build me a timetable for next term with CS 204, MATH 204 and PHYS 113. Keep Fridays free and nothing before 10:00."
- "Is there a free room in FASS tomorrow between 13:00 and 15:00?"
- "When are the finals of CS 201 and MATH 203?"
- "I entered in Fall 2024. What does the Economics degree ask for?"

When it builds a timetable, it gives you a link that opens it in SUMods. To ask about a timetable you already have, copy its link with **Share** on the Timetable page and paste it into the chat.

## What it can and can't see

The connection only reads what SUMods already shows to everyone. It can't see the timetable, plan or grades in your browser; the assistant knows only what you tell it. It can't register you for a course either.

Assistants still make mistakes. Check seats and sections on BannerWeb before you register, and graduation rules with your advisor.
