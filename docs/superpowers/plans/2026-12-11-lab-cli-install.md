# Lab CLI Install Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An "Install with CLI" dialog in Settings → Lab mode. It copies an install prompt for an agent CLI on the server, and it imports the connection code that the agent prints at the end.

**Architecture:**
- `deploy/lab/operations.py` gains a root-free `connection-code` subcommand that prints `easypaper-lab:v1:<base64url JSON>`.
- `frontend/src/labGuideFlow.js` gains two pure functions: the prompt builder and the code parser.
- `frontend/src/labGuide.js` adds the dialog. Applying a code unlocks the existing connection guide and opens it prefilled.
- `services/lab.py` takes its default Ollama URL from `config.OLLAMA_HOST`.

**Tech Stack:** Python stdlib (argparse, base64, json), vanilla JS, `node --test`, pytest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-lab-cli-install-design.md`

## Global Constraints

- Code format: `easypaper-lab:v1:` + base64url of compact JSON, with no `=` padding. Every JSON value is a string.
- JSON fields: `deployment` (`docker`|`systemd`), `method` (`ssh`|`https`), `model`, plus `host`, `user`, `port` for ssh or `domain` for https. Nothing else: no secrets, no `localPort`, no `publicIp`.
- Validation regexes must match `validGuideParameters` in `labGuideFlow.js`:
  - host: `[a-zA-Z0-9][a-zA-Z0-9.-]*`
  - user: `[a-zA-Z0-9_][a-zA-Z0-9_.-]*`
  - port: an integer from 1 to 65535
  - model: the existing `validate_model`
  - domain: the existing `validate_domain`
- `connection-code` never needs root and never takes the operation lock.
- The prompt is English. It names the UI language for talking to the admin, and it must tell the agent never to ask for or handle passwords, keys or tokens.
- Imported host, user and domain stay in memory. Only `{ method, deployment }` goes to `localStorage['easypaper.labGuide.v1']`, as the install guide already does.
- Every new UI string is a `settings:` key in both `en` and `ko`, plus a `developer-context.json` description. Keys reach the validator through literal `t('settings:…')` calls in `labels()`.

## Review Focus

- A code that wraps across terminal lines, or is pasted with whitespace or newlines inside, must still parse. Pinned in Task 2.
- A code pasted with surrounding text (backticks, a "Connection code:" prefix) must still parse. Pinned in Task 2.
- An unknown version (`easypaper-lab:v2:`), or ssh fields missing for `method: ssh`, must be rejected and must not unlock anything. Pinned in Task 2.
- The Clipboard API is unavailable on an insecure http origin. The prompt must still be readable and selectable, so it also sits in a read-only textarea. Pinned in Task 3 (e2e checks that the textarea holds the prompt).
- A `user@host` typed into `--ssh-host` must be rejected by the script, not encoded. Pinned in Task 1.

---

### Task 1: `connection-code` script and Ollama URL default

**Files:**
- Modify: `deploy/lab/operations.py`. Add `encode_connection_code` and `connection_code`, the `parser()` subcommand, and a dispatch in `main()` placed before `require_host()`.
- Modify: `backend/services/lab.py:86`. The `configuration()` default `url` becomes `config.OLLAMA_HOST`, read at call time with `import config` inside the function.
- Test: `backend/tests/test_lab_operations.py`, `backend/tests/test_lab_mode.py`

**Interfaces:**
- Produces: `encode_connection_code(values: dict[str, str]) -> str`, which returns the whole line with its prefix. It is used from JS tests through `python3 -c`.
- Produces: `connection_code(args) -> str`, which calls `check_app()` first and then encodes.
- Produces CLI: `python3 deploy/lab/operations.py connection-code --deployment {docker,systemd} --method {ssh,https} --model M [--ssh-host H --ssh-user U --ssh-port P] [--domain D]`. `--ssh-port` defaults to `'22'`.

- [ ] **Step 1: Write failing tests** in `test_lab_operations.py`:
  - `test_connection_code_ssh_round_trip`: monkeypatch `ops.check_app` to a no-op. Parse `['connection-code', '--deployment', 'docker', '--method', 'ssh', '--model', 'qwen3:4b', '--ssh-host', '192.168.1.100', '--ssh-user', 'researcher']`. The line starts with `easypaper-lab:v1:` and contains no `=`. The decoded JSON equals `{'deployment': 'docker', 'method': 'ssh', 'model': 'qwen3:4b', 'host': '192.168.1.100', 'user': 'researcher', 'port': '22'}`.
  - `test_connection_code_https_fields`: with `--method https --domain Lab.Example.com`, the decoded JSON equals `{'deployment': 'systemd', 'method': 'https', 'model': 'qwen3:4b', 'domain': 'lab.example.com'}`.
  - `test_connection_code_runs_without_root(capsys, monkeypatch)`: make `ops.require_host` and `ops.operation_lock` raise. Set `check_app` to a no-op. `ops.main([...ssh args])` returns 0, and stdout's single line starts with the prefix.
  - `test_connection_code_requires_running_app`: `check_app` raises `OSError`. `main()` returns 1, and stdout has no prefix.
  - `test_connection_code_rejects_bad_values`, parametrized:
    - `--ssh-host researcher@host`, `--ssh-port 0`, `--ssh-port 70000` and `--model 'a b'` raise `SystemExit`;
    - `--method ssh` without `--ssh-host`, and `--method https` without `--domain`, make `main()` return 1.
- [ ] **Step 2: Write a failing test** in `test_lab_mode.py`, `test_default_inference_url_follows_ollama_host`: with no servers configured, monkeypatch `config.OLLAMA_HOST = 'http://host.docker.internal:11434'`, and `lab.configuration()['url']` equals it.
- [ ] **Step 3: Run** `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider tests/test_lab_operations.py tests/test_lab_mode.py`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.**
  - Use argparse `type=` validators for host, user and port, mirroring `validate_model`.
  - Enforce the cross-field rules (ssh needs host and user, https needs domain) in `connection_code` by raising `OperationError`.
  - `main()`: inside the existing `try`, `if args.operation == 'connection-code': print(connection_code(args)); return 0`, placed before `require_host()`.
  - Encoding: `base64.urlsafe_b64encode(json.dumps(values, separators=(',', ':')).encode()).decode().rstrip('=')`.
- [ ] **Step 5: Run** the same pytest command. Expected: PASS. Then delete `backend/easypaper.db` if it was created.
- [ ] **Step 6: Commit** with `feat(lab): print a connection code after CLI-driven setup`.

### Task 2: Prompt builder and code parser

**Files:**
- Modify: `frontend/src/labGuideFlow.js`
- Test: `frontend/tests/lab-guide-flow.test.js`

**Interfaces:**
- Consumes: `encode_connection_code` from Task 1, through `python3 -c` with `sys.path` set to `../deploy/lab`.
- Produces: `cliInstallPrompt(languageName: string) -> string`.
- Produces: `parseConnectionCode(text: string) -> { deployment, method, model, host?, user?, port?, domain? }`. On any problem it throws `Error(t('settings:labCliCodeInvalid'))`.

- [ ] **Step 1: Write failing tests:**
  - `cliInstallPrompt names every script, the repo, the language and the no-secrets rule`. The result of `cliInstallPrompt('한국어')` includes:
    - `'https://github.com/orion-gz/EasyPaper.git'`
    - `'deploy/lab/install-docker.sh'` and `'deploy/lab/install-systemd.sh'`
    - `'deploy/lab/install-inference.sh'`, `'deploy/lab/install-https.sh'` and `'deploy/lab/diagnose.sh'`
    - `'python3 deploy/lab/operations.py connection-code'`
    - `'$SSH_CONNECTION'`, `'Ubuntu 24.04'`, `'한국어'` and `'admin / admin'`
    - matches `/never ask for[^.]*password/i`
  - `parseConnectionCode reads a code produced by operations.py`. Encode the ssh and https samples from Task 1 with `execFileSync('python3', ['-c', ...])`. The parsed objects deep-equal the input values.
  - `parseConnectionCode tolerates wrapping and surrounding text`. The same code still parses when it is:
    - split with `'\n  '` in the middle;
    - wrapped in backticks;
    - prefixed with `'Connection code: '`.
  - `parseConnectionCode rejects invalid codes`. Each case throws:
    - `''`
    - `'easypaper-lab:v2:' + body`
    - `'easypaper-lab:v1:!!!'`
    - JSON that is not an object
    - `method: 'ssh'` without `host`
    - `method: 'https'` without `domain`
    - `host: 'a b'`
    - `deployment: 'k8s'`
    - an extra unknown field
- [ ] **Step 2: Run** `cd frontend && node --test tests/lab-guide-flow.test.js`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement.**
  - The prompt is a template literal that follows the spec's "Prompt" section in order: goal, rules, inspect, ask, run, finish.
  - The parser does these steps, in order:
    1. Remove all whitespace.
    2. Match `/easypaper-lab:v1:([A-Za-z0-9_-]+)/`.
    3. Convert base64url to base64, add padding, and decode with `atob`.
    4. Parse the result with `JSON.parse`.
    5. Require a plain object whose keys are exactly the allowed set for its `method`, with every value a string.
    6. Validate with `validGuideParameters(values, method === 'ssh' ? ['host', 'user', 'port', 'model'] : ['domain', 'model'])`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(lab): build the CLI install prompt and parse connection codes`.

### Task 3: Dialog, strings and docs

**Files:**
- Modify: `frontend/src/labGuide.js`
  - Add the button after the install guide button in `.lab-introduction`.
  - Add a separate `<dialog class="modal-content lab-cli-dialog">`. Do not give it the `lab-guide-dialog` class, because e2e locators expect that class to match one element.
  - Add the apply handler inside the `initializeLabGuide` closure so that it can set `deployment`, `completedMethod` and `parameters` and then call `showGuide('connect')`.
- Modify: `frontend/src/style.css`. Add a small `.lab-cli-dialog` block next to the `.lab-guide-dialog` rules: about 560px wide, the same backdrop and header padding, an ordered list of steps, and a full-width input and textarea.
- Modify: `frontend/src/locales/en/settings.json`, `frontend/src/locales/ko/settings.json` and `frontend/src/locales/developer-context.json`.
- Modify: `docs/lab-mode.md` and `docs/lab-mode.ko.md`. Add a short "Install with a CLI agent" section after section 1.
- Test: `frontend/tests/e2e/lab-mode.spec.js`

**Interfaces:**
- Consumes: `cliInstallPrompt` and `parseConnectionCode` from Task 2. The language name comes from `UI_LOCALES[getLocale()].nativeName`.

New keys, en / ko:

| key | en | ko |
|---|---|---|
| `labCliInstall` | Install with CLI | CLI로 설치하기 |
| `labCliStepConnect` | Connect to the server with SSH, then install and start an agent CLI such as Claude Code or Codex. | SSH로 서버에 접속한 뒤 Claude Code나 Codex 같은 에이전트 CLI를 설치하고 실행합니다. |
| `labCliStepPrompt` | Copy the prompt and paste it into the CLI. Type sudo passwords in the terminal yourself. | 프롬프트를 복사해 CLI에 붙여넣습니다. sudo 비밀번호는 터미널에 직접 입력합니다. |
| `labCliCopyPrompt` | Copy prompt | 프롬프트 복사 |
| `labCliShowPrompt` | View prompt | 프롬프트 보기 |
| `labCliStepCode` | When setup finishes, the CLI prints a line starting with easypaper-lab:. Paste it here. | 설치가 끝나면 CLI가 easypaper-lab:으로 시작하는 줄을 출력합니다. 그 줄을 여기에 붙여넣습니다. |
| `labCliCodeField` | Connection code | 연결 코드 |
| `labCliApply` | Apply | 적용 |
| `labCliCodeInvalid` | This is not a valid connection code. Copy the whole line the CLI printed. | 올바른 연결 코드가 아닙니다. CLI가 출력한 줄 전체를 복사하세요. |

Copy feedback reuses `labCopiedCommand` and `labCopyFailed`.

- [ ] **Step 1: Write a failing e2e test**, `Lab CLI install imports a connection code and opens the connection guide`. Use the same route setup as the master test.
  1. Click the button named `CLI로 설치하기`.
  2. Expect `.lab-cli-dialog` to be visible, and its textarea to contain `connection-code`.
  3. Fill the code input with an ssh code. Build it in the test with `Buffer.from(JSON.stringify({deployment: 'systemd', method: 'ssh', model: 'qwen3:4b', host: '10.0.0.5', user: 'lab', port: '2222'})).toString('base64url')`.
  4. Click `적용`.
  5. Expect `.lab-cli-dialog` to be hidden and `.lab-guide-dialog` to be visible.
  6. Expect `#lab-guide-param-host` to have the value `lab@10.0.0.5`.
  7. Expect the transcript to contain `-p 2222 lab@10.0.0.5`.
  8. Expect the connection guide button to be enabled.
  9. Also check the invalid case: fill `easypaper-lab:v1:!!!`, click `적용`, and expect the error text `올바른 연결 코드가 아닙니다` while the dialog stays open.
- [ ] **Step 2: Run** `cd frontend && npm ci` if `node_modules` is missing. Then run `npm run build && npx playwright test tests/e2e/lab-mode.spec.js`. Expected: the new test FAILS. Check that port 8934 is free first; see the memory notes.
- [ ] **Step 3: Implement** the dialog, the strings and the CSS. The copy button writes `cliInstallPrompt(...)` with `navigator.clipboard.writeText` and shows `labCopiedCommand` or `labCopyFailed`. Build the prompt when the dialog opens, so that it follows the current locale.
- [ ] **Step 4: Run** `npm run test:unit && npm run build && npx playwright test tests/e2e/lab-mode.spec.js tests/e2e/lab-guide-scenes.spec.js`. Expected: PASS, with the i18n gate passing.
- [ ] **Step 5: Write the docs section** in both languages. It covers the three steps, the no-secrets rule, and where to paste the code.
- [ ] **Step 6: Commit** with `feat(lab): install with a CLI agent from Settings → Lab mode`.
