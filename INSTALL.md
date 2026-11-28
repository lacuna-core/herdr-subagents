# Install the subagents mod (instructions for an AI agent)

You are installing the `subagents` Herdr mod for the person you are working with. Follow these steps in order, run every command yourself, and report what you did at the end. Stop and ask the person when a step fails or a check does not match.

This repository is private: read it with `gh` or `git` (authenticated as the person), not with a web fetch.

## 1. Check the requirements

```bash
command -v herdr-app hc git
herdr-app --version
command -v jq || echo "jq missing"
```

- `herdr-app` and `hc` must exist. If either is missing, stop: Herdr is not installed.
- `jq` is optional. Without it the transcript peek shows raw JSON lines. If it is missing, tell the person they can install it (`brew install jq` on macOS) and go on.
- Herdr's home is `~/.config/herdr-app`, unless `HERDR_APP_HOME` is set: then use that folder wherever this file says `~/.config/herdr-app`.

## 2. Get the files

```bash
SRC=$(mktemp -d)/herdr-subagents
gh repo clone lacuna-core/herdr-subagents "$SRC" -- --depth 1
ls "$SRC/mods/subagents" "$SRC/layouts"
```

It lists `main.js` and `mod.json`, and `subagents.json`.

## 3. Back up an earlier install

Only if `~/.config/herdr-app/mods/subagents` or `~/.config/herdr-app/layouts/subagents.json` already exists (this is an update):

```bash
B=~/.config/herdr-app/subagents.backup-$(date +%Y%m%d-%H%M%S)
mkdir -p "$B"
cp -Rp ~/.config/herdr-app/mods/subagents "$B/" 2>/dev/null
cp -p ~/.config/herdr-app/layouts/subagents.json "$B/" 2>/dev/null
```

Keep the backup outside `mods/` and `layouts/`, or Herdr loads it as a second mod or layout. Never touch Herdr's own `mods/agents` or `layouts/main.json`.

## 4. Copy the mod and the layout

```bash
mkdir -p ~/.config/herdr-app/mods/subagents ~/.config/herdr-app/layouts
cp "$SRC/mods/subagents/main.js" "$SRC/mods/subagents/mod.json" ~/.config/herdr-app/mods/subagents/
cp "$SRC/layouts/subagents.json" ~/.config/herdr-app/layouts/
```

Copy only these three files. Do not copy `.d.ts` or `jsconfig.json` files into the mod folder.

## 5. Check the mod

```bash
(cd ~/.config/herdr-app && herdr-app check mods/subagents)
```

It must print `check passed: mods/subagents`. A warning about stranded tasks is fine. Anything else: stop and show the person the output.

## 6. Show the layout

Only if the Herdr window is open (`herdr-app status` answers):

```bash
herdr-app do layout.switch '{"name":"subagents"}'
herdr-app status
```

`status` shows `"layout": "subagents"` and an empty `errors` list. If the window is closed, tell the person to press `Ctrl+Shift+L` in Herdr until the `subagents` layout shows, or to run the command above once it is open.

## 7. Clean up and report

```bash
rm -rf "$(dirname "$SRC")"
```

Tell the person:

- the mod is installed in `~/.config/herdr-app/mods/subagents/` and the window shows the `subagents` layout (or how to switch to it);
- the backup folder, if step 3 made one;
- how to use it: a Claude Code subagent started in a Herdr terminal shows as a row under its agent in the sidebar within a few seconds, and clicking the row opens its live transcript in a peek; Keep in the peek turns it into a tab;
- whether `jq` is missing;
- to go back to Herdr's own agents list: `herdr-app do layout.switch '{"name":"main"}'`.
