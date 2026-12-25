# SUMods in ChatGPT's directory

Once it's published, anyone can install SUMods in ChatGPT without adding a custom server. `python3 tools/build_chatgpt_plugin.py`
checks `tools/chatgpt-plugin/` against OpenAI's limits and writes `dist/sumods-chatgpt.zip`. Guide: https://developers.openai.com/plugins/deploy/submission

## Before anything else: the data rule

OpenAI's guidelines (3.5) say not to scrape websites without authorization, and that plugins which are mainly unofficial connectors
to someone else's service can't be approved. SUMods collects its data from the university's pages,
so get a short written OK from the university first; the form asks you to confirm that you follow the rules.

## Steps

1. **Identity** — verify yourself at https://platform.openai.com/settings/organization/general. The directory shows the verified name as the publisher.
2. **Upload** — https://platform.openai.com/plugins → **Upload new or existing plugin** → the ZIP. The listing, icon, links, test cases and release notes come from it. The site's `/terms/` and `/privacy/` have to be live.
3. **Connect the server** — **MCPs** → **Connect**: `https://sumods.com/mcp`, no authentication. The portal shows a token; it has to be served as plain text at `https://sumods.com/.well-known/openai-apps-challenge`. The token isn't secret: put it in that file in the repo and deploy.
4. **Scan** — all eight tools should appear as read-only. If it asks to justify the hints: *Every tool only looks things up in SUMods's own data. None changes, sends or deletes anything (readOnlyHint true, destructiveHint false). They cover one fixed catalog, not the open web (openWorldHint false).*
5. **Video** — a screen recording of the five test prompts working in ChatGPT, on a link reviewers can open. Custom servers need a Business, Enterprise or Edu plan according to OpenAI's help page; if **Add custom MCP server** isn't in Plugins, https://platform.openai.com/playground takes the same address under **Tools → Add → MCP Server** (API use is billed).
6. **Submit for review**, then **Publish plugin** once approved. After that, point `CHATGPT_ADD` in `app.js` at the listing and shorten the steps in `AI_STEPS` and the guide.

To change the listing or test cases, edit `plugin.json`, raise `version`, build and upload again.
