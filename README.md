# Subagents

A Herdr mod: the agents list in the sidebar, with each agent's sub-agents, Claude Code subagents and long-running background commands nested under it. Clicking a Claude Code subagent opens its transcript, followed live, in a peek over its agent's tab.

## Requirements

- [Herdr](https://github.com/herdrdev/herdr-app) (`herdr-app` and `hc`). Tested with herdr-app 0.1.18, hc 0.1.22 and Claude Code 2.1.326.
- `jq` for a readable transcript (`brew install jq`). Without it the transcript shows Claude Code's raw JSON lines.

## Install with Claude Code

Paste this into Claude Code or another coding agent:

```
Install the herdr subagents mod using the instructions at https://raw.githubusercontent.com/lacuna-core/herdr-subagents/main/INSTALL.md
```

The agent checks the requirements, backs up an earlier install, copies the files, checks the mod and switches Herdr to its layout. To update, paste the same line again.

## Install by hand

1. Clone this repository:

   ```bash
   git clone https://github.com/lacuna-core/herdr-subagents.git
   cd herdr-subagents
   ```

2. Copy the mod into Herdr's mods folder:

   ```bash
   mkdir -p ~/.config/herdr-app/mods/subagents
   cp mods/subagents/main.js mods/subagents/mod.json ~/.config/herdr-app/mods/subagents/
   ```

3. Copy the layout that shows this mod in place of Herdr's own agents list:

   ```bash
   cp layouts/subagents.json ~/.config/herdr-app/layouts/
   ```

4. Check that the mod loads:

   ```bash
   (cd ~/.config/herdr-app && herdr-app check mods/subagents)
   ```

   It prints `check passed: mods/subagents`.

5. Switch Herdr to the new layout. Press `Ctrl+Shift+L` until the window shows it, or run:

   ```bash
   herdr-app do layout.switch '{"name":"subagents"}'
   ```

   Herdr remembers the shown layout, so this is needed only once.

6. Try it: in a Claude Code session running in a Herdr terminal, ask Claude to start a subagent. Within about a second a row with the subagent's description appears under that agent in the sidebar. Click it: Herdr goes to the agent's tab and opens the subagent's transcript in a peek.

## Use

- **Claude Code subagent row**: goes to its agent's tab and opens the transcript in a peek: the prompt, each tool call with its command, path or URL, a one-line preview of each result, Claude's text and the final report. It follows the subagent as it works. Clicking the row again reopens the same viewer.
- **Keep** in the peek turns the transcript into a tab in the agent's space. Once kept, clicking the row goes to that tab instead of opening a peek.
- **`hc run` sub-agent row**: goes to its parent's tab and peeks the sub-agent, or goes to its pane if it has one.
- **Background command row**: goes to the agent's tab.
- The transcript viewer is a hidden terminal named `tx-<agent id>`, a child of the Claude Code terminal: it ends when Claude Code exits.

## Update

Pull and copy the files again (steps 2 and 3). Herdr reloads a changed mod within a few seconds.

```bash
git pull
cp mods/subagents/main.js mods/subagents/mod.json ~/.config/herdr-app/mods/subagents/
cp layouts/subagents.json ~/.config/herdr-app/layouts/
```

## Uninstall

```bash
herdr-app do layout.switch '{"name":"main"}'
rm -r ~/.config/herdr-app/mods/subagents ~/.config/herdr-app/layouts/subagents.json
```

## Notes

- Herdr loads the mod from `~/.config/herdr-app/mods/subagents/`, not from this repository. Edit it here and copy it over, or edit it there and copy it back before committing.
- Subagent rows and transcripts read Claude Code's own files under `~/.claude/` (`sessions/<pid>.json`, and `meta.json` and `.jsonl` files under `projects/*/<session>/subagents/`). Their format is undocumented and can change in any Claude Code release.
- Nesting needs the terminal's foreground process to be `claude` itself; a wrapper script in front of it puts all subagent rows directly under the terminal.

## License

[Apache-2.0](LICENSE). `mods/subagents/main.js` is based on the agents mod that ships with Herdr (Apache-2.0).
