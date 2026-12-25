#!/usr/bin/env python3
"""Checks tools/chatgpt-plugin against OpenAI's submission limits and packs it as dist/sumods-chatgpt.zip.

  python3 tools/build_chatgpt_plugin.py            the limits: https://developers.openai.com/plugins/deploy/submission-errors
"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tools" / "chatgpt-plugin"
CATEGORIES = {"Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics", "Communication",
              "Education & Research", "Security", "Finance", "Healthcare", "Travel", "Entertainment", "Other"}


def problems(plugin: dict, mcp: dict) -> list[str]:
    ext = plugin["extensions"]["com.openai"]
    ui, cases = ext["interface"], ext["review"]["test_cases"]
    out = [f"{k} is empty or over {n} characters" for k, n in
           (("displayName", 30), ("shortDescription", 30), ("longDescription", 4000), ("developerName", 80)) if not 0 < len(ui.get(k, "")) <= n]
    out += [f"{k} must be an https address" for k in ("websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL")
            if not ui.get(k, "").startswith("https://") or len(ui[k]) > 1024]
    if ui.get("category") not in CATEGORIES:
        out.append("unknown category")
    prompts = ui.get("defaultPrompt", [])
    if len(prompts) > 3 or len(set(prompts)) != len(prompts) or any(not 0 < len(p) <= 128 or "@" in p for p in prompts):
        out.append("at most 3 different starter prompts of 128 characters, without @")
    if len(ui.get("capabilities", [])) > 20 or len(plugin.get("keywords", [])) > 25:
        out.append("too many capabilities or keywords")
    if len(cases["positive"]) != 5 or len(cases["negative"]) != 3:
        out.append("exactly 5 positive and 3 negative test cases")
    if any(not c.get(k) for c in cases["positive"] for k in ("description", "prompt", "tools_triggered", "expected_behavior")):
        out.append("a positive test case lacks a field")
    servers = list(mcp["mcpServers"].values())
    if len(servers) != 1 or servers[0]["extensions"]["com.openai"]["auth"]["type"] != "none":
        out.append("one server, without sign-in")
    return out


def main() -> int:
    plugin, mcp = (json.loads((SRC / n).read_text(encoding="utf-8")) for n in ("plugin.json", "mcp.json"))
    bad = problems(plugin, mcp)
    if bad:
        print("\n".join(bad), file=sys.stderr)
        return 1
    target = ROOT / "dist" / "sumods-chatgpt.zip"
    target.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(SRC / "plugin.json", "plugin.json")
        z.write(SRC / "mcp.json", "mcp.json")
        z.write(ROOT / "icons" / "icon-512.png", "assets/logo.png")
    print(f"{target.relative_to(ROOT)}: version {plugin['version']}, {target.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
