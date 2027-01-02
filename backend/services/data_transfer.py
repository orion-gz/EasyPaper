"""Versioned, user-scoped archives. Imports append with fresh IDs in one transaction."""
import hashlib
import json
import re
import shutil
import sqlite3
import tempfile
import uuid
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from services import db, glossary, library, cache, memory_notes
from services.conversations import PAGE_KINDS, compare_target

FORMAT = 'easypaper-user-data'
VERSION = 1
MAX_ARCHIVE_BYTES = 4 * 1024**3
MAX_EXPANDED_BYTES = 8 * 1024**3
MAX_MANIFEST_BYTES = 256 * 1024**2
MAX_FILES = 100000
# Explicit allowlist: never accept arbitrary tables/SQL or authentication data.
USER_TABLES = (
    'user_workspace_settings', 'user_language_settings', 'user_reading_profiles',
    'document_mode_metrics', 'reading_time', 'reading_time_receipts',
    'reading_sessions', 'reading_page_evidence', 'paper_reading_stats', 'folders',
    'research_whiteboards', 'conversations', 'pending_imports',
)
CONVERSATION_MESSAGE_TABLES = ('chats', 'paper2code_chats')
SCREEN_KINDS = ('graph', 'whiteboard', *PAGE_KINDS)
# What the link of a chat to a paper that was deleted for good says outside its library.
DELETED_PAPER = ''
DOC_TABLES = (
    'translations', 'chats', 'page_insights', 'document_tasks', 'parsing_diagnostics',
    'reparse_previews', 'chat_evidence', 'paper_concepts', 'annotations', 'memos',
    'annotation_mutations', 'question_papers', 'document_folders',
    'paper2code_eligibility', 'paper2code_projects', 'paper2code_concepts',
    'paper2code_comments', 'paper2code_chats',
)
TABLES = ('documents', 'compare_sessions', *USER_TABLES, *DOC_TABLES,
          'document_task_pages', 'question_concepts', 'concepts', 'concept_edges', 'paper_edges')
OPTIONAL_TABLES = frozenset({
    'research_whiteboards', 'conversations', 'pending_imports',
    'paper2code_eligibility', 'paper2code_projects', 'paper2code_concepts',
    'paper2code_comments', 'paper2code_chats',
})
SAFE_ID = re.compile(r'^[A-Za-z0-9_-]+$')


class InvalidArchive(ValueError):
    pass


def _rows(conn, table, clause='', params=()):
    return [dict(row) for row in conn.execute(f'SELECT * FROM "{table}" {clause}', params)]


def _in_rows(conn, table, column, values):
    # Avoid SQLite's variable limit for large libraries.
    result = []
    values = list(values)
    for start in range(0, len(values), 500):
        batch = values[start:start + 500]
        result.extend(_rows(conn, table, f'WHERE "{column}" IN ({",".join("?" for _ in batch)})', batch))
    return result


def _snapshot(conn, username):
    tables = {t: [] for t in TABLES}
    tables['documents'] = _rows(conn, 'documents', 'WHERE username = ?', (username,))
    docs = {row['id'] for row in tables['documents']}
    # Comparison conversations deliberately survive permanent document deletion.
    # Their owner, not the continued existence of every source paper, sets scope.
    tables['compare_sessions'] = _rows(conn, 'compare_sessions', 'WHERE username = ?', (username,))
    sessions = docs | {row['id'] for row in tables['compare_sessions']}
    for table in USER_TABLES:
        tables[table] = _rows(conn, table, 'WHERE username = ?', (username,))
    # Legacy conversation rows are derived from chats and recreated on read.
    tables['conversations'] = [r for r in tables['conversations'] if not r['legacy']]
    # Graph, whiteboard and page messages are keyed by their conversation id.
    sessions |= {r['id'] for r in tables['conversations'] if r['kind'] in SCREEN_KINDS}
    for table in DOC_TABLES:
        tables[table] = _in_rows(conn, table, 'doc_id', sessions if table == 'chats' else docs)
    # A late answer can land after its conversation was deleted; leave such orphans behind.
    conversations = {r['id'] for r in tables['conversations']}
    for table in CONVERSATION_MESSAGE_TABLES:
        tables[table] = [r for r in tables[table] if r.get('conversation_id') in (None, *conversations)]
    chats = {r['id'] for r in tables['chats']}
    tables['question_papers'] = [r for r in tables['question_papers'] if r['chat_id'] in chats]
    tables['chat_evidence'] = [r for r in tables['chat_evidence'] if r['answer_message_id'] in chats]
    tables['document_task_pages'] = _in_rows(conn, 'document_task_pages', 'task_id', {r['id'] for r in tables['document_tasks']})
    tables['question_concepts'] = _in_rows(conn, 'question_concepts', 'chat_id', chats)
    concepts = {r['concept_id'] for t in ('paper_concepts', 'question_concepts') for r in tables[t]}
    tables['concepts'] = _in_rows(conn, 'concepts', 'id', concepts)
    tables['concept_edges'] = [r for r in _in_rows(conn, 'concept_edges', 'concept_id_a', concepts) if r['concept_id_b'] in concepts]
    tables['paper_edges'] = [r for r in _in_rows(conn, 'paper_edges', 'doc_id_a', docs) if r['doc_id_b'] in docs]
    return tables


def _chat_lists(conn, username, tables):
    """AI Chats list state that is not in `tables`: paper groups, and the papers of graph chats."""
    live = {r['id'] for r in tables['documents']}
    return {
        'chat_paper_groups': [r for r in _rows(conn, 'chat_paper_groups', 'WHERE username = ?', (username,)) if r['doc_id'] in live],
        'conversation_docs': _in_rows(conn, 'conversation_docs', 'conversation_id', {r['id'] for r in tables['conversations']}),
    }


def _artifacts(conn, username, tables):
    """Artifacts Vault rows and document links stored outside `tables`."""
    live = {r['id'] for r in tables['documents']}
    items = _rows(conn, 'artifacts', 'WHERE username = ? ORDER BY id', (username,))
    doc_links = [
        r for r in _in_rows(conn, 'artifact_docs', 'artifact_id', {r['id'] for r in items})
        if r['doc_id'] in live
    ]
    doc_links.sort(key=lambda r: (r['artifact_id'], r['doc_id']))
    return {'items': items, 'doc_links': doc_links}


def export_archive(username, browser_data, destination, *, sync_export=None):
    with closing(db.get_db()) as conn:
        conn.execute('BEGIN')
        tables = _snapshot(conn, username)
        chat_lists = _chat_lists(conn, username, tables)
        artifacts = _artifacts(conn, username, tables)
        notes = memory_notes.export_notes(conn, username)
        conn.rollback()
    if sync_export:
        sync_export.prepare(tables)
    docs = {r['id'] for r in tables['documents']}
    sessions = docs | {r['id'] for r in tables['compare_sessions']}
    files = {}
    expanded_bytes = 0
    with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
        def add(path, name):
            nonlocal expanded_bytes
            if sync_export:
                if not sync_export.include_file(name):
                    return
                name = sync_export.file_name(name)
            expanded_bytes += path.stat().st_size
            if expanded_bytes > MAX_EXPANDED_BYTES or len(files) >= MAX_FILES - 1:
                raise InvalidArchive('Backup exceeds supported size or file count limits.')
            if path.is_symlink() or not path.is_file():
                raise InvalidArchive('Document files must be regular files.')
            digest = hashlib.sha256()
            with path.open('rb') as source, archive.open(name, 'w', force_zip64=True) as target:
                while chunk := source.read(1024 * 1024):
                    digest.update(chunk)
                    target.write(chunk)
            files[name] = digest.hexdigest()
        for doc_id in sorted(sessions):
            if not SAFE_ID.fullmatch(doc_id):
                raise InvalidArchive('Invalid document identifier.')
            for label, root in (('library', library.LIBRARY_DIR), ('uploads', library.UPLOAD_DIR)):
                directory = Path(root) / doc_id
                if directory.is_symlink():
                    raise InvalidArchive('Document directory must not be a symbolic link.')
                if directory.exists():
                    for path in sorted(directory.rglob('*')):
                        if path.is_symlink():
                            raise InvalidArchive('Document files must not be symbolic links.')
                        if path.is_file() and path.name not in ('ai_session.json', 'conversation_id.txt'):
                            add(path, f'{label}/{doc_id}/{path.relative_to(directory).as_posix()}')
            for path in sorted(Path(cache.CACHE_DIR).glob(f'{doc_id}_*')):
                if path.is_file():
                    add(path, f'cache/{doc_id}/{path.name[len(doc_id):]}')
        for row in tables['documents']:
            if row.get('content_kind') == 'html_article':
                required = f"library/{row['id']}/article/article.json"
            else:
                required = f"library/{row['id']}/document.pdf"
            if sync_export:
                required = sync_export.file_name(required)
            if required not in files:
                raise InvalidArchive(f"Missing original file for {row['filename']}.")
            # Do not disclose source machine paths.
            row['pdf_path'] = ''
        for row in tables['reparse_previews']:
            row['staging_path'] = None
        manifest = {'format': FORMAT, 'version': VERSION,
                    'exported_at': datetime.now(timezone.utc).isoformat(),
                    'tables': tables, 'browser_data': filter_browser_data(browser_data, sessions, username, {r['id'] for r in tables['reading_sessions']}),
                    'system_settings': system_settings(), 'files': files,
                    # Not tables: versions that do not know these keys ignore them instead of refusing the backup.
                    'chat_lists': chat_lists,
                    'artifacts': artifacts, 'memory_notes': notes}
        if sync_export:
            manifest = sync_export.transform(manifest)
        payload = json.dumps(manifest, ensure_ascii=False).encode('utf-8')
        if len(payload) > MAX_MANIFEST_BYTES or expanded_bytes + len(payload) > MAX_EXPANDED_BYTES:
            raise InvalidArchive('Backup manifest exceeds supported size limits.')
        archive.writestr('manifest.json', payload)
    if hasattr(destination, 'stat') and destination.stat().st_size > MAX_ARCHIVE_BYTES:
        raise InvalidArchive('Backup exceeds the 4 GiB archive limit.')


def _read_archive(archive):
    entries = archive.infolist()
    names = [entry.filename for entry in entries]
    if len(entries) > MAX_FILES or len(set(names)) != len(names):
        raise InvalidArchive('Too many or duplicate archive entries.')
    if sum(entry.file_size for entry in entries) > MAX_EXPANDED_BYTES:
        raise InvalidArchive('Archive exceeds the expanded size limit.')
    for entry in entries:
        path = PurePosixPath(entry.filename)
        if (path.is_absolute() or '..' in path.parts or '\\' in entry.filename
                or ':' in entry.filename or entry.is_dir()
                or (entry.external_attr >> 16) & 0o170000 == 0o120000):
            raise InvalidArchive('Unsafe archive entry.')
    if 'manifest.json' not in names or archive.getinfo('manifest.json').file_size > MAX_MANIFEST_BYTES:
        raise InvalidArchive('Missing or oversized manifest.')
    manifest = json.loads(archive.read('manifest.json'))
    if not isinstance(manifest, dict) or manifest.get('format') != FORMAT or manifest.get('version') != VERSION:
        raise InvalidArchive('Unsupported backup format or version.')
    tables, files = manifest.get('tables'), manifest.get('files')
    required_tables = set(TABLES) - OPTIONAL_TABLES
    if (not isinstance(tables, dict) or not (required_tables <= set(tables) <= set(TABLES))
            or not isinstance(files, dict)):
        raise InvalidArchive('Invalid backup manifest.')
    for opt_table in OPTIONAL_TABLES:
        tables.setdefault(opt_table, [])
    if set(names) != set(files) | {'manifest.json'}:
        raise InvalidArchive('Archive file inventory does not match.')
    for rows in tables.values():
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise InvalidArchive('Invalid table data.')
    glossaries = [json.loads(row.get('glossary') or '{}') for row in tables['user_language_settings']]
    if not all(map(glossary.is_valid, [manifest.get('glossary', {}), *glossaries])):
        raise InvalidArchive('Invalid glossary.')
    if not memory_notes.is_valid(manifest.get('memory_notes', [])):
        raise InvalidArchive('Invalid memory notes.')
    browser = manifest.get('browser_data', {})
    if not isinstance(manifest.get('system_settings', {}), dict):
        raise InvalidArchive('Invalid system settings.')
    if not isinstance(browser, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in browser.items()):
        raise InvalidArchive('Invalid browser settings.')
    return manifest


def _insert(conn, table, row):
    columns = list(row)
    return conn.execute(f'INSERT INTO "{table}" ({",".join(chr(34) + c + chr(34) for c in columns)}) '
                        f'VALUES ({",".join("?" for _ in columns)})', [row[c] for c in columns]).lastrowid


def _remap_insight_references(kind, content, document_ids):
    """Remap known cache reference fields without replacing user/LLM prose.

    Primer cache rows live in page_insights; their citation graph is the only
    current insight schema containing cross-document identifiers. References to
    papers absent from the backup cannot be reopened and must not bind to a
    destination account's unrelated document with the same old ID.
    """
    if kind not in ('primer', 'primer_v2'):
        return content
    try:
        value = json.loads(content)
    except (TypeError, ValueError):
        return content
    graph = value.get('citation_graph') if isinstance(value, dict) else None
    if not isinstance(graph, dict) or not isinstance(graph.get('library'), list):
        return content
    graph['library'] = [
        {**item, 'doc_id': document_ids[item['doc_id']]}
        for item in graph['library']
        if isinstance(item, dict) and isinstance(item.get('doc_id'), str)
        and item['doc_id'] in document_ids
    ]
    return json.dumps(value, ensure_ascii=False)


def _remap_memory_sources(verification_json, document_ids, board_ids):
    """Remap the papers and boards that an answer looked up. One that is not here keeps its id, which names nothing."""
    if not isinstance(verification_json, str) or '"memory"' not in verification_json:
        return verification_json
    try:
        value = json.loads(verification_json)
    except ValueError:
        return verification_json
    sources = value.get('memory') if isinstance(value, dict) else None
    for source in sources if isinstance(sources, list) else ():
        if isinstance(source, dict) and isinstance(source.get('id'), str):
            source['id'] = (board_ids if source.get('kind') == 'board' else document_ids).get(source['id'], source['id'])
    return json.dumps(value, ensure_ascii=False)


_WB_MD_DOC_REF_RE = re.compile(r'\[\[([A-Za-z0-9_-]+)(#p\d+)?(\|[^\]]*)?\]\]')


def _remap_whiteboard_state(state_json, document_ids):
    """Remap document IDs embedded inside a whiteboard's JSON state on import."""
    try:
        state = json.loads(state_json)
    except (TypeError, ValueError):
        return state_json
    if not isinstance(state, dict):
        return state_json
    groups = state.get('groups')
    if isinstance(groups, dict):
        for group in groups.values():
            if isinstance(group, dict) and isinstance(group.get('docId'), str):
                if group['docId'] in document_ids:
                    group['docId'] = document_ids[group['docId']]
    items = state.get('items')
    if isinstance(items, dict):
        for item in items.values():
            if not isinstance(item, dict):
                continue
            for key in ('docId', 'sourceDocId'):
                if isinstance(item.get(key), str) and item[key] in document_ids:
                    item[key] = document_ids[item[key]]
            if item.get('type') == 'markdown' and isinstance(item.get('content'), str):
                item['content'] = _WB_MD_DOC_REF_RE.sub(
                    lambda m: f"[[{document_ids.get(m.group(1), m.group(1))}{m.group(2) or ''}{m.group(3) or ''}]]",
                    item['content'],
                )
            elif item.get('type') == 'matrix' and isinstance(item.get('rows'), list):
                for row in item['rows']:
                    if not isinstance(row, list):
                        continue
                    for idx, cell in enumerate(row):
                        if isinstance(cell, str):
                            row[idx] = _WB_MD_DOC_REF_RE.sub(
                                lambda m: f"[[{document_ids.get(m.group(1), m.group(1))}{m.group(2) or ''}{m.group(3) or ''}]]",
                                cell,
                            )
    return json.dumps(state, ensure_ascii=False, separators=(',', ':'))


_MAX_CHAT_UI_REMAP_DEPTH = 32
_DOC_REF_KEYS = ('doc_id', '_doc_id', 'left_doc_id', 'right_doc_id')
_DATA_EP_DOC_RE = re.compile(
    r'\s*data-ep-doc\s*=\s*(?:"([A-Za-z0-9_-]+)"|\'([A-Za-z0-9_-]+)\'|([A-Za-z0-9_-]+))',
    re.IGNORECASE,
)


def _remap_data_ep_doc_attrs(text, live_document_ids):
    """Remap or drop `data-ep-doc` attributes with SAFE_ID values inside HTML/JS strings."""
    if 'data-ep-doc' not in text.lower():
        return text

    def replace(match):
        raw_id = (match.group(1) if match.group(1) is not None
                  else match.group(2) if match.group(2) is not None
                  else match.group(3) or '').strip()
        mapped = live_document_ids.get(raw_id)
        if not mapped:
            return ''
        quote = '"' if match.group(1) is not None else "'" if match.group(2) is not None else '"'
        leading = match.group(0)[:len(match.group(0)) - len(match.group(0).lstrip())]
        return f'{leading}data-ep-doc={quote}{mapped}{quote}'

    return _DATA_EP_DOC_RE.sub(replace, text)


def _remap_chat_ui_doc_refs(obj, live_document_ids, _depth=0, *, drop_unknown=False):
    """Deep-remap known document reference keys inside a persisted A2UI surface."""
    if _depth > _MAX_CHAT_UI_REMAP_DEPTH:
        raise RecursionError("chat ui_payload exceeded max nesting depth")
    if isinstance(obj, list):
        return [_remap_chat_ui_doc_refs(item, live_document_ids, _depth + 1, drop_unknown=drop_unknown) for item in obj]
    if isinstance(obj, str):
        return _remap_data_ep_doc_attrs(obj, live_document_ids) if drop_unknown else obj
    if not isinstance(obj, dict):
        return obj
    out = {}
    for k, v in obj.items():
        if k in _DOC_REF_KEYS:
            if isinstance(v, str) and v.strip():
                mapped = live_document_ids.get(v.strip())
                if mapped is not None:
                    out[k] = mapped
                elif not drop_unknown:
                    # Map live doc IDs; replace unknown/foreign IDs with an unowned sentinel
                    # so compile_and_validate_surface drops or clears stale links.
                    out[k] = '__unowned_import_doc__'
                # When drop_unknown=True, omit unknown/deleted doc ref keys instead of storing a sentinel.
            else:
                out[k] = v
        elif k == 'doc_ids' and isinstance(v, list):
            out[k] = [
                live_document_ids[d.strip()]
                for d in v
                if isinstance(d, str) and d.strip() in live_document_ids
            ]
        else:
            out[k] = _remap_chat_ui_doc_refs(v, live_document_ids, _depth + 1, drop_unknown=drop_unknown)
    return out


def _remap_and_validate_chat_ui(ui_payload_json, *, live_document_ids, total_pages_by_new_doc, default_doc_id=None):
    """Remap document IDs and strictly re-validate imported chats.ui_payload."""
    if not ui_payload_json or not isinstance(ui_payload_json, str):
        return None
    try:
        parsed = json.loads(ui_payload_json)
    except (TypeError, ValueError, RecursionError):
        return None
    if not isinstance(parsed, dict):
        return None
    try:
        remapped = _remap_chat_ui_doc_refs(parsed, live_document_ids)
    except RecursionError:
        return None
    # Normalize Table row _doc_id / _page_num back to doc_id / page_num before re-compilation
    for comp in remapped.get('components') or []:
        if isinstance(comp, dict) and comp.get('type') == 'Table' and isinstance(comp.get('rows'), list):
            for r in comp['rows']:
                if isinstance(r, dict):
                    if '_doc_id' in r and 'doc_id' not in r:
                        r['doc_id'] = r.pop('_doc_id')
                    if '_page_num' in r and 'page_num' not in r:
                        r['page_num'] = r.pop('_page_num')
    from services.a2ui_protocol import compile_and_validate_surface_dict
    validated = compile_and_validate_surface_dict(
        remapped,
        surface_id=str(remapped.get('surfaceId') or 'imported'),
        allowed_doc_ids=set(live_document_ids.values()),
        total_pages_by_doc=total_pages_by_new_doc,
        default_doc_id=default_doc_id,
        allow_sandbox_visual=True,
    )
    if not validated:
        return None
    return json.dumps(validated, ensure_ascii=False, sort_keys=True)


def _remap_paper2code_chat_code_ref(code_ref_json, concept_ids):
    """Remap Paper2Code concept IDs embedded inside paper2code_chats.code_ref_json."""
    if not code_ref_json:
        return code_ref_json
    try:
        ref = json.loads(code_ref_json)
    except (TypeError, ValueError):
        return code_ref_json
    if not isinstance(ref, dict):
        return code_ref_json
    changed = False
    for key in ('concept_id', 'p2c_concept_id'):
        old_cid = ref.get(key)
        if isinstance(old_cid, str) and old_cid in concept_ids:
            ref[key] = concept_ids[old_cid]
            changed = True
    if not changed:
        return code_ref_json
    return json.dumps(ref, ensure_ascii=False, separators=(',', ':'))


def _remap_artifact_payload(payload_json, live_document_ids):
    """Remap or drop document IDs embedded inside an artifact's payload JSON without inserting sentinels."""
    if not payload_json or not isinstance(payload_json, str):
        return payload_json
    try:
        parsed = json.loads(payload_json)
    except (TypeError, ValueError, RecursionError):
        return payload_json
    if not isinstance(parsed, dict):
        return payload_json
    try:
        remapped = _remap_chat_ui_doc_refs(parsed, live_document_ids, drop_unknown=True)
    except RecursionError:
        return payload_json
    if remapped == parsed:
        return payload_json
    return json.dumps(remapped, sort_keys=True, ensure_ascii=False)


def _restore_artifacts(conn, artifacts, username, documents, conversations, chats, *, sync_context=None):
    """Restore Artifacts Vault rows and document links; drop unmapped doc links and clear missing source refs."""
    if not isinstance(artifacts, dict):
        return {}
    artifact_ids = {}
    for row in artifacts.get('items', []):
        if not isinstance(row, dict):
            continue
        old_id = row.get('id')
        if not isinstance(old_id, str) or not SAFE_ID.fullmatch(old_id) or old_id in artifact_ids:
            raise InvalidArchive('Invalid or duplicate artifact identifier.')
        new_id = sync_context.local_id('artifacts', old_id) if sync_context else f'art_{uuid.uuid4().hex[:24]}'
        artifact_ids[old_id] = new_id
        if sync_context:
            sync_context.record('artifacts', old_id, new_id)
        old_conv = row.get('source_conversation_id')
        new_conv = conversations.get(old_conv) if isinstance(old_conv, str) else None
        old_msg = row.get('source_message_id')
        new_msg = chats.get(old_msg) if old_msg is not None and not isinstance(old_msg, bool) else None
        pin = row.get('pin_order')
        pin_order = pin if isinstance(pin, int) and not isinstance(pin, bool) else None
        conn.execute(
            '''INSERT INTO artifacts (
                   id, username, title, caption, artifact_kind, source_kind,
                   source_conversation_id, source_message_id, document_mode,
                   payload_json, payload_hash, pin_order, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            (
                new_id,
                username,
                str(row.get('title') or ''),
                str(row.get('caption') or ''),
                str(row.get('artifact_kind') or 'a2ui'),
                str(row.get('source_kind') or 'manual'),
                new_conv,
                new_msg,
                str(row.get('document_mode') or 'research'),
                _remap_artifact_payload(row.get('payload_json') or '{}', documents),
                str(row.get('payload_hash') or ''),
                pin_order,
                str(row.get('created_at') or ''),
                str(row.get('updated_at') or ''),
            ),
        )
    for link in artifacts.get('doc_links', []):
        if not isinstance(link, dict):
            continue
        old_aid, old_doc = link.get('artifact_id'), link.get('doc_id')
        if old_aid in artifact_ids and old_doc in documents:
            conn.execute(
                'INSERT OR IGNORE INTO artifact_docs (artifact_id, doc_id) VALUES (?, ?)',
                (artifact_ids[old_aid], documents[old_doc]),
            )
    return artifact_ids


def _restore_chat_lists(conn, lists, username, documents, conversations):
    """AI Chats list state. Rows about papers or chats outside the backup are left out."""
    if not isinstance(lists, dict):
        return
    for row in lists.get('chat_paper_groups', []):
        if row['doc_id'] in documents:
            pin = row['pin_order'] if isinstance(row['pin_order'], int) else None
            conn.execute('INSERT INTO chat_paper_groups (username, doc_id, title, pin_order, locked) VALUES (?, ?, ?, ?, ?)',
                         (username, documents[row['doc_id']], str(row['title']), pin, int(bool(row['locked']))))
    for row in lists.get('conversation_docs', []):
        if row['conversation_id'] in conversations:
            conn.execute('INSERT OR IGNORE INTO conversation_docs (conversation_id, doc_id) VALUES (?, ?)',
                         (conversations[row['conversation_id']], documents.get(row['doc_id'], DELETED_PAPER)))


def import_archive(username, source, *, preserve_user_settings=False, sync_context=None):
    """Validate and stage before writing. On failure roll back DB and new files."""
    published = []
    try:
        with zipfile.ZipFile(source) as archive, tempfile.TemporaryDirectory(prefix='easypaper-import-') as temp, closing(db.get_db()) as conn:
            manifest = _read_archive(archive)
            tables = manifest['tables']
            for table, rows in tables.items():
                schema = list(conn.execute(f'PRAGMA table_info("{table}")'))
                columns = {r['name'] for r in schema}
                required = {r['name'] for r in schema if r['pk'] or (r['notnull'] and r['dflt_value'] is None)}
                if any(not required <= set(row) or not set(row) <= columns for row in rows):
                    raise InvalidArchive('Backup uses an unsupported database schema.')
            maps = {}
            for table in (
                'documents', 'folders', 'document_tasks', 'reparse_previews',
                'reading_sessions', 'research_whiteboards',
                'paper2code_concepts', 'paper2code_comments', 'conversations',
                'pending_imports',
            ):
                mapping = {}
                for row in tables.get(table, []):
                    old = row['id']
                    if not isinstance(old, str) or not SAFE_ID.fullmatch(old) or old in mapping:
                        raise InvalidArchive('Invalid or duplicate identifier.')
                    mapping[old] = sync_context.local_id(table, old) if sync_context else uuid.uuid4().hex
                maps[table] = mapping
            docs = maps['documents']
            document_count = len(docs)
            file_sessions = set(docs)
            live_document_ids = dict(docs)
            total_pages_by_new_doc = {
                live_document_ids[r['id']]: int(r.get('total_pages') or 0)
                for r in tables.get('documents', [])
                if r.get('id') in live_document_ids
            }
            live_new_doc_ids = set(live_document_ids.values())

            def map_document_id(old):
                if not isinstance(old, str) or not SAFE_ID.fullmatch(old):
                    raise InvalidArchive('Invalid historical document identifier.')
                if old not in docs:
                    docs[old] = sync_context.local_id('documents', old) if sync_context else uuid.uuid4().hex
                return docs[old]

            compare = {}
            for row in tables['compare_sessions']:
                old_ids = json.loads(row['doc_ids'])
                if not isinstance(old_ids, list) or not old_ids:
                    raise InvalidArchive('Invalid comparison document list.')
                if not isinstance(row['id'], str) or not SAFE_ID.fullmatch(row['id']) or row['id'] in docs or row['id'] in compare:
                    raise InvalidArchive('Invalid comparison identifier.')
                ids = [map_document_id(doc_id) for doc_id in old_ids]
                compare[row['id']] = 'cmp_' + hashlib.sha256(':'.join(sorted(ids)).encode()).hexdigest()[:20]
                if sync_context:
                    sync_context.record('compare_sessions', row['id'], compare[row['id']])
                row['doc_ids'] = json.dumps(ids)
            maps['compare_sessions'] = compare
            file_sessions.update(compare)
            # A whiteboard conversation goes with its board; drop it and its messages when the board is absent.
            orphans = {r['id'] for r in tables.get('conversations', [])
                       if r['kind'] == 'whiteboard' and r['target'] not in maps['research_whiteboards']}
            if orphans:
                tables['conversations'] = [r for r in tables['conversations'] if r['id'] not in orphans]
                tables['chats'] = [r for r in tables['chats']
                                   if r['doc_id'] not in orphans and r.get('conversation_id') not in orphans]
                kept = {r['id'] for r in tables['chats']}
                for table, column in (('chat_evidence', 'answer_message_id'), ('question_papers', 'chat_id'),
                                      ('question_concepts', 'chat_id')):
                    tables[table] = [r for r in tables.get(table, []) if r[column] in kept]
            sessions = {**docs, **compare, **maps['conversations']}
            # Deleted documents may still have reading history. Give those IDs one
            # consistent mapping without recreating deleted documents.
            for table in USER_TABLES:
                for row in tables.get(table, []):
                    old = row.get('paper_id', row.get('doc_id'))
                    if old and old not in sessions:
                        sessions[old] = map_document_id(old)
            # Validate every file path against IDs declared in the manifest.
            staged = []
            for name, checksum in manifest['files'].items():
                parts = PurePosixPath(name).parts
                if len(parts) < 3 or parts[0] not in ('library', 'uploads', 'cache') or parts[1] not in file_sessions:
                    raise InvalidArchive('Unrecognized document file.')
                label, old = parts[:2]
                new = sessions[old]
                roots = {'library': library.LIBRARY_DIR, 'uploads': library.UPLOAD_DIR, 'cache': cache.CACHE_DIR}
                if label == 'cache':
                    if len(parts) != 3 or not parts[2].startswith('_'):
                        raise InvalidArchive('Invalid cache file.')
                    target = Path(roots[label]) / (new + parts[2])
                else:
                    target = Path(roots[label]) / new / Path(*parts[2:])
                path = Path(temp) / str(len(staged))
                digest = hashlib.sha256()
                with archive.open(name) as src, path.open('wb') as dst:
                    while chunk := src.read(1024 * 1024):
                        digest.update(chunk)
                        dst.write(chunk)
                if digest.hexdigest() != checksum:
                    raise InvalidArchive('Backup file checksum mismatch.')
                staged.append((path, target, label, new))
            for row in tables['documents']:
                filename = 'article/article.json' if row.get('content_kind') == 'html_article' else 'document.pdf'
                if f"library/{row['id']}/{filename}" not in manifest['files']:
                    raise InvalidArchive('Backup is missing an original document.')
            conn.execute('BEGIN IMMEDIATE')
            if sync_context:
                sync_context.begin(conn, maps, staged, tables)
            # Concepts are shared; reuse by normalized name, never replace others' rows.
            maps['concepts'] = {}
            for row in tables['concepts']:
                old = row['id']
                existing = conn.execute('SELECT id FROM concepts WHERE normalized_name=?', (row['normalized_name'],)).fetchone()
                maps['concepts'][old] = existing['id'] if existing else _insert(conn, 'concepts', {k: v for k, v in row.items() if k != 'id'})
            maps['chats'] = {}
            maps['receipts'] = {row['request_id']: (sync_context.local_id('receipts', row['request_id']) if sync_context else uuid.uuid4().hex)
                                for row in tables['reading_time_receipts']}
            order = ('documents', 'compare_sessions', 'folders', 'chats', 'document_tasks', 'reading_sessions',
                     *[t for t in TABLES if t not in ('documents', 'compare_sessions', 'folders', 'chats', 'document_tasks', 'reading_sessions', 'concepts')])
            for table in order:
                rows = tables.get(table, [])
                if table == 'chats':
                    # Sync manifests order rows by shared id; messages must keep their conversation order.
                    rows = sorted(rows, key=lambda row: row.get('created_at') or '')
                for original in rows:
                    row = dict(original)
                    old_id = row.get('id')
                    if 'username' in row:
                        row['username'] = username
                    if table in maps and table != 'chats':
                        row['id'] = maps[table][old_id]
                    elif 'id' in row:
                        del row['id']
                    for column, mapping in (
                        ('doc_id', sessions), ('doc_id_a', docs), ('doc_id_b', docs),
                        ('paper_id', docs), ('folder_id', maps['folders']),
                        ('parent_id', maps['folders']), ('task_id', maps['document_tasks']),
                        ('chat_id', maps['chats']), ('answer_message_id', maps['chats']),
                        ('concept_id', maps['concepts']), ('concept_id_a', maps['concepts']),
                        ('concept_id_b', maps['concepts']), ('source_session_id', maps['reading_sessions']),
                        ('p2c_concept_id', maps['paper2code_concepts']),
                        ('conversation_id', maps['conversations']),
                    ):
                        if column in row and row[column] is not None:
                            # Historical reading rows can outlive permanently deleted documents.
                            if column in ('paper_id', 'doc_id') and table in USER_TABLES:
                                row[column] = mapping.setdefault(row[column], uuid.uuid4().hex)
                            else:
                                row[column] = mapping[row[column]]
                    if table == 'page_insights':
                        row['content'] = _remap_insight_references(row['kind'], row['content'], live_document_ids)
                    if table == 'research_whiteboards':
                        row['state_json'] = _remap_whiteboard_state(row.get('state_json'), live_document_ids)
                    if table == 'chats' and row.get('ui_payload') is not None:
                        chat_default_doc = row['doc_id'] if row.get('doc_id') in live_new_doc_ids else None
                        row['ui_payload'] = _remap_and_validate_chat_ui(
                            row.get('ui_payload'),
                            live_document_ids=live_document_ids,
                            total_pages_by_new_doc=total_pages_by_new_doc,
                            default_doc_id=chat_default_doc,
                        )
                    if table in CONVERSATION_MESSAGE_TABLES:
                        row['evidence_verification'] = _remap_memory_sources(
                            row.get('evidence_verification'), live_document_ids, maps['research_whiteboards'])
                    if table == 'conversations':
                        if row.get('legacy'):
                            continue
                        if row['kind'] in ('document', 'paper2code'):
                            row['target'] = docs[row['target']]
                            row['session_key'] = f"{row['target']}/conv/{row['id']}"
                        else:
                            if row['kind'] == 'whiteboard':
                                row['target'] = maps['research_whiteboards'][row['target']]
                            elif row['kind'] == 'compare':
                                row['target'] = compare_target(map_document_id(doc) for doc in row['target'].split(','))
                            row['session_key'] = f"conv_{row['id']}"
                    if table == 'paper2code_chats':
                        row['code_ref_json'] = _remap_paper2code_chat_code_ref(
                            row.get('code_ref_json'), maps['paper2code_concepts']
                        )
                    if table == 'documents':
                        filename = 'article/article.json' if row.get('content_kind') == 'html_article' else 'document.pdf'
                        row['pdf_path'] = str(Path(library.LIBRARY_DIR) / row['id'] / filename)
                    if table == 'reparse_previews':
                        row['staging_path'] = None
                        row['status'] = 'cancelled'
                    if table in ('document_tasks', 'document_task_pages') and row.get('status') in ('queued', 'running', 'retry_wait'):
                        row['status'] = 'cancelled'
                    if table == 'paper2code_projects':
                        if row.get('status') == 'generating':
                            row['status'] = 'failed'
                        row['active_task_id'] = None
                    if table == 'paper2code_eligibility' and row.get('status') in ('pending', 'running'):
                        row['status'] = 'failed'
                    if table in ('user_workspace_settings', 'user_language_settings', 'user_reading_profiles'):
                        if preserve_user_settings:
                            continue
                        if table == 'user_language_settings' and 'glossary' not in row:
                            # A backup from before the glossary existed must not erase the current one.
                            kept = conn.execute('SELECT glossary FROM user_language_settings WHERE username=?', (username,)).fetchone()
                            row['glossary'] = kept['glossary'] if kept else None
                        conn.execute(f'DELETE FROM "{table}" WHERE username=?', (username,))
                    if table == 'reading_time_receipts':
                        row['request_id'] = maps['receipts'][row['request_id']]
                    if table == 'concept_edges':
                        row['concept_id_a'], row['concept_id_b'] = sorted((row['concept_id_a'], row['concept_id_b']))
                        if conn.execute('SELECT 1 FROM concept_edges WHERE concept_id_a=? AND concept_id_b=?', (row['concept_id_a'], row['concept_id_b'])).fetchone():
                            continue
                    inserted = _insert(conn, table, row)
                    if sync_context and old_id is not None:
                        sync_context.record(table, old_id, row.get('id', inserted))
                    if table == 'chats':
                        maps['chats'][old_id] = inserted
            if sync_context and 'chat_lists' in manifest:
                conn.execute('DELETE FROM chat_paper_groups WHERE username = ?', (username,))
                # Links to papers that are gone stay: a server of an older version leaves them out of its answer.
                conn.executemany('DELETE FROM conversation_docs WHERE conversation_id = ? AND doc_id IN (SELECT id FROM documents)',
                                 [(conversation,) for conversation in sync_context.old_conversations])
            _restore_chat_lists(conn, manifest.get('chat_lists'), username, live_document_ids, maps['conversations'])
            if sync_context and 'artifacts' in manifest:
                conn.execute(
                    'DELETE FROM artifact_docs WHERE artifact_id IN (SELECT id FROM artifacts WHERE username = ?)',
                    (username,),
                )
                conn.execute('DELETE FROM artifacts WHERE username = ?', (username,))
            _restore_artifacts(
                conn, manifest.get('artifacts'), username,
                live_document_ids, maps['conversations'], maps['chats'],
                sync_context=sync_context,
            )
            if 'memory_notes' in manifest:
                memory_notes.restore_notes(conn, username, manifest['memory_notes'], replace=bool(sync_context))
            if sync_context:
                if 'glossary' in manifest:
                    db.db_write_glossary(conn, username, manifest['glossary'])
                sync_context.move_old_files()
            for path, target, label, new in staged:
                root = target if label == 'cache' else Path(library.LIBRARY_DIR if label == 'library' else library.UPLOAD_DIR) / new
                if root not in published:
                    if root.exists():
                        raise InvalidArchive('Import destination already exists.')
                    published.append(root)
                target.parent.mkdir(parents=True, exist_ok=True)
                with path.open('rb') as src, target.open('xb') as dst:
                    shutil.copyfileobj(src, dst)
            if sync_context:
                sync_context.checkpoint(conn, maps)
            conn.commit()
            if sync_context:
                sync_context.finish()
            return {'documents': document_count, 'id_map': {**sessions, **maps['folders'], **maps['reading_sessions'], **maps['receipts'], **maps['research_whiteboards'], **maps['pending_imports']},
                    'browser_data': manifest.get('browser_data', {}),
                    'system_settings': {k: v for k, v in manifest.get('system_settings', {}).items() if k in SYSTEM_KEYS and isinstance(v, str)}}
    except Exception as exc:
        for path in reversed(published):
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink(missing_ok=True)
        if sync_context:
            sync_context.rollback()
        if isinstance(exc, (KeyError, TypeError, ValueError, sqlite3.IntegrityError, zipfile.BadZipFile, RuntimeError, NotImplementedError)):
            raise InvalidArchive('Invalid or incompatible backup: ' + str(exc)) from exc
        raise


SYSTEM_KEYS = ('ollama_host', 'trans_provider', 'trans_model', 'chat_provider', 'chat_model',
               'default_ai_provider', 'default_ai_model', 'analysis_provider', 'analysis_model',
               'library_provider', 'library_model', 'whiteboard_provider', 'whiteboard_model',
               'paper2code_provider', 'paper2code_model', 'figure_provider', 'figure_model',
               'openalex_mailto', 'pdf_parser_engine',
               'translation_prompt_template', 'translation_prompt_editor')
DOC_STORAGE_PREFIXES = (
    'easypaper_annotations_', 'easypaper_memos_all_hidden_', 'easypaper_memos_',
    'easypaper_chat_quote_images_', 'easypaper_suggested_questions_',
    'easypaper_annotation_sync_queue_annotations_', 'easypaper_annotation_sync_queue_memos_',
    'easypaper_annotation_sync_meta_annotations_', 'easypaper_annotation_sync_meta_memos_',
)


def system_settings():
    import config
    return {key: getattr(config, 'get_' + key)() for key in SYSTEM_KEYS}


def filter_browser_data(data, sessions, username, reading_sessions=()):
    from urllib.parse import quote
    result = {}
    for key, value in data.items():
        if not isinstance(key, str) or not isinstance(value, str):
            continue
        if any(word in key.lower() for word in ('password', 'token', 'secret', 'api_key', 'credential')):
            continue
        prefix = next((p for p in DOC_STORAGE_PREFIXES if key.startswith(p)), None)
        if prefix:
            if key[len(prefix):] in sessions:
                result[key] = value
        elif key.startswith('easypaper_reading_time:'):
            if key.split(':')[1] == quote(username, safe="~()*!.'-"):
                result[key] = value
        elif key.startswith('easypaper_workspace_v1:'):
            if len(key.split(':')) == 4 and key.split(':')[2] == quote(username, safe="~()*!.'-"):
                result[key] = value
        elif key == 'easypaper_library_favorites':
            try:
                result[key] = json.dumps([item for item in json.loads(value) if item in sessions])
            except (ValueError, TypeError):
                pass
        elif key == 'easypaper_reading_heartbeat_offline_queue':
            try:
                result[key] = json.dumps([item for item in json.loads(value)
                                          if (item.get('payload') or item).get('paperId') in sessions
                                          and (item.get('payload') or item).get('sessionId') in reading_sessions])
            except (ValueError, TypeError, AttributeError):
                pass
        elif key.startswith('easypaper_') and key != 'easypaper_annotation_sync_client_id':
            result[key] = value
        elif key in ('trans-pane-width', 'trans-pane-collapsed'):
            result[key] = value
    return result
