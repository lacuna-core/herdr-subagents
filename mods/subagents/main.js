// Based on the agents mod that ships with Herdr (Apache-2.0), changed to nest Claude Code subagents
// and background tasks under their agent and to show subagent transcripts.

// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// A viewed done agent stays in Done until left.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling = live && live !== prog && !/^[~/]|^[A-Za-z]:\\/.test(live) && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Claude Code's in-process subagents: herdr-core lists them flat per terminal in `records`. The parent of a nested one is only in Claude's
// meta.json, found through ~/.claude/sessions/<pid>.json on the terminal's machine.
// A subagent waiting on its own subagent drops out of records; meta.json keeps it as a waiting row.
const META = String.raw`sid=$(grep -o '"sessionId":"[^"]*"' ~/.claude/sessions/$1.json | cut -d'"' -f4); [ -n "$sid" ] && grep -H . ~/.claude/projects/*/"$sid"/subagents/agent-*.meta.json`;

// A subagent's transcript, followed live in a terminal of its own named `tx-<id>` ($1: the agent id, $2: the jq filter).
// Claude's transcript format is internal: without jq, or if it changes, the raw lines still show.
const TRANSCRIPT = String.raw`f=$(ls ~/.claude/projects/*/*/subagents/agent-$1.jsonl 2>/dev/null | head -1)
[ -n "$f" ] || { echo "No transcript for subagent $1"; exec sleep 86400; }
if command -v jq >/dev/null; then tail -n +1 -f "$f" | jq --unbuffered -Rrj "$2"; else tail -n +1 -f "$f"; fi`;
const TRANSCRIPT_JQ = String.raw`fromjson? | select(.type == "user" or .type == "assistant") | .type as $t | .message.content as $c |
if ($c | type) == "string" then "\u001b[1;35m▶ \($c)\u001b[0m\n\n"
else $c[]? |
  if .type == "text" then (if $t == "user" then "\u001b[1;35m▶ \(.text)\u001b[0m\n\n" else "\(.text)\n\n" end)
  elif .type == "thinking" then (if (.thinking // "") != "" then "\u001b[2;3m\(.thinking)\u001b[0m\n\n" else empty end)
  elif .type == "tool_use" and .name == "SubagentHandback" then "\u001b[1;32m✓ Report\u001b[0m\n\(.input.message // "")\n\n"
  elif .type == "tool_use" then "\u001b[36m→ \(.name)\u001b[0m \((.input.description // .input.command // .input.file_path // .input.pattern // .input.url // .input.query // .input.prompt // .input) | tostring | gsub("\n"; " ") | .[0:160])\n"
  elif .type == "tool_result" then "\u001b[2m  ← \((if (.content | type) == "array" then (.content | map(.text? // "") | join(" ")) else (.content // "" | tostring) end) | gsub("\n"; " ") | .[0:160])\u001b[0m\n"
  else empty end
end`;
const isTranscript = (t) => t.name?.startsWith("tx-");

// Background tasks, one "pid<TAB>command" line per task, for the terminal process $1. If that is a fish wrapper (Herdr's new-terminal
// menu starts agents as `fish -ic "command <agent>"`), the agent is its child. How each agent runs commands:
// claude: direct children that are its Bash shells (zsh -c "source <shell-snapshot> ... eval '<command>'").
// agy: children or grandchildren (a task runs under a helper `agy` process) whose stdin is a pty of their own (its MCP servers sit on pipes).
// pi: the command itself is a direct child.
// opencode: the command is a child of an opencode-pty helper. The helpers hang off a shared `opencode serve` service, not off the
// agent, so tasks are matched to the agent by working directory.
// Only commands running 5s or more count, so quick ones don't flicker (a long foreground command shows too).
const TASKS = String.raw`emit() {
  [ "$(ps -o etimes= -p $1)" -ge 5 ] || return
  printf '%s\t%s\n' $1 "$(tr '\n\0' '  ' < /proc/$1/cmdline | sed "s/.*&& eval '//; s/' < \/dev\/null.*//")"
}
a=$1
[ "$(cat /proc/$a/comm)" = fish ] && { c=$(pgrep -P $a | head -1); [ -n "$c" ] && a=$c; }
case "$(cat /proc/$a/comm)" in
  claude) for p in $(pgrep -P $a); do grep -aq shell-snapshots /proc/$p/cmdline && emit $p; done;;
  pi) for p in $(pgrep -P $a); do emit $p; done;;
  opencode) cwd=$(readlink /proc/$a/cwd)
    for h in $(pgrep -f 'opencode-pty daemon'); do for p in $(pgrep -P $h); do
      [ "$(readlink /proc/$p/cwd)" = "$cwd" ] && emit $p; done; done;;
  agy) for p in $(pgrep -P $a) $(pgrep -P $a | xargs -r -n1 pgrep -P); do
    l=$(readlink /proc/$p/fd/0)
    case "$l" in /dev/pts/*) [ "$l" != "$(readlink /proc/$a/fd/0)" ] && emit $p;; esac
  done;;
esac; true`;

// An exec started while the layout switches can go unanswered, which would stall the loop for good: give each
// lookup 3 s, resolving to null after that.
const execFor = (cx, command, args, options) => Promise.race([exec(command, args, options).catch(() => null), cx.sleep(3000).then(() => null)]);

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    this.recs = new Map();
    this.meta = {};
    this.startPolling(cx);
    // A copy started by switching back to this layout gets a loop that never moves on, while its timers run:
    // a loop quiet for 5 s is replaced.
    cx.timer.every(1000, (cx) => {
      if (Date.now() - this.beat > 5000) this.startPolling(cx);
    });
  }

  // Records come live with terminals(); the loop only waits on meta.json lookups. A newer loop ends the older one.
  startPolling(cx) {
    const gen = (this.gen = (this.gen ?? 0) + 1);
    this.beat = Date.now();
    cx.spawn(async (cx) => {
      while (gen === this.gen) {
        await this.poll(cx).catch(() => {});
        this.beat = Date.now();
        cx.notify();
        await cx.sleep(1000);
      }
    });
  }

  async poll(cx) {
    const recs = new Map();
    for (const t of terminals()) {
      const tasks = await this.loadTasks(cx, t);
      const ids = Object.keys(t.records ?? {});
      if (!ids.length) {
        if (tasks.length) recs.set(t.address, tasks);
        continue;
      }
      if (ids.some((id) => !(id in this.meta))) await this.loadMeta(cx, t.address, t.foreground?.pid, ids);
      const rows = new Map();
      // Live records, plus every ancestor that is waiting on one of them.
      const add = (id, r) => {
        if (rows.has(id)) return;
        const m = this.meta[id];
        const p = m?.parent;
        if (p && !t.records[p] && this.meta[p]) add(p, null);
        const parent = p && rows.has(p) ? `${t.address}#${p}` : t.address;
        rows.set(id, { address: `${t.address}#${id}`, name: r?.title || m?.desc || id, status: r ? r.state : "idle", rec: true, parent });
      };
      for (const id of ids) add(id, t.records[id]);
      recs.set(t.address, [...rows.values(), ...tasks]);
    }
    this.recs = recs;
  }

  async loadTasks(cx, t) {
    const f = t.foreground;
    const names = [f?.name, ...(f?.argv ?? [])].map((w) => String(w ?? "").split("/").pop());
    if (!f?.pid || !names.some((n) => ["claude", "agy", "pi", "opencode"].includes(n))) return [];
    const on = t.address.includes("/") ? t.address.split("/")[0] : null;
    const r = await execFor(cx, "sh", ["-c", TASKS, "sh", String(f.pid)], { on });
    return [...(r?.stdout ?? "").matchAll(/^(\d+)\t(.*)$/gm)].map((m) => ({
      address: `${t.address}#task-${m[1]}`,
      name: m[2].trim().split(/\s+/).map((w) => (w.startsWith("/") ? w.split("/").pop() : w)).join(" "),
      status: "working",
      rec: true,
      parent: t.address,
    }));
  }

  // Ids are marked as looked up only once a lookup answers, so one that timed out is tried again.
  async loadMeta(cx, addr, pid, ids) {
    const on = addr.includes("/") ? addr.split("/")[0] : null;
    const r = pid ? await execFor(cx, "sh", ["-c", META, "sh", String(pid)], { on }) : { stdout: "" };
    if (!r) return;
    for (const id of ids) this.meta[id] ??= null;
    for (const m of r.stdout.matchAll(/agent-([^./]+)\.meta\.json:(\{.*\})$/gm)) {
      try {
        const j = JSON.parse(m[2]);
        this.meta[m[1]] = { desc: j.description, parent: j.parentAgentId };
      } catch {}
    }
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  // Goes to the tab of `addr`'s nearest ancestor with a pane, showing its space first.
  goTo(addr) {
    const allPanes = panes();
    const allTerminals = terminals();
    const seen = new Set();
    for (let a = addr; a && !seen.has(a); a = allTerminals.find((t) => t.address === a)?.parent) {
      seen.add(a);
      const p = allPanes.find((x) => x.terminal === a);
      if (!p) continue;
      const space = spaces().find((s) => s.tabs.some((c) => c.id === p.tab));
      if (space && !space.active) run("space.select", { id: space.id });
      run("pane.focus", { pane: p.pane });
      return;
    }
  }

  // Goes to its pane if it was kept, else peeks over its agent's tab: the peek's Keep makes a tab in the shown
  // space, so that is the agent's space.
  peek(addr) {
    this.goTo(addr);
    if (!panes().some((p) => p.terminal === addr)) run("terminal.peek", { terminal: addr });
  }

  // A Claude subagent's transcript in a peek, reusing its viewer while that runs. The viewer is a child of the Claude
  // terminal, so it ends with it; a background task (no transcript) goes to its agent instead.
  async transcript(k) {
    const [addr, id] = k.address.split("#");
    if (id.startsWith("task-")) return this.goTo(addr);
    const name = `tx-${id}`.slice(0, 32);
    const on = addr.includes("/") ? addr.split("/")[0] : null;
    const open = terminals().find((t) => t.name === name && t.state === "live" && (t.address.includes("/") ? t.address.split("/")[0] : null) === on);
    if (open) return this.peek(open.address);
    const parent = on ? addr.slice(on.length + 1) : addr;
    const r = await exec("hc", ["run", "--json", "--bg", "--no-notify", "--rm", "--name", name, "--parent", parent, ...(on ? ["--on", on] : []),
      "--", "sh", "-c", TRANSCRIPT, "sh", id, TRANSCRIPT_JQ]).catch(() => null);
    const started = (() => { try { return JSON.parse(r?.stdout ?? ""); } catch { return null; } })();
    this.goTo(addr);
    // The app learns of a fresh terminal a moment after hc starts it, and peeking before then fails: render peeks it.
    if (started?.address) this.pendingPeek = { address: started.address, until: Date.now() + 10000 };
  }

  // Peeks the transcript viewer `transcript` started, once the app lists it.
  flushPeek() {
    const p = this.pendingPeek;
    if (!p) return;
    if (Date.now() > p.until) this.pendingPeek = null;
    else if (terminals().some((t) => t.address === p.address && t.state === "live")) {
      this.pendingPeek = null;
      run("terminal.peek", { terminal: p.address });
    }
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it. Transcript viewers stay out:
  // their subagent's row opens them.
  tree(all, addr, lead = []) {
    const recs = (this.recs?.get(addr.split("#")[0]) ?? []).filter((r) => r.parent === addr);
    const kids = [...all.filter((k) => k.parent === addr && k.state === "live" && !isTranscript(k)), ...recs];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      // A record has no terminal: a subagent opens its transcript, a background task goes to the agent that runs it.
      .on_click(() => (k.rec ? this.transcript(k) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .when(Boolean(this.progress(t, k.report)), (el) => el.child(div().mr(6).child(this.progress(t, k.report))))
      .child(this.status(t, { status: st }, compact));
  }

  // OSC 7501 progress (0-100), only while working or blocked. Claude Code fills it
  // from its task list (done / all), on the main session only.
  progress(t, report) {
    const p = report?.progress == null ? NaN : Number(report.progress);
    if (!Number.isFinite(p) || !["working", "blocked"].includes(report.state)) return null;
    return h_flex().flex_none().gap(4).items_center().text_size(10.5).text_color(t.dim)
      .child(div().w(24).h(3).rounded(2).bg(t.input).child(div().h_full().rounded(2).bg(t.working).w(Math.round((24 * Math.min(100, Math.max(0, p))) / 100))))
      .child(`${Math.round(p)}%`);
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    this.flushPeek();
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabLabels = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, title(tab, leads.get(tab.id))]));
    const labels = new Map(list.map(a => [a.address, tabLabels.get(a.tab) ?? (a.title || a.program?.name || "")]));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const reports = new Map(all.map((k) => [k.address, k.report]));
    const row = (a, i, subs = []) => {
      const prog = this.progress(t, reports.get(a.address));
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(Boolean(prog), el => el.child(prog))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "subagents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
