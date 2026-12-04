# afkterm

**Your iTerm2 or Herdr terminals and Claude Code sessions, on your phone.**

afkterm was called iterm-web until 0.2.0. See [Upgrading from iterm-web](#upgrading-from-iterm-web).

afkterm is a small server for your Mac and a phone web app to go with it. Open it from anywhere on your [Tailscale](https://tailscale.com) network to see every iTerm2 window, tab and split pane. Tap into a Claude Code session and you get a real chat view instead of a squashed terminal: messages render as text, tool calls are one line each, permission prompts become buttons, and there's a composer built for thumbs.

![afkterm on a phone: agents marked Needs you and Done, a Claude conversation, and a permission prompt as buttons](docs/screenshots/hero.png)

## Why

Running Claude Code on your Mac and checking in from your phone is a great way to work, until you try to use a terminal on a phone. TUIs don't fit, the on-screen keyboard covers half the screen, and answering "Do you want to proceed?" means aiming for arrow keys.

afkterm reads the conversation from Claude Code's own transcript and shows it the way a chat app would. Your messages and taps still go to the real terminal, so nothing about how you run Claude changes.

## Features

- **Every tab, organized like iTerm.** Windows, colored tab groups and split panes, in iTerm's order. Search, swipe left to close. ✳ marks tabs running Claude.
- **Claude as a chat.** Rendered Markdown, compact tool calls you can tap to expand, and long runs of tool calls collapsed. It updates live as Claude works.
- **Prompts as buttons.** Permission requests, plan approvals and questions from Claude become big tappable options, with each option's description.
- **A composer built for phones.** It grows as you type, offers `/` suggestions from your skills and commands, attaches photos and files (Claude gets their paths on your Mac), and keeps a draft per tab.
- **Talk instead of type.** Hold the mic and talk, then let go to send (slide away to cancel), or tap it once to talk hands-off and tap send. Speech is transcribed on your Mac with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), so your audio never leaves it. Tap the pencil instead to edit the text before sending. Needs `brew install whisper-cpp ffmpeg` and a model in `~/.afkterm/models` or `~/.cache/whisper.cpp` (or set `AFKTERM_WHISPER_MODEL`); the mic stays hidden until they're there.
- **Hands-free.** In a Claude tab, tap ⋯ → Hands-free to talk to Claude and hear its replies, for the car or a walk. A pause sends what you said; replies are read about 20 seconds at a time and shown in large type, and code is never read aloud. Say “stop” to interrupt Claude, “repeat” to hear the last reply again, or “exit hands-free”. Uses the same voice setup as above. For a natural voice instead of the phone's, install Kokoro on your Mac: `uv venv ~/.afkterm/tts/.venv --python 3.12 && VIRTUAL_ENV=~/.afkterm/tts/.venv uv pip install mlx-audio "misaki[en]"`. It runs on the Mac and stops after ten idle minutes.
- **Open the files Claude mentions.** File paths in Claude's messages and tool calls become links. Tap one to see an image, a code file at the right line, rendered Markdown, a PDF or video, or a folder you can browse. Files are served only from your home and temp folders, never from `~/.ssh`, keychains, `.env` files or private keys.
- **Switch tabs with a swipe.** Swipe right in any session (or tap its title) to pull in your tab list, then tap another tab to jump to it.
- **The keys you actually need.** While chatting, a slim bar shows Claude's current mode (tap to cycle, like ⇧tab) and esc. Arrows and ⏎ appear automatically when Claude shows a menu that needs them, and "keys" reveals the rest. The terminal view has the full set: esc, ⇧tab, arrows, ⏎, tab, ^C and ^D. A **Stop** button appears while Claude is working.
- **Any terminal, too.** For tabs not running Claude, a terminal view shows the screen, with a command box and the same keys.
- **Fast.** One persistent connection to iTerm, and live updates pushed over a WebSocket the moment the screen or transcript changes.
- **Weekly usage pace.** `afkterm pace <command>` adds a panel above your tabs showing how much of each account's week is left against an even pace, and when it runs out at the current rate. The command prints JSON in the format of the usage-pace Herdr mod's `fetch.py`; afkterm runs it at most every 5 minutes while you're looking. `afkterm pace --off` removes it.
- **Installs like an app.** Add it to your home screen and it opens full screen.

| | | |
|---|---|---|
| ![Skill and command suggestions](docs/screenshots/skills.png) | ![Terminal view](docs/screenshots/terminal.png) | ![Pairing a new device](docs/screenshots/pairing.png) |

## Requirements

- macOS with [iTerm2](https://iterm2.com)
- [Node.js](https://nodejs.org) 20.12 or newer
- [Tailscale](https://tailscale.com/download/mac) on the Mac and on your phone, signed in to the same tailnet
- Optional but recommended: iTerm2's Python API, which makes everything faster. Turn it on in **iTerm2 → Settings → General → Magic → Enable Python API**.

## Install

On your Mac:

```sh
npm install -g afkterm
afkterm setup
```

`setup` checks the requirements, then:

1. installs a login agent so afkterm runs in the background and starts when you log in;
2. publishes it to your tailnet with `tailscale serve` on port 9443 (change it with `--https-port`);
3. shows a QR code and a 6-digit pairing code.

Scan the QR code with your phone (it must be on your tailnet), or open the URL and type the code. Then use **Share → Add to Home Screen**. If the home-screen app asks to connect again, run `afkterm pair` for a fresh code. To add another device later, run `afkterm pair` too.

The first time afkterm controls iTerm2, macOS asks whether to allow it. Click **OK**. If you missed the prompt, enable it under **System Settings → Privacy & Security → Automation**, then run `afkterm restart`.

### Commands

```text
afkterm setup       Check requirements, install the login agent, publish it on your tailnet
afkterm pair        Connect another phone or tablet (--reset signs out every device)
afkterm doctor      Check requirements without changing anything
afkterm status      Is it running, and where?
afkterm restart     Restart the background server (e.g. after upgrading)
afkterm logs        Recent log output
afkterm uninstall   Remove the login agent and stop serving it on the tailnet
afkterm start --demo   Try the UI with made-up sessions at http://127.0.0.1:47823
```

To upgrade: `npm install -g afkterm@latest && afkterm restart`.

### Upgrading from iterm-web

```sh
npm uninstall -g iterm-web
npm install -g afkterm
afkterm setup
```

Your settings, paired phones and attachments are kept: `~/.iterm-web` is moved to `~/.afkterm`, and `setup` replaces the old `dev.iterm-web` login agent. The `iterm-web` command and `ITERM_WEB_*` environment variables still work. To see the new name on your home screen, remove the old icon and add it again.

## Security

afkterm can type into your terminals, so it is effectively a remote shell. It's designed so that only you can reach it:

- **Loopback only.** The server listens on `127.0.0.1`. Other devices can reach it only through `tailscale serve`, which is limited to your tailnet.
- **Your Tailscale login, checked on every request.** Tailscale Serve tells afkterm who is connecting. Only the logins listed in `~/.afkterm/config.json` are accepted; `setup` adds yours. Tagged devices and people you've shared the Mac with are refused.
- **Paired devices only.** Each device pairs once with a 6-digit code from `afkterm pair`. Codes expire after 10 minutes and allow 5 tries. Pairing gives the device a secret, which it sends with every request. Only you can read the copy on the Mac, so other accounts and sandboxed apps on the Mac can't use afkterm either. `afkterm pair --reset` signs out every device.
- **Never on the public internet.** afkterm refuses requests that arrive through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), and `setup` and `status` warn if Funnel is on for its port. Don't turn Funnel on for it.
- **Safe from other websites.** Cross-site requests can't carry the device secret. afkterm also checks the `Host` header (which defeats DNS rebinding), refuses to load inside frames, and uses a strict content security policy, so images in Claude's output show as links instead of loading.
- **Little is stored.** The Mac reads terminal text and transcripts on demand and never logs them. Your phone keeps the last few screens it showed you so they open instantly. Attachments you send are kept in `~/.afkterm/attachments` for 7 days so Claude can read them.

Like any tool that runs as you, afkterm can't protect you from malware that already runs as your user on the Mac.

Found a problem? See [SECURITY.md](SECURITY.md).

## How it works

```text
phone ──HTTPS (tailnet)──► tailscale serve ──► afkterm (127.0.0.1:47823) ──► iTerm2
                                                    │                         ├─ Python API socket (fast path)
                                                    │                         └─ AppleScript (fallback, tab management)
                                                    └─► ~/.claude transcripts (read only)
```

- **Tabs and screens** come from iTerm2's local API over one persistent connection. If the Python API is off, afkterm falls back to AppleScript.
- **Claude conversations:** afkterm finds the Claude Code process in the tab's foreground, matches it to its session record, and reads that session's JSONL transcript. It never guesses based on folder or recency. If there's no transcript, you get the terminal view.
- **Prompts and the "working" state** are recognized from the screen: Claude's numbered menus and its "esc to interrupt" status line.
- **Sending a message** types it into the terminal as a single bracketed paste followed by Enter, exactly as if you'd pasted it.

### Herdr

afkterm can show your [Herdr](https://herdr.dev) terminals instead of iTerm2's:

```sh
afkterm setup --backend herdr     # or set "backend": "herdr" in ~/.afkterm/config.json
```

Each Herdr space is a group on the phone, each tab is a tab, and split panes are listed under their tab. Screens, keys and typing go through herdr-core's socket (`~/.local/state/herdr-core/default/default.sock`, or set `AFKTERM_HC_SOCKET`). Renaming, closing, splitting, moving and new tabs go through `herdr-app do`, so those need the Herdr app open. Your terminals are still listed while it's closed. Claude sessions on this Mac get the same chat view from their transcripts, and so do Codex and Antigravity (`agy`) sessions. afkterm finds the conversation file each one has open (for Codex, the newest one for that folder since it started), and their numbered menus become buttons too. Agents that need you are marked **Needs you**, with what they're asking, and agents that finished while you weren't looking are marked **Done**, the same way Herdr shows them. Opening one clears its Done in Herdr too. Switch the list to **Needs you** to see only those agents; the tab drawer shows the same view. Tap the bell to get a notification when an agent needs you (or is done) and a count on the Home Screen icon. Notifications only work in the Home Screen app or the [iPhone app](ios/README.md), and you won't get one while afkterm is open. Hold a tab and drag it to reorder the tabs in its space. A Claude session on a remote machine shows its screen, and attachments are copied to that machine before Claude reads them.

If you run many agents in Herdr, try [Drover](https://github.com/bborn/herdr-drover), a layout made to go with afkterm. Tabs are named after what each agent is working on, and agents are grouped in the sidebar by what needs you.

## Limitations

- **macOS, with iTerm2 or Herdr.** Other terminals have no comparable automation interface.
- **The terminal view is text, not an emulator.** You see the screen and recent scrollback without colors, and full-screen apps like `vim` or `htop` are view-only in practice.
- **Prompt buttons and the working indicator read Claude Code's screen.** A Claude Code update that changes those screens can break them until afkterm catches up. The chat itself comes from the transcript and is more stable. Please [open an issue](https://github.com/bborn/afkterm/issues) when something looks off.

## FAQ

**How is this different from iTerm2 Buddy?** Buddy streams video of the terminal to an iOS app. afkterm is a web app that understands Claude Code, so it can show conversations as chat and prompts as buttons. It also works on any phone browser.

**What about Claude Code's own remote access?** If you start sessions that way, use it. afkterm is for the iTerm2 tabs you already have open, and for everything in them that isn't Claude.

**Does it work without Claude Code?** Yes. Every tab gets the terminal view, the command box and the keys.

**Android?** Yes, any modern mobile browser works.

**Why Tailscale and not a password?** Tailscale already gives each of your devices a private, authenticated connection to your Mac. afkterm reuses that instead of inventing a login, and never needs to be reachable from the internet.

## Develop

```sh
git clone https://github.com/bborn/afkterm && cd afkterm
npm install
npm run dev        # demo data on :47823, Vite with hot reload on :5173; works on any OS
npm test
npm run typecheck
npm run build      # dist/web (the app) and dist/cli.js (server + CLI)
```

The demo backend (`server/fake.ts`) serves made-up sessions, so you can work on the UI without touching real terminals.

**Layout:**
- `server/cli.ts`: the `afkterm` command. `setup.ts` handles the checks, launchd and Tailscale.
- `server/index.ts`: HTTP and WebSocket server. `auth.ts` checks identity.
- `server/iterm.ts`, `iterm-api.ts`, `bridge.ts`: iTerm2 through the Python API socket and AppleScript.
- `server/claude-*.ts`: find the running Claude Code session and read its transcript; prompt detection.
- `server/live.ts`: per-session live updates (screen notifications, transcript watching, adaptive polling).
- `web/`: the React app.

Pull requests are welcome. For anything bigger than a fix, please open an issue first.

## License

[MIT](LICENSE) © Bruno Bornsztein

afkterm is an independent project, not affiliated with or endorsed by iTerm2 or Anthropic. iTerm2 is by George Nachman; Claude and Claude Code are Anthropic's.
