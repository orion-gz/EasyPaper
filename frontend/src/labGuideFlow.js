import { t } from './i18n.js'

export const defaultGuideParameters = { host: 'lab-server', user: 'user', port: '22', localPort: '18000', domain: 'lab.example.com', model: 'qwen3:4b', publicIp: '203.0.113.10' }
export function validGuideParameters(values, names = Object.keys(defaultGuideParameters)) {
  const port = value => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535
  const valid = {
    publicIp: /^(?:\d{1,3}\.){3}\d{1,3}$/.test(values.publicIp) && values.publicIp.split('.').every(part => Number(part) <= 255),
    host: /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(values.host),
    user: /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(values.user),
    model: /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(values.model),
    port: port(values.port),
    localPort: port(values.localPort),
    domain: /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/.test(values.domain),
  }
  return names.every(name => valid[name])
}
export const tunnelCommand = values => `ssh -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -N -L 127.0.0.1:${values.localPort}:127.0.0.1:8000 -p ${values.port} ${values.user}@${values.host}`
export const guideServerUrl = (method, values) => method === 'ssh' ? `http://localhost:${values.localPort}` : `https://${values.domain}`

export function installationScenes(deployment, method, values) {
  const terminal = (title, command, note, parameters = []) => ({ kind: 'terminal', title, commands: [[command, ['✓']]], note: t(`settings:${note}`), parameters })
  const tunnel = terminal('SSH', tunnelCommand(values), 'labSshNote', ['host', 'user', 'port', 'localPort'])
  const admin = { kind: 'admin-login', title: `http://localhost:${values.localPort}`, url: `http://localhost:${values.localPort}`, note: t('settings:labAdminLoginNote'), copy: `http://localhost:${values.localPort}` }
  const install = [deployment === 'docker'
    ? terminal('EasyPaper · Docker', 'sudo bash deploy/lab/install-docker.sh', 'labDockerRun')
    : terminal('EasyPaper · systemd', 'sudo bash deploy/lab/install-systemd.sh', 'labSystemdRun')]
  const engineUrl = deployment === 'docker' ? 'http://host.docker.internal:11434' : 'http://127.0.0.1:11434'
  install.push(
    terminal('Ollama', `sudo bash deploy/lab/install-inference.sh --deployment ${deployment} --model ${values.model}`, 'labAutomatedInference', ['model']),
    terminal('Diagnostics', `sudo bash deploy/lab/diagnose.sh --deployment ${deployment} --model ${values.model}`, 'labDiagnosticsNote', ['model']),
  )
  tunnel.sshDownload = true
  const access = [tunnel, admin, { kind: 'account', title: t('settings:labAccountScene'), note: t('settings:labAccountNote') }]
  if (method === 'https') access.push(
    { kind: 'network', title: 'DNS · HTTPS', domain: values.domain, note: t('settings:labDnsNote'), parameters: ['domain'] },
    terminal('Caddy · HTTPS', `sudo bash deploy/lab/install-https.sh --domain ${values.domain} --public-ip ${values.publicIp}`, 'labAutomatedHttps', ['domain', 'publicIp']),
    terminal('HTTPS', `curl --fail --show-error --silent --output /dev/null --write-out 'HTTP %{http_code}\\n' https://${values.domain}`, 'labVerifyNote', ['domain']),
  )
  access.push(
    { kind: 'inference', title: 'EasyPaper · Lab', url: engineUrl, model: values.model, copy: engineUrl, parameters: ['model'], note: t('settings:labEngineConfigureNote') },
    { kind: 'enable', title: 'EasyPaper · Lab', note: t('settings:labEngineSetupNote') },
    { kind: 'invite', title: 'EasyPaper · Lab', url: guideServerUrl(method, values), note: method === 'ssh' ? t('settings:labInviteSsh') : t('settings:labInviteHttps') },
  )
  return [install, [], access]
}

export function connectionScenes(method, values) {
  const scenes = []
  if (method === 'ssh') scenes.push({ kind: 'terminal', title: 'SSH', commands: [[tunnelCommand(values), ['✓']]], sshDownload: true, note: t('settings:labSshNote'), parameters: ['host', 'user', 'port', 'localPort'] })
  scenes.push({ kind: 'connection', title: guideServerUrl(method, values), url: guideServerUrl(method, values), note: method === 'ssh' ? `${t('settings:labConnectNote')}\n\n${t('settings:labConnectSshPortNote')}` : t('settings:labConnectNote'), parameters: method === 'https' ? ['domain'] : ['localPort'], readOnlyParameters: method === 'ssh' ? ['localPort'] : [], copy: guideServerUrl(method, values) })
  return [scenes]
}

// Pasted into an agent CLI (Claude Code, Codex, Antigravity agy, ...) on the server. English keeps agents reliable.
export const cliInstallPrompt = language => `Set up an EasyPaper Lab server on this machine, then print a connection code for the EasyPaper app.
Talk to me in ${language}.

Rules
- Run privileged commands with sudo and let me type the password in this terminal.
- Never ask for, read, print or store passwords, SSH keys, API keys or tokens.
- Keep ports 8000 (EasyPaper) and 11434 (Ollama) on loopback. Do not open them in a firewall or bind them publicly.
- If a script fails, stop and show me the error with its own hint. Do not work around a failing check.
- Ask me before deleting, overwriting or reinstalling anything.

1. Inspect, without changing anything
- /etc/os-release and systemd. If this is not Ubuntu 24.04 booted with systemd, stop and explain: the scripts support nothing else.
- GPU and VRAM (nvidia-smi), RAM and free disk space.
- Docker with Compose v2 (docker compose version).
- An existing install: systemctl status easypaper-lab, docker ps, /opt/easypaper, and an existing EasyPaper checkout.

2. Ask me; skip only what you could already determine
- Deployment: always ask, even when Docker is present. Explain the choice briefly: docker runs the app in a container, systemd runs it as a host service. Recommend docker when Docker exists or nothing is installed. Skip the question only when an existing install is found: keep its deployment, because mixing the two breaks updates.
- Access: an SSH tunnel (simplest) or public HTTPS. HTTPS needs a domain whose DNS points to this server, its public IP, and ports 80 and 443 open.
- Model: suggest an Ollama model that fits the VRAM. The default is qwen3:4b.
- For the SSH tunnel: the address, user and port my PC uses to reach this server. Suggest the server IP and port from $SSH_CONNECTION and the user from whoami, and let me correct them.

3. Install, from a checkout of https://github.com/orion-gz/EasyPaper.git
- If there is no checkout, run git clone https://github.com/orion-gz/EasyPaper.git ~/EasyPaper, then work in that directory.
- Skip this step when EasyPaper is already installed. Otherwise run sudo bash deploy/lab/install-docker.sh or sudo bash deploy/lab/install-systemd.sh.
- sudo bash deploy/lab/install-inference.sh --deployment DEPLOYMENT --model MODEL
- HTTPS only: sudo bash deploy/lab/install-https.sh --domain DOMAIN --public-ip PUBLIC_IP
- sudo bash deploy/lab/diagnose.sh --deployment DEPLOYMENT --model MODEL, plus --domain DOMAIN for HTTPS. Every check must PASS.

4. Finish
- Without sudo, run one of:
  python3 deploy/lab/operations.py connection-code --deployment DEPLOYMENT --method ssh --model MODEL --ssh-host HOST --ssh-user USER --ssh-port PORT
  python3 deploy/lab/operations.py connection-code --deployment DEPLOYMENT --method https --model MODEL --domain DOMAIN
- Show me the printed line exactly as printed, on a line of its own. It starts with easypaper-lab:v1:.
- Tell me to paste it into EasyPaper: Settings → Lab mode → Install with CLI → Connection code.
- Remind me that a new install starts with the account admin / admin, and that I must change that password right after my first login.
`

const codeFields = { ssh: ['deployment', 'method', 'model', 'host', 'user', 'port'], https: ['deployment', 'method', 'model', 'domain'] }
export function parseConnectionCode(text) {
  const invalid = () => new Error(t('settings:labCliCodeInvalid'))
  // Terminals wrap long lines and agents decorate them; whitespace never belongs to the code.
  const match = String(text).replace(/\s+/g, '').match(/easypaper-lab:v1:([A-Za-z0-9_-]+)/)
  if (!match) throw invalid()
  let values
  try {
    const base64 = match[1].replaceAll('-', '+').replaceAll('_', '/')
    const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
    values = JSON.parse(new TextDecoder().decode(bytes))
  } catch { throw invalid() }
  const fields = codeFields[values?.method]
  if (!fields || Array.isArray(values) || Object.keys(values).sort().join() !== [...fields].sort().join()
    || !Object.values(values).every(value => typeof value === 'string')
    || !['docker', 'systemd'].includes(values.deployment)
    || !validGuideParameters(values, fields.slice(2))) throw invalid()
  return values
}
