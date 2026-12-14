# Lab mode: install with a CLI agent (connection code round trip)

## Intent

Installing a Lab server today means following the in-app install guide and typing several `sudo bash deploy/lab/...`
commands by hand. The owner wants a simpler path: the admin opens a terminal on the server, installs an agent CLI
(Claude Code, Codex, ...), pastes one prompt copied from EasyPaper, and the agent sets the server up. The existing
install and connection guides stay as they are.

The Tauri app always runs on a personal computer (Windows, macOS, maybe Linux). The web build usually runs on the
server itself. After the agent finishes, the app on the personal computer still has to know how to reach the server,
so the agent ends by printing a **connection code** that the admin pastes back into the app.

## Goals

- A "CLI로 설치하기" (Install with CLI) button next to the install guide in Settings → Lab mode.
- The button opens a small dialog that:
  1. tells the admin to SSH into the server, install an agent CLI and start it;
  2. copies a generic install prompt (no values entered in the app first);
  3. accepts the connection code the agent prints, then unlocks and prefills the connection guide.
- The agent inspects the server, asks the admin only what it cannot detect, runs the existing scripts, runs
  diagnostics, and prints the connection code.

## Non-goals

- The app does not launch or drive a CLI itself (not from Tauri, not from the server-side service).
- No new privileged helper. The running service stays sandboxed (`NoNewPrivileges`, `cap_drop: ALL`).
- No change to the existing install or connection guide flow.
- In-app steps after connecting (admin password change, model selection, enabling Lab mode, inviting members) stay
  in the app, as today.

## Anti-goals

- Secrets passing through the agent. The prompt and the code never contain passwords, keys or tokens, and the
  prompt tells the agent never to ask for them. `sudo` passwords are typed by the admin into the terminal.
- An agent that improvises around failures in ways that weaken security (opening ports 8000/11434 to the network,
  disabling checks). The prompt tells it to stop and report.

## Approaches considered

1. **Values entered in the app first, one-way prompt.** The app already knows everything, one paste. The admin must
   know deployment, model and domain up front.
2. **Connection code round trip (chosen).** No input in the app. The agent detects Docker, GPU and an existing
   install, and proposes defaults. Costs one extra paste plus a code generator and parser. The owner picked this
   because many admins will not know the server's details in advance.
3. **App runs the CLI automatically.** Rejected. The server-side service cannot `sudo`. Giving it root through a
   helper would turn a web admin session into a root shell. The Tauri app runs on a personal computer, not on the
   server.

## Design

### Prompt (frontend, `labGuideFlow.js`)

`cliInstallPrompt(language)` returns one English prompt string. English keeps agents reliable. The prompt tells the
agent to talk to the admin in the app's UI language. Contents, in order:

- Goal: set up the EasyPaper Lab server on this Ubuntu 24.04 host, then print a connection code.
- Rules: privileged commands go through `sudo`, and the admin types the password. Never ask for, read or store
  passwords, keys or tokens. Never expose ports 8000 or 11434 beyond loopback. Stop and report when a script fails;
  do not work around it. Ask before anything destructive.
- Inspect: `/etc/os-release`, systemd, `nvidia-smi` (VRAM), Docker plus Compose v2, an existing install
  (`systemctl status easypaper-lab`, `docker ps`, `/opt/easypaper`, an existing checkout). If the host is not
  Ubuntu 24.04 booted with systemd, stop and explain, because the scripts support nothing else.
- Ask only:
  - Deployment: Docker or systemd. Suggest Docker when Docker exists or nothing is installed. Keep the existing
    deployment if one is found.
  - Access method: SSH tunnel or HTTPS. HTTPS needs a domain and public IP.
  - Model: suggest one that fits the VRAM. Default `qwen3:4b`.
  - The SSH address the admin's PC uses for this server. Default: the server IP from `$SSH_CONNECTION`, `whoami`,
    and the port.
- Run, from a checkout of `https://github.com/orion-gz/EasyPaper.git` (clone to `~/EasyPaper` when there is none):
  - `install-<deployment>.sh`, skipped when already installed;
  - `install-inference.sh`;
  - `install-https.sh`, for HTTPS only;
  - `diagnose.sh`. Every check must pass.
- Finish: run `python3 deploy/lab/operations.py connection-code ...` without sudo. Show the printed line verbatim and
  tell the admin to paste it into EasyPaper → Settings → Lab mode → Install with CLI. Remind them that the initial
  account `admin / admin` must be changed after the first login.

### Connection code (backend script, `deploy/lab/operations.py`)

- New subcommand: `connection-code --deployment {docker,systemd} --method {ssh,https} --model M`, plus
  `--ssh-host H --ssh-user U [--ssh-port 22]` for `ssh` or `--domain D` for `https`. Values are validated with the
  same rules as the app's `validGuideParameters`.
- It needs no root and takes no lock, so `main()` dispatches it before `require_host()` and `operation_lock()`.
- It calls `check_app()` first, so a code is printed only when the app answers on `127.0.0.1:8000`.
- Output is a single line: `easypaper-lab:v1:<base64url JSON, no padding>`. The JSON fields are `deployment`,
  `method`, `model`, plus `host`, `user`, `port` (ssh) or `domain` (https). No secrets, no `localPort`, no
  `publicIp`.

### Dialog and import (frontend, `labGuide.js`)

- Add an "Install with CLI" button between the install guide and connection guide buttons.
- The dialog has three numbered parts:
  1. SSH into the server, install a CLI, start it. Links to the Claude Code and Codex install pages.
  2. **Copy prompt**, with a copy status line.
  3. A connection code input with **Apply** and an error line.
- `parseConnectionCode(text)` in `labGuideFlow.js` trims the input, checks the `easypaper-lab:v1:` prefix, decodes
  base64url, parses the JSON, and validates the fields with `validGuideParameters`. It returns the values or throws
  a localized error.
- Apply copies the values into the guide's `deployment`, `completedMethod` and `parameters` and persists
  `{ method, deployment }` exactly as finishing the install guide does. It enables the connection guide, closes the
  dialog and opens the connection guide prefilled. Host, user and domain stay in memory only, matching the existing
  rule "hostnames and credentials are not persisted".

### Small backend fix

The default shared-inference URL in `services/lab.py` `configuration()` becomes `config.OLLAMA_HOST` instead of the
hardcoded `http://localhost:11434`. The Lab Docker compose file already sets `OLLAMA_HOST` to
`http://host.docker.internal:11434`, so a Docker install shows the right Ollama URL without the admin typing it.

### i18n and docs

- New `settings:` keys in `en` and `ko`.
- A short "Install with a CLI agent" section in `docs/lab-mode.md` and `docs/lab-mode.ko.md`.

## Testing

- `backend/tests/test_lab_operations.py`:
  - `connection-code` prints a decodable line with the right fields;
  - it rejects invalid host and domain values;
  - it does not require root.
- `frontend/tests/lab-guide-flow.test.js`:
  - `parseConnectionCode` round-trips a code produced by the Python script;
  - it rejects a bad prefix, a bad version, broken base64 and invalid fields;
  - the prompt mentions every script and the `connection-code` command, and contains no secrets placeholder.
- `npm run build`, for the i18n gate.

## Calls made by Claude (not discussed)

- The prompt is written in English, and the agent talks to the admin in the UI language.
- The connection code holds non-secret fields only, and imported host and user are not persisted.
- The model is not prefilled in Lab settings after connecting. The app navigates to the server's origin, so local
  state does not carry over. "Test inference connection" already lists the server's models.
- The `OLLAMA_HOST` default fix is included because it removes one manual step at no extra cost.
