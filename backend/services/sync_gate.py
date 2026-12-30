"""Keep API streams and background document workers out of snapshot commits."""
import asyncio
from contextlib import closing
from contextlib import asynccontextmanager

from fastapi import HTTPException
from starlette.responses import JSONResponse


class SyncBusy(HTTPException):
    retry_seconds = 2

    ACTIVE_REQUEST = 'Library requests are still running. Retry after current work finishes.'
    PENDING_TASK = 'Document processing is pending. Finish or cancel it before synchronizing.'
    MAINTENANCE = 'Document maintenance is running. Retry when it finishes.'
    ACTIVE_WORKER = 'Document processing is running. Wait for it to finish before synchronizing.'

    # Older servers return the same reasons without a Retry-After header.
    legacy_details = (ACTIVE_REQUEST, PENDING_TASK, MAINTENANCE, ACTIVE_WORKER)

    def __init__(self, detail):
        super().__init__(409, detail, headers={'Retry-After': str(self.retry_seconds)})


class SyncGate:
    def __init__(self):
        self.requests = {}
        self.commits = set()

    @property
    def active(self):
        return sum(self.requests.values())

    @property
    def busy(self):
        return bool(self.commits)

    @asynccontextmanager
    async def exclusive(self, username):
        if self.busy or self.requests.get(username, 0) or self.requests.get(None, 0):
            raise SyncBusy(SyncBusy.ACTIVE_REQUEST)
        self.commits.add(username)
        guarded = set()
        try:
            from services.db import db_list_documents, get_db
            from services.document_workers import workers_for_document, _mutating
            from services.background_jobs import has_active_jobs
            from routers.upload import wait_for_session_restoration
            if has_active_jobs(username):
                raise SyncBusy(SyncBusy.ACTIVE_WORKER)
            with closing(get_db()) as conn:
                pending = conn.execute('''SELECT 1 FROM document_tasks t LEFT JOIN documents d ON d.id=t.doc_id
                    WHERE t.status IN ('queued','running','retry_wait') AND
                      (d.username=? OR (d.id IS NULL AND t.kind='parse' AND json_extract(t.options,'$.username')=?))
                    LIMIT 1''', (username, username)).fetchone()
                if pending:
                    raise SyncBusy(SyncBusy.PENDING_TASK)
            documents = db_list_documents(username, include_deleted=True)
            ids = {document['id'] for document in documents}
            if ids & _mutating:
                raise SyncBusy(SyncBusy.MAINTENANCE)
            guarded = ids
            _mutating.update(guarded)
            for document in documents:
                if workers_for_document(document['id']):
                    raise SyncBusy(SyncBusy.ACTIVE_WORKER)
                await asyncio.to_thread(wait_for_session_restoration, document['id'])
            yield
        finally:
            if guarded:
                _mutating.difference_update(guarded)
            self.commits.discard(username)


gate = SyncGate()


class SyncGateMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        is_passive_event_stream = (
            path == '/api/background-jobs/events'
            or (path.startswith('/api/background-jobs/') and path.endswith('/events'))
        )
        protected = (
            scope['type'] == 'http'
            and path.startswith('/api/')
            and not path.startswith('/api/user-data/sync/')
            and not is_passive_event_stream
        )
        if not protected:
            return await self.app(scope, receive, send)
        from starlette.requests import Request
        from services.auth import verify_session_token
        from config import get_skip_login, get_app_username
        from services.lab import settings
        request = Request(scope)
        token = request.cookies.get('session_token', '')
        username = scope.get('desktop_offline_user') or (token.rsplit(':', 2)[0] if token and verify_session_token(token) else None)
        if username is None and get_skip_login() and not settings()['enabled']:
            username = get_app_username()
        if username in gate.commits or (username is None and gate.busy):
            return await JSONResponse({'detail': 'Library synchronization is in progress.'}, status_code=423)(scope, receive, send)
        gate.requests[username] = gate.requests.get(username, 0) + 1
        try:
            await self.app(scope, receive, send)
        finally:
            gate.requests[username] -= 1
            if not gate.requests[username]:
                gate.requests.pop(username, None)
