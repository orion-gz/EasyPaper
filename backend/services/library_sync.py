"""Versioned, account-scoped, three-way library synchronization.

Wire IDs are independent of SQLite row IDs. Checkpoints contain the last common
snapshot, so removals propagate and repeated transfers do not create copies.
Conflicts stop the exchange before either library is changed.
"""
from contextlib import closing
import copy
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import uuid
import zipfile

from services import data_transfer as transfer, db, glossary, memory_notes

PROTOCOL = 1
# Manifest keys that older versions do not know. A missing one means "not supported", never "everything deleted".
OPTIONAL_KEYS = ('glossary', 'chat_lists', 'artifacts', 'memory_notes')
# Documents and derived artifacts belong to the server in offline mode.
OFFLINE_USER_TABLES = {
    'compare_sessions', 'document_mode_metrics', 'reading_time', 'reading_time_receipts',
    'reading_sessions', 'reading_page_evidence', 'paper_reading_stats', 'folders',
    'chats', 'chat_evidence', 'annotations', 'memos', 'annotation_mutations',
    'question_papers', 'document_folders', 'question_concepts', 'conversations',
}


READING_METADATA = {'last_page', 'last_read_at', 'read_sessions', 'reading_mode'}


def merge_reading_field(field, left, right):
    """One reading field after both devices read the paper: the later reading wins, every session is kept."""
    if field == 'read_sessions':
        sessions = {dumps(s): s for s in (left.get(field) or []) + (right.get(field) or []) if isinstance(s, dict)}
        return sorted(sessions.values(), key=lambda s: str(s.get('timestamp') or ''))[-100:]
    later = right if str(right.get('last_read_at') or '') > str(left.get('last_read_at') or '') else left
    return later.get(field)


CHAT_SETTINGS = {'title': '', 'pin_order': None, 'locked': 0}
DELETED = {}  # a decision of a merge, unlike None


def merge_chat_settings(before, left, right):
    """Each setting of a chat, or of a paper group, on its own. When both sides changed one, the local side wins."""
    before = before or CHAT_SETTINGS
    return {key: right[key] if left[key] == before[key] else left[key] for key in CHAT_SETTINGS}


def merge_conversation(before, left, right):
    """None when a person has to decide."""
    def rest(row, *keys):
        return {key: value for key, value in row.items() if key not in keys}
    if left and right:
        if rest(left, *CHAT_SETTINGS) != rest(right, *CHAT_SETTINGS):
            return None
        return {**right, **merge_chat_settings(before, left, right)}
    # Deleted on one side. Reordering the pins touches every pinned chat, so it does not speak for keeping this one.
    return DELETED if rest(left or right, 'pin_order') == rest(before, 'pin_order') else None


def merge_activity(table, before, left, right):
    """Combine changes made on both devices; None when a person has to decide."""
    if table == 'conversations':
        return merge_conversation(before, left, right)
    if not left or not right:
        return None
    if table == 'reading_time':
        seconds = left['seconds'] + right['seconds'] - (before['seconds'] if before else 0)
        return {**right, 'seconds': seconds, 'updated_at': max(left['updated_at'], right['updated_at'])}
    if table == 'reading_page_evidence':
        return max(left, right, key=lambda row: row['best_score'])
    if table == 'paper_reading_stats':
        # Recalculated from the page evidence the next time the paper is read.
        best = max(left, right, key=lambda row: row['reading_score'])
        return {**best, 'active_reading_time': max(left['active_reading_time'], right['active_reading_time'])}
    return None


def offline_merge(base, local, remote, policy='merge'):
    if policy == 'replace_local':
        base = local
    elif policy == 'replace_remote':
        base = remote
    local = copy.deepcopy(local)
    base = copy.deepcopy(base or {'tables': {t: [] for t in transfer.TABLES}, 'files': {}})
    remote = copy.deepcopy(remote)
    # Reading position is user data even though it lives in the document row.
    indexed = [index_rows('documents', m['tables']['documents']) for m in (base, local, remote)]
    for key, row in indexed[2].items():
        metadata = [json.loads(m.get(key, {}).get('metadata') or '{}') for m in indexed]
        _, left_reading, right_reading = copy.deepcopy(metadata)
        for field in READING_METADATA:
            before, left, right = [m.get(field) for m in metadata]
            if left == right or right == before:
                value = left
            elif left == before:
                value = right
            elif field != 'reading_mode' and (left_reading.get('last_read_at') or right_reading.get('last_read_at')):
                value = merge_reading_field(field, left_reading, right_reading)
            else:
                raise SyncConflict([{'table': 'documents', 'key': key, 'document': row.get('filename')}])
            if value is None:
                metadata[2].pop(field, None)
            else:
                metadata[2][field] = value
        row['metadata'] = json.dumps(metadata[2], ensure_ascii=False)
    for table in transfer.TABLES:
        if table not in OFFLINE_USER_TABLES:
            local['tables'][table] = copy.deepcopy(remote['tables'][table])
            base['tables'][table] = copy.deepcopy(remote['tables'][table])
    for snapshot in (local, base):
        attachments = {k: v for k, v in snapshot['files'].items() if '/chat_images/' in k}
        snapshot['files'] = {k: v for k, v in remote['files'].items() if '/chat_images/' not in k}
        snapshot['files'].update(attachments)
    return merge_snapshots(base, local, remote)

PREFERENCES = {'user_workspace_settings', 'user_language_settings', 'user_reading_profiles'}
NATURAL_KEYS = {
    'translations': ('doc_id', 'page_num', 'suffix', 'content_revision'),
    'page_insights': ('doc_id', 'page_num', 'kind', 'suffix', 'content_revision'),
    'paper_concepts': ('doc_id', 'concept_id'),
    'paper_edges': ('doc_id_a', 'doc_id_b', 'edge_type'),
    'question_papers': ('chat_id', 'doc_id'),
    'question_concepts': ('chat_id', 'concept_id'),
    'concept_edges': ('concept_id_a', 'concept_id_b'),
    'reading_time': ('doc_id', 'day', 'category'),
}
KEYS = {
    'annotations': ('doc_id',), 'memos': ('doc_id',),
    'parsing_diagnostics': ('doc_id', 'content_revision'),
    'document_task_pages': ('task_id', 'page_num'),
    'annotation_mutations': ('resource', 'doc_id', 'client_id', 'mutation_id'),
    'document_folders': ('doc_id',), 'reading_time_receipts': ('request_id',),
    'reading_page_evidence': ('paper_id', 'page_number'), 'paper_reading_stats': ('paper_id',),
    'paper2code_eligibility': ('doc_id',), 'paper2code_projects': ('doc_id',),
}
REFERENCES = {
    'doc_id': 'documents', 'doc_id_a': 'documents', 'doc_id_b': 'documents', 'paper_id': 'documents',
    'folder_id': 'folders', 'parent_id': 'folders', 'task_id': 'document_tasks',
    'chat_id': 'chats', 'answer_message_id': 'chats', 'concept_id': 'concepts',
    'concept_id_a': 'concepts', 'concept_id_b': 'concepts', 'source_session_id': 'reading_sessions',
    'request_id': 'receipts', 'p2c_concept_id': 'paper2code_concepts',
    'conversation_id': 'conversations',
}


def merge_chat_lists(base, local, remote, docs, conversations, closed=()):
    """Three-way merge per setting of a paper group and per paper of a graph chat. It never stops for a decision.
    `closed` are chats that no other chat may look up, because of a paper that was deleted."""
    sides = [side or {} for side in (base, local, remote)]
    old, mine, theirs = ({row['doc_id']: row for row in side.get('chat_paper_groups', [])} for side in sides)
    groups = []
    for doc in sorted(docs & (mine.keys() | theirs.keys())):
        row = merge_chat_settings(*({**CHAT_SETTINGS, **side.get(doc, {})} for side in (old, mine, theirs)))
        if row != CHAT_SETTINGS:
            groups.append({'doc_id': doc, **row})
    old, mine, theirs = ({(row['conversation_id'], row['doc_id']) for row in side.get('conversation_docs', [])} for side in sides)
    links = {(conversation, doc if doc in docs else transfer.DELETED_PAPER)
             for conversation, doc in (mine & theirs) | (mine - old) | (theirs - old) if conversation in conversations}
    links |= {(conversation, transfer.DELETED_PAPER) for conversation in closed}
    return {'chat_paper_groups': groups,
            'conversation_docs': [{'conversation_id': conversation, 'doc_id': doc} for conversation, doc in sorted(links)]}


def valid_chat_lists(lists):
    """Whether lists read from a snapshot have the shape that transform() writes."""
    try:
        groups, links = lists['chat_paper_groups'], lists['conversation_docs']
        return isinstance(groups, list) and isinstance(links, list) and all(
            isinstance(row['doc_id'], str) and isinstance(row['title'], str) and row['locked'] in (0, 1)
            and (row['pin_order'] is None or isinstance(row['pin_order'], int)) for row in groups
        ) and all(isinstance(row['conversation_id'], str) and isinstance(row['doc_id'], str) for row in links)
    except (KeyError, TypeError):
        return False


def _index_artifacts(side, docs):
    items = {}
    links = {}
    for row in (side or {}).get('items', []):
        items[row['id']] = dict(row)
        links[row['id']] = set()
    for link in (side or {}).get('doc_links', []):
        aid, did = link['artifact_id'], link['doc_id']
        if aid in items and did in docs:
            links[aid].add(did)
    return items, links


def _pick_lww_artifact(left, right):
    """LWW on updated_at; deterministic tie-break favors local (the starting device)."""
    return left if str(left.get('updated_at') or '') >= str(right.get('updated_at') or '') else right


def _artifact_dedup_key(row, doc_ids):
    payload_hash = row.get('payload_hash') or ''
    if not payload_hash:
        return None
    return (row.get('source_kind') or '', tuple(sorted(doc_ids)), payload_hash)


def _clear_dead_source_refs(row, live_conversations=None, live_chats=None):
    conv_id = row.get('source_conversation_id')
    msg_id = row.get('source_message_id')
    clear_conv = live_conversations is not None and bool(conv_id) and conv_id not in live_conversations
    clear_msg = live_chats is not None and msg_id is not None and msg_id not in live_chats
    if not clear_conv and not clear_msg:
        return row
    updated = dict(row)
    if clear_conv:
        updated['source_conversation_id'] = None
    if clear_msg:
        updated['source_message_id'] = None
    return updated


def _normalize_artifact_for_compare(row, identity_docs, live_conversations=None, live_chats=None):
    """Strip refs to deleted docs/conversations/messages and canonicalize JSON so cleanup is not treated as an edit."""
    if row is None:
        return None
    normalized = _clear_dead_source_refs(dict(row), live_conversations, live_chats)
    payload_json = normalized.get('payload_json')
    if isinstance(payload_json, str) and payload_json:
        cleaned = transfer._remap_artifact_payload(payload_json, identity_docs)
        try:
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                cleaned = json.dumps(parsed, sort_keys=True, ensure_ascii=False)
        except (TypeError, ValueError, RecursionError):
            pass
        normalized['payload_json'] = cleaned
    return normalized


def _strip_deleted_doc_refs(row, identity_docs, live_conversations=None, live_chats=None):
    cleaned_row = _clear_dead_source_refs(row, live_conversations, live_chats)
    payload_json = cleaned_row.get('payload_json')
    if not isinstance(payload_json, str) or not payload_json:
        return cleaned_row
    cleaned = transfer._remap_artifact_payload(payload_json, identity_docs)
    if cleaned == payload_json:
        return cleaned_row
    return {**cleaned_row, 'payload_json': cleaned}


def merge_artifacts(base, local, remote, docs, conversations=None, chat_ids=None):
    """Three-way artifact merge: LWW on updated_at, edit-wins-over-delete, backfill dedup."""
    docs = set(docs)
    identity_docs = {doc_id: doc_id for doc_id in docs}
    live_conversations = set(conversations) if conversations is not None else None
    live_chats = set(chat_ids) if chat_ids is not None else None
    old_items, old_links = _index_artifacts(base, docs)
    mine_items, mine_links = _index_artifacts(local, docs)
    theirs_items, theirs_links = _index_artifacts(remote, docs)

    merged_items = []
    merged_links = set()

    # Deduplicate independently added/backfilled artifacts sharing (source_kind, doc_identities, payload_hash).
    local_only = [aid for aid in sorted(mine_items) if aid not in old_items and aid not in theirs_items]
    remote_only_by_key = {}
    for aid in sorted(theirs_items):
        if aid not in old_items and aid not in mine_items:
            key = _artifact_dedup_key(theirs_items[aid], theirs_links[aid])
            if key is not None:
                remote_only_by_key.setdefault(key, []).append(aid)

    paired_local = set()
    paired_remote = set()
    for local_id in local_only:
        key = _artifact_dedup_key(mine_items[local_id], mine_links[local_id])
        candidates = remote_only_by_key.get(key) if key is not None else None
        if candidates:
            remote_id = candidates.pop(0)
            paired_local.add(local_id)
            paired_remote.add(remote_id)
            winner = _pick_lww_artifact(mine_items[local_id], theirs_items[remote_id])
            merged_items.append(_strip_deleted_doc_refs(winner, identity_docs, live_conversations, live_chats))
            winner_links = mine_links[local_id] if winner['id'] == local_id else theirs_links[remote_id]
            for did in winner_links:
                merged_links.add((winner['id'], did))

    for aid in sorted(old_items.keys() | mine_items.keys() | theirs_items.keys()):
        if aid in paired_local or aid in paired_remote:
            continue
        before = old_items.get(aid)
        left = mine_items.get(aid)
        right = theirs_items.get(aid)
        norm_before = _normalize_artifact_for_compare(before, identity_docs, live_conversations, live_chats)
        norm_left = _normalize_artifact_for_compare(left, identity_docs, live_conversations, live_chats)
        norm_right = _normalize_artifact_for_compare(right, identity_docs, live_conversations, live_chats)
        if left is not None and right is not None:
            if norm_left == norm_right or norm_right == norm_before:
                winner = left
            elif norm_left == norm_before:
                winner = right
            else:
                winner = _pick_lww_artifact(left, right)
            links = ((mine_links[aid] & theirs_links[aid])
                     | (mine_links[aid] - old_links.get(aid, set()))
                     | (theirs_links[aid] - old_links.get(aid, set()))) & docs
        elif left is not None:
            if before is not None and norm_left == norm_before:
                continue  # Untouched locally (ignoring deleted-doc/source ref cleanup), deleted remotely.
            winner = left  # Newly added locally or edit-wins-over-delete.
            links = mine_links[aid] & docs
        elif right is not None:
            if before is not None and norm_right == norm_before:
                continue  # Deleted locally, untouched remotely (ignoring deleted-doc/source ref cleanup).
            winner = right  # Newly added remotely or edit-wins-over-delete.
            links = theirs_links[aid] & docs
        else:
            continue
        merged_items.append(_strip_deleted_doc_refs(winner, identity_docs, live_conversations, live_chats))
        for did in links:
            merged_links.add((winner['id'], did))

    merged_items.sort(key=lambda r: r['id'])
    return {
        'items': merged_items,
        'doc_links': [{'artifact_id': aid, 'doc_id': did} for aid, did in sorted(merged_links)],
    }


def valid_artifacts(artifacts):
    """Whether artifacts read from a snapshot have the shape that transform() writes."""
    try:
        items, links = artifacts['items'], artifacts['doc_links']
        if not isinstance(items, list) or not isinstance(links, list):
            return False
        seen_ids = set()
        for row in items:
            if not isinstance(row, dict):
                return False
            pin = row['pin_order']
            msg = row['source_message_id']
            if not (
                isinstance(row['id'], str) and transfer.SAFE_ID.fullmatch(row['id'])
                and row['id'] not in seen_ids
                and isinstance(row['title'], str)
                and isinstance(row['caption'], str)
                and isinstance(row['artifact_kind'], str)
                and isinstance(row['source_kind'], str)
                and (row['source_conversation_id'] is None or isinstance(row['source_conversation_id'], str))
                and (msg is None or (isinstance(msg, (str, int)) and not isinstance(msg, bool)))
                and isinstance(row['document_mode'], str)
                and isinstance(row['payload_json'], str)
                and isinstance(row['payload_hash'], str)
                and (pin is None or (isinstance(pin, int) and not isinstance(pin, bool)))
                and isinstance(row['created_at'], str)
                and isinstance(row['updated_at'], str)
            ):
                return False
            seen_ids.add(row['id'])
        for row in links:
            if not isinstance(row, dict):
                return False
            if not (isinstance(row['artifact_id'], str) and isinstance(row['doc_id'], str)):
                return False
        return True
    except (KeyError, TypeError):
        return False


class SyncConflict(transfer.InvalidArchive):
    def __init__(self, conflicts):
        self.conflicts = conflicts[:50]
        super().__init__('Conflicting changes require a decision before this library can be updated.')


def dumps(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def digest(value):
    return hashlib.sha256(dumps(value).encode()).hexdigest()


def content(manifest):
    tables = dict(manifest['tables'])
    # Shared concept labels/timestamps are installation-wide display metadata,
    # not account-owned edits. Their canonical identities carry the relations.
    for table in ('concepts', 'concept_edges'):
        tables[table] = [comparable(table, row) for row in tables[table]]
    result = {'tables': tables, 'files': manifest['files']}
    if 'glossary' in manifest:  # The order of terms is a display choice of each device.
        result['glossary'] = sorted([lang, dumps(term)] for (lang, _), term in glossary.by_term(manifest['glossary']).items())
    result.update((key, manifest[key]) for key in ('chat_lists', 'artifacts', 'memory_notes') if key in manifest)
    return result


def comparable(table, row):
    if row is None:
        return None
    ignored = {'created_at', 'name'} if table == 'concepts' else {'created_at'} if table == 'concept_edges' else set()
    return {key: value for key, value in row.items() if key not in ignored}


def fingerprint(manifest):
    return digest(content(manifest))


def ensure_schema():
    with closing(db.get_db()) as conn:
        conn.executescript('''
            CREATE TABLE IF NOT EXISTS library_sync_ids (
                username TEXT NOT NULL, kind TEXT NOT NULL, local_id TEXT NOT NULL, sync_id TEXT NOT NULL,
                PRIMARY KEY(username,kind,local_id), UNIQUE(username,kind,sync_id));
            CREATE TABLE IF NOT EXISTS library_sync_accounts (username TEXT PRIMARY KEY, id TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS library_sync_peers (
                username TEXT NOT NULL, peer TEXT NOT NULL, revision TEXT NOT NULL, manifest TEXT NOT NULL,
                request_id TEXT, request_hash TEXT, response_path TEXT,
                PRIMARY KEY(username,peer));
            CREATE TABLE IF NOT EXISTS library_sync_commits (id TEXT PRIMARY KEY);
        ''')


def account_id(username):
    ensure_schema()
    with closing(db.get_db()) as conn:
        conn.execute('INSERT OR IGNORE INTO library_sync_accounts VALUES (?,?)', (username, uuid.uuid4().hex))
        result = conn.execute('SELECT id FROM library_sync_accounts WHERE username=?', (username,)).fetchone()[0]
        conn.commit()
        return result


def peer_state(username, peer):
    ensure_schema()
    with closing(db.get_db()) as conn:
        row = conn.execute('SELECT * FROM library_sync_peers WHERE username=? AND peer=?', (username, peer)).fetchone()
        if not row:
            return None
        result = dict(row)
        result['manifest'] = json.loads(result['manifest'])
        return result


class CanonicalExport:
    def __init__(self, username, offline=False):
        self.offline = offline
        self.username = username
        self.ids = {}
        self.comparisons = set()
        self.conversation_keys = set()

    def prepare(self, tables):
        ensure_schema()
        self.comparisons = {r['id'] for r in tables['compare_sessions']}
        self.conversation_keys = {r['id'] for r in tables['conversations'] if r['kind'] in transfer.SCREEN_KINDS}
        with closing(db.get_db()) as conn:
            self.ids = {(r['kind'], r['local_id']): r['sync_id'] for r in conn.execute(
                'SELECT * FROM library_sync_ids WHERE username=?', (self.username,))}
            for table, rows in tables.items():
                for row in rows:
                    if 'id' in row:
                        if table == 'concepts':
                            self.ids[(table, str(row['id']))] = uuid.uuid5(uuid.NAMESPACE_URL, 'easypaper-concept:' + row['normalized_name']).hex
                        else:
                            self.identity(table, row['id'])
                    for column, kind in REFERENCES.items():
                        if row.get(column) is not None:
                            self.identity(kind, row[column])
                    if table == 'compare_sessions':
                        for doc in json.loads(row['doc_ids']):
                            self.identity('documents', doc)
                    if table == 'conversations':
                        self._conversation_target(row)
            for (kind, local), shared in self.ids.items():
                conn.execute('INSERT OR REPLACE INTO library_sync_ids VALUES (?,?,?,?)', (self.username, kind, local, shared))
            conn.commit()

    def identity(self, kind, value):
        if kind == 'documents' and value in self.comparisons:
            kind = 'compare_sessions'
        elif kind == 'documents' and value in self.conversation_keys:
            kind = 'conversations'
        return self.ids.setdefault((kind, str(value)), uuid.uuid4().hex)

    def _conversation_target(self, row):
        if row['kind'] in ('document', 'paper2code'):
            return self.identity('documents', row['target'])
        if row['kind'] == 'whiteboard':
            return self.identity('research_whiteboards', row['target'])
        if row['kind'] == 'compare':
            return transfer.compare_target(self.identity('documents', doc) for doc in row['target'].split(','))
        return row['target']

    def file_name(self, name):
        label, document, rest = name.split('/', 2)
        return f'{label}/{self.identity("documents", document)}/{rest}'

    def include_file(self, name):
        # Offline readers need portable extraction results; model-specific
        # translation caches remain local to their originating installation.
        return not name.startswith('cache/') or (self.offline and name.endswith(('_pages_extract.json', '_images_extract.json')))

    def transform(self, manifest):
        live_local_ids = {
            r['id'] for r in manifest['tables'].get('documents', [])
            if r.get('id') is not None
        }
        live_conv_local_ids = {
            r['id'] for r in manifest['tables'].get('conversations', [])
            if r.get('id') is not None
        }
        live_chat_local_ids = {
            str(r['id']) for r in manifest['tables'].get('chats', [])
            if r.get('id') is not None
        }
        doc_sync_map = {
            local: shared for (kind, local), shared in self.ids.items()
            if kind == 'documents' and local in live_local_ids
        }
        known_papers, known_boards = ({local: shared for (kind, local), shared in self.ids.items() if kind == table}
                                      for table in ('documents', 'research_whiteboards'))
        sync_pages_by_doc = {
            self.identity('documents', r['id']): int(r.get('total_pages') or 0)
            for r in manifest['tables'].get('documents', [])
            if r.get('id') is not None
        }
        live_sync_doc_ids = set(sync_pages_by_doc)
        # The other language settings stay on each device. A top-level key, unlike
        # a table column, is ignored by versions that do not know the glossary.
        language_settings = manifest['tables']['user_language_settings']
        manifest['glossary'] = json.loads(language_settings[0]['glossary'] or '{}') if language_settings else {}
        for table, rows in manifest['tables'].items():
            if table in PREFERENCES or table == 'reparse_previews':
                manifest['tables'][table] = []
                continue
            for row in rows:
                if 'username' in row:
                    row['username'] = 'sync-account'
                if 'id' in row:
                    row['id'] = self.identity(table, row['id'])
                for column, kind in REFERENCES.items():
                    if row.get(column) is not None:
                        row[column] = self.identity(kind, row[column])
                if table == 'concept_edges':
                    row['concept_id_a'], row['concept_id_b'] = sorted((row['concept_id_a'], row['concept_id_b']))
                if table in NATURAL_KEYS:
                    row['id'] = uuid.uuid5(uuid.NAMESPACE_URL, table + ':' + dumps([row[k] for k in NATURAL_KEYS[table]])).hex
                if table == 'conversations':
                    # session_key holds local ids; import derives it again.
                    row['session_key'] = ''
                    row['target'] = self._conversation_target(row)
                if table == 'compare_sessions':
                    row['doc_ids'] = dumps([self.identity('documents', doc) for doc in json.loads(row['doc_ids'])])
                if table == 'page_insights':
                    row['content'] = transfer._remap_insight_references(row['kind'], row['content'], doc_sync_map)
                if table == 'chats' and row.get('ui_payload') is not None:
                    chat_default_doc = row['doc_id'] if row.get('doc_id') in live_sync_doc_ids else None
                    row['ui_payload'] = transfer._remap_and_validate_chat_ui(
                        row.get('ui_payload'),
                        live_document_ids=doc_sync_map,
                        total_pages_by_new_doc=sync_pages_by_doc,
                        default_doc_id=chat_default_doc,
                    )
                if table in transfer.CONVERSATION_MESSAGE_TABLES:
                    row['evidence_verification'] = transfer._remap_memory_sources(
                        row.get('evidence_verification'), known_papers, known_boards)
                if table == 'paper2code_chats':
                    row['code_ref_json'] = transfer._remap_paper2code_chat_code_ref(
                        row.get('code_ref_json'),
                        {local: shared for (kind, local), shared in self.ids.items() if kind == 'paper2code_concepts'},
                    )
            rows.sort(key=lambda row: record_key(table, row))
        lists = manifest['chat_lists']
        manifest['chat_lists'] = merge_chat_lists(None, {
            'chat_paper_groups': [{**{key: row[key] for key in CHAT_SETTINGS}, 'doc_id': self.identity('documents', row['doc_id'])}
                                  for row in lists['chat_paper_groups']],
            'conversation_docs': [{'conversation_id': self.identity('conversations', row['conversation_id']),
                                   'doc_id': doc_sync_map.get(row['doc_id'], transfer.DELETED_PAPER)}
                                  for row in lists['conversation_docs']],
        }, None, live_sync_doc_ids, {row['id'] for row in manifest['tables']['conversations']})
        raw_artifacts = manifest.get('artifacts') or {'items': [], 'doc_links': []}
        artifact_sync_map = {}
        new_artifact_ids = []
        sync_items = []
        for row in raw_artifacts.get('items', []):
            item = dict(row)
            local_aid = item['id']
            key = ('artifacts', str(local_aid))
            if key not in self.ids:
                new_artifact_ids.append(key)
            shared_aid = self.identity('artifacts', local_aid)
            artifact_sync_map[local_aid] = shared_aid
            item['id'] = shared_aid
            item['username'] = 'sync-account'
            old_conv = item.get('source_conversation_id')
            item['source_conversation_id'] = (
                self.identity('conversations', old_conv)
                if old_conv and old_conv in live_conv_local_ids
                else None
            )
            old_msg = item.get('source_message_id')
            item['source_message_id'] = (
                self.identity('chats', old_msg)
                if old_msg is not None and str(old_msg) in live_chat_local_ids
                else None
            )
            item['payload_json'] = transfer._remap_artifact_payload(item.get('payload_json'), doc_sync_map)
            sync_items.append(item)
        if new_artifact_ids:
            with closing(db.get_db()) as conn:
                for kind, local in new_artifact_ids:
                    conn.execute(
                        'INSERT OR REPLACE INTO library_sync_ids VALUES (?,?,?,?)',
                        (self.username, kind, local, self.ids[(kind, local)]),
                    )
                conn.commit()
        sync_items.sort(key=lambda r: r['id'])
        sync_links = sorted({
            (artifact_sync_map[link['artifact_id']], doc_sync_map[link['doc_id']])
            for link in raw_artifacts.get('doc_links', [])
            if link['artifact_id'] in artifact_sync_map and link['doc_id'] in doc_sync_map
        })
        manifest['artifacts'] = {
            'items': sync_items,
            'doc_links': [{'artifact_id': aid, 'doc_id': did} for aid, did in sync_links],
        }
        manifest.update(exported_at='', browser_data={}, system_settings={})
        manifest['sync'] = {'protocol': PROTOCOL, 'account': account_id(self.username)}
        return manifest


def prepare_offline_documents(username):
    from services import cache
    from services.reparse import load_document_parse
    with closing(db.get_db()) as conn:
        documents = transfer._snapshot(conn, username)['documents']
    for row in documents:
        if row.get('is_deleted') or row.get('content_kind') == 'html_article':
            continue
        doc = db.db_get_document(row['id'])
        engine, version = doc.get('parser_engine'), doc.get('parser_version')
        if (cache.get_cached_pages(row['id'], doc['pdf_path'], engine, version) is None
                or cache.get_cached_images(row['id'], doc['pdf_path'], engine, version) is None):
            load_document_parse(row['id'], doc, doc['pdf_path'])


def export_snapshot(username, destination, offline=False):
    transfer.export_archive(username, {}, destination, sync_export=CanonicalExport(username, offline))
    return read_snapshot(destination)


def read_snapshot(source):
    with zipfile.ZipFile(source) as archive:
        manifest = transfer._read_archive(archive)
        meta = manifest.get('sync', {})
        if meta.get('protocol') != PROTOCOL or not transfer.SAFE_ID.fullmatch(str(meta.get('account', ''))):
            raise transfer.InvalidArchive('Unsupported synchronization snapshot.')
        if 'chat_lists' in manifest and not valid_chat_lists(manifest['chat_lists']):
            raise transfer.InvalidArchive('Invalid chat lists.')
        if 'artifacts' in manifest and not valid_artifacts(manifest['artifacts']):
            raise transfer.InvalidArchive('Invalid artifacts.')
        # Verify every checksum before a merge can select only a subset of files.
        for name, checksum in manifest['files'].items():
            hasher = hashlib.sha256()
            with archive.open(name) as stream:
                while chunk := stream.read(1024 * 1024):
                    hasher.update(chunk)
            if hasher.hexdigest() != checksum:
                raise transfer.InvalidArchive('Synchronization file checksum mismatch.')
        return manifest


def record_key(table, row):
    return dumps([row[k] for k in KEYS.get(table, ('id',))])


def index_rows(table, rows):
    result = {}
    for row in rows:
        key = record_key(table, row)
        if key in result:
            raise transfer.InvalidArchive('Duplicate synchronization record.')
        result[key] = row
    return result


def merge_snapshots(base, local, remote):
    """Three-way record merge. Concurrent edits/deletion-vs-edit stop safely."""
    result = copy.deepcopy(remote)
    for key, merge in (('glossary', glossary.merge), ('memory_notes', memory_notes.merge)):
        if key in local and key in remote:
            result[key] = merge((base or {}).get(key), local[key], remote[key])
        else:
            result.pop(key, None)
    conflicts = []
    base = base or {'tables': {table: [] for table in transfer.TABLES}, 'files': {}}
    for table in transfer.TABLES:
        b, l, r = (index_rows(table, m['tables'][table]) for m in (base, local, remote))
        merged = {}
        for key in sorted(b.keys() | l.keys() | r.keys()):
            before, left, right = b.get(key), l.get(key), r.get(key)
            if table in ('concepts', 'concept_edges'):
                value = right or left
            elif comparable(table, left) == comparable(table, right) or comparable(table, right) == comparable(table, before):
                value = left
            elif comparable(table, left) == comparable(table, before):
                value = right
            else:
                value = merge_activity(table, before, left, right)
                if value is None:
                    conflicts.append({'table': table, 'key': key})
                    continue
            if value:
                merged[key] = value
        result['tables'][table] = list(merged.values())
    result['files'] = {}
    for name in sorted(base['files'].keys() | local['files'].keys() | remote['files'].keys()):
        b, l, r = (m['files'].get(name) for m in (base, local, remote))
        if l == r or r == b:
            value = l
        elif l == b:
            value = r
        else:
            conflicts.append({'table': 'files', 'key': name})
            continue
        if value is not None:
            result['files'][name] = value
    # Parent deletion concurrent with changes to dependent data is a conflict,
    # not permission to silently drop notes, translations or original files.
    docs = {r['id'] for r in result['tables']['documents']}
    comparisons = {r['id'] for r in result['tables']['compare_sessions']}
    folders = {r['id'] for r in result['tables']['folders']}
    conversations = {r['id'] for r in result['tables']['conversations']}
    if 'chat_lists' in local and 'chat_lists' in remote:
        # When a device deletes a local-only paper, it closes its chats that may hold text of it. The other device
        # may have asked about the paper in the meantime.
        private = {row['id'] for side in (base, local, remote) for row in side['tables']['documents']
                   if row.get('processing_policy') == 'local_only'}
        closed = [] if private <= docs else [row['id'] for row in result['tables']['conversations'] if row['kind'] in transfer.SCREEN_KINDS]
        result['chat_lists'] = merge_chat_lists(
            base.get('chat_lists'), local['chat_lists'], remote['chat_lists'], docs, conversations, closed)
    else:
        result.pop('chat_lists', None)
    if 'artifacts' in local and 'artifacts' in remote:
        chat_ids = {r['id'] for r in result['tables']['chats']}
        result['artifacts'] = merge_artifacts(
            base.get('artifacts'), local['artifacts'], remote['artifacts'], docs,
            conversations=conversations, chat_ids=chat_ids,
        )
    else:
        result.pop('artifacts', None)
    for table in transfer.DOC_TABLES:
        for row in result['tables'][table]:
            if row['doc_id'] not in (docs | comparisons | conversations if table == 'chats' else docs):
                conflicts.append({'table': table, 'key': row['doc_id']})
    for table in transfer.CONVERSATION_MESSAGE_TABLES:
        for row in result['tables'][table]:
            if row.get('conversation_id') and row['conversation_id'] not in conversations:
                conflicts.append({'table': table, 'key': row['conversation_id']})
    for table in ('folders', 'document_folders', 'pending_imports'):
        for row in result['tables'][table]:
            parent = row.get('parent_id' if table == 'folders' else 'folder_id')
            if parent and parent not in folders:
                conflicts.append({'table': table, 'key': parent})
    for name in result['files']:
        if name.split('/')[1] not in docs | comparisons:
            conflicts.append({'table': 'files', 'key': name})
    if conflicts:
        # Give the client useful, account-scoped context without returning note
        # contents, paths on disk, or credentials in error responses.
        names = {row['id']: row['filename'] for snapshot in (base, remote, local)
                 for row in snapshot['tables']['documents']}
        for conflict in conflicts[:50]:
            table, key = conflict['table'], conflict['key']
            document = key.split('/')[1] if table == 'files' else key
            if table != 'files':
                for snapshot in (local, remote, base):
                    row = index_rows(table, snapshot['tables'][table]).get(key)
                    if row:
                        document = row.get('doc_id') or row.get('paper_id') or (row.get('id') if table == 'documents' else None)
                        break
            if document in names:
                conflict['document'] = names[document]
        raise SyncConflict(conflicts)
    return result


def write_snapshot(manifest, sources, destination):
    """Assemble a merged ZIP from verified source ZIPs without loading blobs."""
    opened = []
    try:
        inventories = []
        for source in sources:
            archive = zipfile.ZipFile(source)
            opened.append(archive)
            inventories.append((archive, json.loads(archive.read('manifest.json'))['files']))
        with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED, allowZip64=True) as target:
            for name, checksum in manifest['files'].items():
                source = next((a for a, files in inventories if files.get(name) == checksum), None)
                if source is None:
                    raise transfer.InvalidArchive('Missing synchronization file.')
                with source.open(name) as reader, target.open(name, 'w', force_zip64=True) as writer:
                    shutil.copyfileobj(reader, writer, length=1024 * 1024)
            payload = dumps(manifest).encode()
            if len(payload) > transfer.MAX_MANIFEST_BYTES:
                raise transfer.InvalidArchive('Synchronization manifest is too large.')
            target.writestr('manifest.json', payload)
        if Path(destination).stat().st_size > transfer.MAX_ARCHIVE_BYTES:
            raise transfer.InvalidArchive('Synchronization archive exceeds 4 GiB.')
        read_snapshot(destination)
    finally:
        for archive in opened:
            archive.close()


def save_checkpoint(conn, username, peer, manifest, request_id='', request_hash='', response_path=''):
    conn.execute('INSERT OR REPLACE INTO library_sync_peers VALUES (?,?,?,?,?,?,?)',
                 (username, peer, manifest['sync']['revision'], dumps(manifest), request_id, request_hash, str(response_path)))


def storage_root():
    from config import _get_config_dir
    root = Path(_get_config_dir()) / 'library-sync'
    root.mkdir(parents=True, exist_ok=True)
    return root


def raw_fingerprint(username, conn=None):
    if conn is None:
        with closing(db.get_db()) as connection:
            return raw_fingerprint(username, connection)
    tables = transfer._snapshot(conn, username)
    return digest([tables, transfer._chat_lists(conn, username, tables), transfer._artifacts(conn, username, tables),
                   memory_notes.export_notes(conn, username)])


def apply_snapshot(username, source, expected_raw, *, peer, checkpoint, request_id='', request_hash='', response_path=''):
    from services.sync_transaction import SyncTransaction
    ensure_schema()
    context = SyncTransaction(username, expected_raw, peer, checkpoint, request_id, request_hash, response_path)
    return transfer.import_archive(username, source, preserve_user_settings=True, sync_context=context)


def exchange(username, incoming, destination_dir):
    """Commit a server merge and retain its exact response for safe retries."""
    local = read_snapshot(incoming)
    meta = local['sync']
    peer, request_id = meta['account'], meta.get('request_id', '')
    if meta.get('expected_account') and meta['expected_account'] != account_id(username):
        raise transfer.InvalidArchive('The signed-in server account changed. Preview again.')
    if not transfer.SAFE_ID.fullmatch(request_id) or len(request_id) > 80:
        raise transfer.InvalidArchive('Invalid synchronization request ID.')
    policy = meta.get('policy', 'merge')
    offline = meta.get('scope') == 'user-data'
    if meta.get('scope') not in (None, 'user-data'):
        raise transfer.InvalidArchive('Invalid synchronization scope or policy.')
    if policy not in ('merge', 'replace_local', 'replace_remote'):
        raise transfer.InvalidArchive('Invalid synchronization action.')
    request_hash = digest({'content': content(local), 'control': meta})
    previous = peer_state(username, peer)
    if previous and previous['request_id'] == request_id:
        if previous['request_hash'] != request_hash:
            raise transfer.InvalidArchive('A retry must contain the original synchronization request.')
        response = Path(previous['response_path'])
        if not response.is_file():
            raise transfer.InvalidArchive('The saved synchronization response is unavailable.')
        return response
    if policy == 'merge' and meta.get('baseline', '') != (previous['revision'] if previous else ''):
        raise SyncConflict([{'table': 'checkpoint', 'key': 'stale'}])
    with tempfile.TemporaryDirectory(prefix='easypaper-sync-server-') as temp:
        current_path = Path(temp) / 'current.zip'
        current = export_snapshot(username, current_path, offline=offline)
        expected_raw = raw_fingerprint(username)
        if policy != 'merge' and meta.get('expected_remote') != fingerprint(current):
            raise SyncConflict([{'table': 'confirmation', 'key': 'server changed since preview'}])
        for key in OPTIONAL_KEYS:
            if key not in local:
                # An older app. A glossary it never received must not enter the checkpoint:
                # after an update its own list would look like the user deleted ours.
                current.pop(key, None)
        if offline:
            merged = offline_merge(previous['manifest'] if previous else None, local, current, policy)
        elif policy == 'replace_local':
            merged = copy.deepcopy(current)
        elif policy == 'replace_remote':
            merged = copy.deepcopy(local)
        else:
            merged = (offline_merge if offline else merge_snapshots)(previous['manifest'] if previous else None, local, current)
        merged['sync'] = {'protocol': PROTOCOL, 'account': account_id(username), 'revision': uuid.uuid4().hex,
                          'request_id': request_id}
        root = Path(destination_dir)
        root.mkdir(parents=True, exist_ok=True)
        response = root / (digest([username, peer]) + '-' + request_id + '.zip')
        write_snapshot(merged, [incoming, current_path], response)
        wire_response = response
        if offline:
            known = meta.get('known_files', {})
            if not isinstance(known, dict):
                raise transfer.InvalidArchive('Invalid local file inventory.')
            wire = copy.deepcopy(merged)
            wire['sync']['cached_files'] = {k: v for k, v in merged['files'].items() if known.get(k) == v}
            wire['files'] = {k: v for k, v in merged['files'].items() if known.get(k) != v}
            wire_response = response.with_suffix('.delta.zip')
            write_snapshot(wire, [response], wire_response)
        try:
            if fingerprint(merged) == fingerprint(current):
                with closing(db.get_db()) as conn:
                    conn.execute('BEGIN IMMEDIATE')
                    if raw_fingerprint(username, conn) != expected_raw:
                        raise SyncConflict([{'table': 'library', 'key': 'changed during exchange'}])
                    save_checkpoint(conn, username, peer, merged, request_id, request_hash, wire_response)
                    conn.commit()
            else:
                apply_snapshot(username, response, expected_raw, peer=peer, checkpoint=merged,
                               request_id=request_id, request_hash=request_hash, response_path=wire_response)
        except Exception:
            response.unlink(missing_ok=True)
            raise
    if wire_response != response:
        response.unlink(missing_ok=True)
    if previous and previous.get('response_path') and previous['response_path'] != str(response):
        try:
            Path(previous['response_path']).unlink(missing_ok=True)
        except OSError:
            pass  # A stale retry archive must not turn a committed sync into an error.
    return wire_response
