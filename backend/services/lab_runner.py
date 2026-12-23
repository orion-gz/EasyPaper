"""Narrow client for an operator-provisioned, OS-isolated CLI runner.

The application never executes a CLI with its own credentials in Lab Mode.
The private Unix socket is the only connection to the privileged runner.
"""
import json
import os
import httpx
from fastapi import HTTPException
from services import lab
from services.generation_errors import provider_error
from services.lab_context import identity
from services.llm_client import AnswerRestart, _live_output

RESTART = '\x1e'  # deploy/lab/cli_stream_adapter.py: the model wrote its answer anew
PROVIDERS = {'claude_code': 'Claude Code', 'codex': 'Codex', 'antigravity': 'Antigravity'}


def client():
    socket = os.environ.get('EASYPAPER_LAB_RUNNER_SOCKET')
    if not socket:
        raise HTTPException(503, 'The administrator must configure an isolated lab CLI runner.')
    return httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=socket), base_url='http://runner', timeout=600)


async def stream(provider, prompt, model, session_id):
    live, held = _live_output.get(), ''
    username = identity.get()
    if lab.settings()['enabled']:
        from services.lab_runtime import ensure_owner
        ensure_owner()
    user = lab.require_access(username)
    if not user or provider not in PROVIDERS:
        raise HTTPException(403, 'Unknown account or provider.')
    async with client() as connection:
        async with connection.stream('POST', '/run', json={
            'account': user['id'], 'provider': provider, 'prompt': prompt,
            'model': model, 'session': session_id,
        }) as response:
            response.raise_for_status()
            tail = ''
            async for line in response.aiter_lines():
                lab.require_access(username)
                if line:
                    value = json.loads(line)
                    if value.get('error'):
                        # The runner drops stderr; the CLI's own reason, if any, is the last text it printed.
                        raise provider_error(PROVIDERS[provider], value['error'], tail, value['error'], lab=True)
                    text = value.get('text', '')
                    tail = (tail + text)[-500:]
                    kept, *anew = text.split(RESTART)
                    if not live:
                        held = anew[-1] if anew else held + kept
                        continue
                    if kept:
                        yield kept
                    for text in anew:
                        yield AnswerRestart(text)
    if held:
        yield held


async def operation(username, provider, action):
    if lab.settings()['enabled']:
        from services.lab_runtime import ensure_owner
        ensure_owner()
    user = lab.require_access(username)
    if not user or provider not in PROVIDERS:
        raise HTTPException(404, 'Provider not found.')
    async with client() as connection:
        response = await connection.post('/provider', json={'account': user['id'], 'provider': provider, 'action': action}, timeout=15)
        if response.status_code != 200:
            raise HTTPException(503, 'The isolated provider runner is unavailable.')
        return response.json()


async def cancel_account(identifier):
    if not os.environ.get('EASYPAPER_LAB_RUNNER_SOCKET'):
        return
    async with client() as connection:
        response = await connection.post('/cancel-account', json={'account': identifier})
        response.raise_for_status()


async def send_input(username, provider, text):
    if lab.settings()['enabled']:
        from services.lab_runtime import ensure_owner
        ensure_owner()
    user = lab.require_access(username)
    if not user or provider not in PROVIDERS:
        raise HTTPException(404, 'Provider not found.')
    async with client() as connection:
        response = await connection.post('/provider/input', json={
            'account': user['id'], 'provider': provider, 'text': text}, timeout=15)
        if response.status_code != 200:
            raise HTTPException(409, 'No active login is accepting input.')
        return {'accepted': True}
