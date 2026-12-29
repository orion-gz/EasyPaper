"""Install inside the isolated Claude Code or Codex image/rootfs, never on the app path.

    python3 cli_stream_adapter.py claude_code|codex MODEL < question

Prints the answer while the CLI writes it. RESTART means the model wrote its answer anew: all text
before it is void. A failure ends with the CLI's own reason and a nonzero status."""
import json
import subprocess
import sys

RESTART = '\x1e'


def show(text):
    sys.stdout.buffer.write(text.encode())
    sys.stdout.buffer.flush()


class Answer:
    def __init__(self):
        self.done = ''  # finished messages
        self.text = ''  # the message being written
        self.anew = False

    def begin(self):
        self.anew = bool(self.text)

    def add(self, text):
        if self.anew:
            self.anew, self.text = False, ''
            show(RESTART + self.done)
        self.text += text
        show(text)

    def finish(self, full):
        if self.anew or not full.startswith(self.text):
            self.anew = True
        else:
            full = full[len(self.text):]
        if full:
            self.add(full)
        self.done, self.text = self.done + self.text, ''


def events(process):
    for line in process.stdout:
        try:
            yield json.loads(line)
        except ValueError:
            pass


def claude_code(model, question):
    process = subprocess.Popen(
        ['claude', '--permission-mode', 'dontAsk', '--tools', '', '--output-format', 'stream-json',
         '--include-partial-messages', '--verbose', *(['--model', model] if model else []), '--print', '-'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    process.stdin.write(question.encode())
    process.stdin.close()
    answer, result, failed = Answer(), '', False
    for event in events(process):
        if event.get('type') == 'result':
            result = event.get('result') or '\n'.join(event.get('errors') or [])
            failed = bool(event.get('is_error'))
        inner = event.get('event') or {}
        if inner.get('type') == 'message_start':
            answer.begin()
        elif inner.get('type') == 'content_block_delta' and (inner.get('delta') or {}).get('text'):
            answer.add(inner['delta']['text'])
    code = process.wait()
    if failed or code:
        show('\n' + result)
        return code or 1
    if result.strip() != answer.text.strip():
        answer.finish(result)
    return 0


def codex(model, question):
    # `codex exec` prints a message only once it is complete; app-server sends it as it is written.
    process = subprocess.Popen(['codex', 'app-server', '-c', 'features.hooks=false'],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def send(**message):
        process.stdin.write(json.dumps(message).encode() + b'\n')
        process.stdin.flush()

    answer, reason, aside, aside_text = Answer(), '', None, ''
    try:
        send(id=0, method='initialize', params={'clientInfo': {'name': 'easypaper', 'version': '1'}})
        send(method='initialized')
        send(id=1, method='thread/start', params={
            'cwd': '/tmp', 'sandbox': 'read-only', 'approvalPolicy': 'never', 'ephemeral': True,
            **({'model': model} if model else {})})
        for message in events(process):
            method, params = message.get('method'), message.get('params') or {}
            item = params.get('item') or {}
            if method and 'id' in message:  # nobody is here to approve anything
                send(id=message['id'], error={'code': -32601, 'message': 'Not supported'})
            elif 'error' in message and not method:
                reason = message['error'].get('message') or ''
                break
            elif message.get('id') == 1:
                send(id=2, method='turn/start', params={
                    'threadId': message['result']['thread']['id'], 'input': [{'type': 'text', 'text': question}]})
            elif item.get('type') == 'agentMessage' and item.get('phase') == 'commentary':
                aside, aside_text = item['id'], item.get('text') or aside_text
            elif method == 'item/started' and item.get('type') == 'agentMessage':
                answer.begin()
            elif method == 'item/agentMessage/delta' and params.get('itemId') != aside:
                answer.add(params['delta'])
            elif method == 'item/completed' and item.get('type') == 'agentMessage':
                answer.finish(item.get('text') or answer.text)
            elif method == 'error' and not params.get('willRetry'):
                reason = (params.get('error') or {}).get('message') or ''
            elif method == 'turn/completed':
                reason = (params['turn'].get('error') or {}).get('message') or reason
                if params['turn'].get('status') == 'completed':
                    if not answer.done and aside_text:  # it only wrote progress notes
                        answer.finish(aside_text)
                    if answer.done:
                        return 0
                break
    except BrokenPipeError:
        pass  # the CLI ended before it read the question
    finally:
        process.kill()  # nothing is kept: the conversation is ephemeral
        process.wait()
    show('\n' + reason)
    return 1


if __name__ == '__main__':
    run = {'claude_code': claude_code, 'codex': codex}[sys.argv[1]]
    raise SystemExit(run(sys.argv[2] if len(sys.argv) > 2 else '', sys.stdin.buffer.read().decode()))
