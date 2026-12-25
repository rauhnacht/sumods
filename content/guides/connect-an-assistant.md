---
title: Connect SUMods to Claude or ChatGPT
description: Let your AI assistant look up Sabancı courses, seats, exams and free rooms, and build a timetable you can open in SUMods.
updated: 2026-12-26
order: 7
tag: AI
---
AI assistants don't know this term's schedule, so they guess. Connect yours to SUMods and it can look things up instead. There is no SUMods account and nothing to install. **More → Tools → Ask an AI** shows the same steps as an animation.

## Claude

1. Open [Add SUMods to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=SUMods&connectorUrl=https%3A%2F%2Fsumods.com%2Fmcp). The name and address are filled in.
2. Check that the address is `https://sumods.com/mcp` and choose **Continue**.
3. Keep **No sign-in** and choose **Add**.
4. In a chat, turn SUMods on under **+ → Connectors**.

To add it by hand, open [Connectors](https://claude.ai/customize/connectors), choose **Add**, then **Add custom connector**, and paste the address. The free plan allows one custom connector. On a Team or Enterprise plan, an owner has to add it first.

## ChatGPT

1. Open [Plugins](https://chatgpt.com/plugins) on the web.
2. Choose **+**, then **Add custom MCP server**.
3. Enter a name, such as SUMods, and paste `https://sumods.com/mcp` under **Connection**.
4. For authentication, pick **No authentication**.
5. Read the warning, tick **I understand and want to continue**, then choose **Create as a plugin**.
6. Install the plugin. In a new chat, type **@** and pick SUMods.

If you don't see **Add custom MCP server**, your plan doesn't have it. OpenAI's help page names Business, Enterprise and Edu; on a Business plan an admin has to add it.

## Things to ask

- "Which core electives of Computer Science are open next term, and which still have seats?"
- "Build me a timetable for next term with CS 204, MATH 204 and PHYS 113. Keep Fridays free and nothing before 10:00."
- "Is there a free room in FASS tomorrow between 13:00 and 15:00?"
- "When are the finals of CS 201 and MATH 203?"
- "I entered in Fall 2024. What does the Economics degree ask for?"

When it builds a timetable, it gives you a link that opens it in SUMods. To ask about a timetable you already have, copy its link with **Share** on the Timetable page and paste it into the chat.

## What it can and can't see

The connection only reads what SUMods already shows to everyone. It can't see the timetable, plan or grades in your browser; the assistant knows only what you tell it. It can't register you for a course either. [Privacy](https://sumods.com/privacy/) says what happens to the questions it sends.

Assistants still make mistakes. Check seats and sections on BannerWeb before you register, and graduation rules with your advisor.

Another app that takes a remote MCP server works with the same address, without a key.
