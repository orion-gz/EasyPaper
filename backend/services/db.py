import sqlite3
import os
import json
import re
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Tuple

from services.glossary import merge as merge_glossary

# DB_PATH 환경변수가 있으면 그대로 쓰고(Docker 등에서 데이터 볼륨 경로로
# 지정), 없으면 기존과 동일하게 backend/의 부모 기준 경로를 그대로 쓴다.
DB_PATH = os.getenv("DB_PATH") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "easypaper.db")

def get_db():
    # busy_timeout: 번역 잡이 쓰기 커넥션을 잡고 있는 동안(db_save_translation)
    # 라이브러리 목록 등 읽기 커넥션이 "database is locked"로 즉시 실패하지
    # 않고 잠깐 대기하도록 한다. journal_mode는 커넥션 단위가 아니라 DB
    # 파일에 영속되는 설정이라 init_db()에서 한 번만 WAL로 전환해두면 된다.
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn

def init_db():
    """데이터베이스 테이블을 생성하고 기본 사용자를 설정합니다."""
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    
    with get_db() as conn:
        cursor = conn.cursor()
        
        # 1. users 테이블
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            username TEXT PRIMARY KEY,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """)
        
        # 2. documents 테이블
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            filename TEXT NOT NULL,
            pdf_path TEXT NOT NULL,
            total_pages INTEGER NOT NULL,
            metadata TEXT,
            document_mode TEXT NOT NULL DEFAULT 'research',
            document_type TEXT NOT NULL DEFAULT 'research_paper',
            mode_schema_version INTEGER NOT NULL DEFAULT 1,
            source_language TEXT NOT NULL DEFAULT 'auto',
            classification_status TEXT NOT NULL DEFAULT 'confirmed',
            classification_result TEXT,
            classification_error TEXT,
            detected_source_language TEXT NOT NULL DEFAULT 'und',
            source_language_confidence REAL,
            preferred_target_language TEXT,
            processing_policy TEXT NOT NULL DEFAULT 'inherit',
            content_revision INTEGER NOT NULL DEFAULT 1,
            parser_engine TEXT NOT NULL DEFAULT 'pymupdf',
            parser_version TEXT,
            source_origin TEXT NOT NULL DEFAULT 'local',
            content_kind TEXT NOT NULL DEFAULT 'pdf',
            source_url TEXT,
            canonical_url TEXT,
            fetched_at TEXT,
            content_schema_version INTEGER NOT NULL DEFAULT 1,
            content_unit_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)
        
        # 3. translations 테이블
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS translations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            suffix TEXT NOT NULL,
            content_revision INTEGER NOT NULL DEFAULT 1,
            translation TEXT NOT NULL,
            saved_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            UNIQUE(doc_id, page_num, suffix, content_revision)
        )
        """)
        
        # 4. chats 테이블 (채팅 내역)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS chats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            content_revision INTEGER NOT NULL DEFAULT 1,
            evidence_verification TEXT,
            ui_payload TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)

        # 5. page_insights 테이블 (페이지별 키워드/단어 설명, 요약 캐시)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS page_insights (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            kind TEXT NOT NULL,
            suffix TEXT NOT NULL,
            content_revision INTEGER NOT NULL DEFAULT 1,
            content TEXT NOT NULL,
            saved_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            UNIQUE(doc_id, page_num, kind, suffix, content_revision)
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS document_tasks (
            id TEXT PRIMARY KEY,
            doc_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            options TEXT NOT NULL DEFAULT '{}',
            attempt_count INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 3,
            last_error_code TEXT,
            next_retry_at TEXT,
            cancel_requested INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS document_task_pages (
            task_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            attempt_count INTEGER NOT NULL DEFAULT 0,
            last_error_code TEXT,
            next_retry_at TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (task_id, page_num),
            FOREIGN KEY (task_id) REFERENCES document_tasks (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_document_tasks_doc ON document_tasks(doc_id, created_at DESC)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_document_tasks_recovery ON document_tasks(status, next_retry_at)")


        cursor.execute("""
        CREATE TABLE IF NOT EXISTS parsing_diagnostics (
            doc_id TEXT NOT NULL,
            content_revision INTEGER NOT NULL,
            parser_engine TEXT NOT NULL,
            parser_version TEXT,
            report TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (doc_id, content_revision),
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS reparse_previews (
            id TEXT PRIMARY KEY,
            doc_id TEXT NOT NULL,
            candidate_engine TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            source_revision INTEGER NOT NULL,
            source_pdf_fingerprint TEXT,
            staging_path TEXT,
            current_report TEXT,
            candidate_report TEXT,
            last_error_code TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reparse_previews_doc ON reparse_previews(doc_id, created_at DESC)")
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS chat_evidence (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            answer_message_id INTEGER NOT NULL,
            doc_id TEXT NOT NULL,
            evidence_id TEXT NOT NULL,
            content_revision INTEGER NOT NULL,
            page_num INTEGER NOT NULL,
            section TEXT,
            quote TEXT NOT NULL,
            translation_quote TEXT,
            char_start INTEGER,
            char_end INTEGER,
            occurrence INTEGER NOT NULL DEFAULT 1,
            bbox TEXT,
            verification TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (answer_message_id) REFERENCES chats (id) ON DELETE CASCADE,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            UNIQUE(answer_message_id, evidence_id)
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_chat_evidence_answer ON chat_evidence(answer_message_id)")

        # 문서 채팅용 페이지·문단 전문 검색 인덱스. PDF 원문을 문단 단위로
        # 저장해 재시작 후에도 후반부 질문을 검색할 수 있다.
        try:
            cursor.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
                doc_id UNINDEXED, page_num UNINDEXED, ordinal UNINDEXED,
                section, content, tokenize='unicode61'
            )
            """)
        except sqlite3.OperationalError:
            # 일부 최소 SQLite 빌드에서는 FTS5가 빠질 수 있다. 채팅은
            # context_retrieval의 메모리 어휘 중첩 폴백으로 계속 동작한다.
            pass

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS document_mode_metrics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            event TEXT NOT NULL,
            document_mode TEXT,
            document_type TEXT,
            status TEXT,
            duration_ms INTEGER,
            numeric_value REAL,
            created_at TEXT NOT NULL
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_document_mode_metrics_scope ON document_mode_metrics(username, event, created_at)")

        # documents 테이블 동적 스키마 마이그레이션 (is_deleted 컬럼 추가)
        try:
            cursor.execute("ALTER TABLE documents ADD COLUMN is_deleted INTEGER DEFAULT 0")
        except sqlite3.OperationalError:
            pass

        for column_sql in (
            "ALTER TABLE documents ADD COLUMN document_mode TEXT NOT NULL DEFAULT 'research'",
            "ALTER TABLE documents ADD COLUMN document_type TEXT NOT NULL DEFAULT 'research_paper'",
            "ALTER TABLE documents ADD COLUMN mode_schema_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN source_language TEXT NOT NULL DEFAULT 'auto'",
            "ALTER TABLE documents ADD COLUMN classification_status TEXT NOT NULL DEFAULT 'confirmed'",
            "ALTER TABLE documents ADD COLUMN classification_result TEXT",
            "ALTER TABLE documents ADD COLUMN classification_error TEXT",
            "ALTER TABLE documents ADD COLUMN detected_source_language TEXT NOT NULL DEFAULT 'und'",
            "ALTER TABLE documents ADD COLUMN source_language_confidence REAL",
            "ALTER TABLE documents ADD COLUMN preferred_target_language TEXT",
            "ALTER TABLE documents ADD COLUMN processing_policy TEXT NOT NULL DEFAULT 'inherit'",
            "ALTER TABLE documents ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN parser_engine TEXT NOT NULL DEFAULT 'pymupdf'",
            "ALTER TABLE documents ADD COLUMN parser_version TEXT",
            "ALTER TABLE documents ADD COLUMN source_origin TEXT NOT NULL DEFAULT 'local'",
            "ALTER TABLE documents ADD COLUMN content_kind TEXT NOT NULL DEFAULT 'pdf'",
            "ALTER TABLE documents ADD COLUMN source_url TEXT",
            "ALTER TABLE documents ADD COLUMN canonical_url TEXT",
            "ALTER TABLE documents ADD COLUMN fetched_at TEXT",
            "ALTER TABLE documents ADD COLUMN content_schema_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN content_unit_count INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                cursor.execute(column_sql)
            except sqlite3.OperationalError:
                pass


        cursor.execute("UPDATE documents SET content_unit_count = total_pages WHERE content_unit_count = 0")

        for column_sql in (
            "ALTER TABLE translations ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE page_insights ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE chats ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE chats ADD COLUMN evidence_verification TEXT",
            "ALTER TABLE chats ADD COLUMN ui_payload TEXT",
            # 대화(conversations) 단위 기록. NULL이면 그 문서의 legacy 대화다.
            "ALTER TABLE chats ADD COLUMN conversation_id TEXT",
        ):
            try:
                cursor.execute(column_sql)
            except sqlite3.OperationalError:
                pass

        try:
            cursor.execute("ALTER TABLE reparse_previews ADD COLUMN source_pdf_fingerprint TEXT")
        except sqlite3.OperationalError:
            pass

        try:
            cursor.execute("ALTER TABLE chat_evidence ADD COLUMN translation_quote TEXT")
        except sqlite3.OperationalError:
            pass

        def migrate_revision_unique(table: str, create_sql: str, copy_columns: str) -> None:
            schema_row = cursor.execute(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
            ).fetchone()
            normalized = re.sub(r"\s+", "", (schema_row["sql"] if schema_row else "").lower())
            if "content_revision)" in normalized and (
                "unique(doc_id,page_num,suffix,content_revision)" in normalized
                or "unique(doc_id,page_num,kind,suffix,content_revision)" in normalized
            ):
                return
            old_table = f"{table}_pre_revision"
            cursor.execute(f"ALTER TABLE {table} RENAME TO {old_table}")
            cursor.execute(create_sql)
            cursor.execute(
                f"INSERT INTO {table} ({copy_columns}) SELECT {copy_columns} FROM {old_table}"
            )
            cursor.execute(f"DROP TABLE {old_table}")

        migrate_revision_unique(
            "translations",
            """CREATE TABLE translations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id TEXT NOT NULL,
                page_num INTEGER NOT NULL,
                suffix TEXT NOT NULL,
                content_revision INTEGER NOT NULL DEFAULT 1,
                translation TEXT NOT NULL,
                saved_at TEXT NOT NULL,
                FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
                UNIQUE(doc_id, page_num, suffix, content_revision)
            )""",
            "id, doc_id, page_num, suffix, content_revision, translation, saved_at",
        )
        migrate_revision_unique(
            "page_insights",
            """CREATE TABLE page_insights (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id TEXT NOT NULL,
                page_num INTEGER NOT NULL,
                kind TEXT NOT NULL,
                suffix TEXT NOT NULL,
                content_revision INTEGER NOT NULL DEFAULT 1,
                content TEXT NOT NULL,
                saved_at TEXT NOT NULL,
                FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
                UNIQUE(doc_id, page_num, kind, suffix, content_revision)
            )""",
            "id, doc_id, page_num, kind, suffix, content_revision, content, saved_at",
        )

        # chats 테이블 동적 스키마 마이그레이션 (graph_synced_at 컬럼 추가).
        # 질문이 어떤 Concept과도 매칭되지 않는 것은 정상 케이스라
        # question_concepts에 행이 없다는 사실만으로는 "아직 처리 안 됨"과
        # "처리했지만 매칭 결과 없음"을 구분할 수 없다 - documents.metadata의
        # graph_synced_at과 동일한 목적의 처리 완료 마커.
        try:
            cursor.execute("ALTER TABLE chats ADD COLUMN graph_synced_at TEXT")
        except sqlite3.OperationalError:
            pass

        # 6. app_meta 테이블 (자동 업데이트 확인 주기/마지막 확인 시각/마지막으로
        #    "업데이트 완료" 알림을 보여준 버전 등, 자주 바뀌는 앱 내부 상태를
        #    저장하는 범용 key-value 테이블)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS app_meta (
            key   TEXT PRIMARY KEY,
            value TEXT
        )
        """)

        # 7. compare_sessions 테이블 (논문 비교 채팅 세션 id ↔ 비교 대상 문서
        #    id 목록 매핑). chats.doc_id에 쓰이는 "cmp_"+hash 값은 원본
        #    doc_ids 조합을 역산할 수 없는 단방향 해시라서, 라이브러리에서
        #    "이 비교 세션이 어떤 논문들의 비교인지"를 보여주려면 이 매핑을
        #    별도로 저장해둬야 한다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS compare_sessions (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            doc_ids TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """)

        # 8. concepts / paper_concepts 테이블 (지식 그래프의 개념 노드, 다대다).
        #    LLM이 뽑는 개념명 표기가 들쭉날쭉하므로 normalized_name(소문자+trim)
        #    으로만 얕게 중복 제거한다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS concepts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            normalized_name TEXT NOT NULL UNIQUE,
            kind TEXT,
            created_at TEXT NOT NULL
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_concepts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            concept_id INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            FOREIGN KEY (concept_id) REFERENCES concepts (id) ON DELETE CASCADE,
            UNIQUE(doc_id, concept_id)
        )
        """)

        # 9. paper_edges 테이블 (논문 간 인용 관계 영속화). 카테고리 공유 엣지는
        #    영속화하지 않는다 - documents.metadata.categories로 조회 시마다
        #    즉석 그룹핑하면 되고(LLM 재호출 없이 저비용), 영속화하면 재분류 시
        #    무효화 로직이 별도로 필요해져 정합성 리스크만 늘어난다. 인용 관계는
        #    자카드 매칭 계산이 상대적으로 무거워 캐시 가치가 있다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_edges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id_a TEXT NOT NULL,
            doc_id_b TEXT NOT NULL,
            edge_type TEXT NOT NULL,
            detail TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (doc_id_a) REFERENCES documents (id) ON DELETE CASCADE,
            FOREIGN KEY (doc_id_b) REFERENCES documents (id) ON DELETE CASCADE,
            UNIQUE(doc_id_a, doc_id_b, edge_type)
        )
        """)

        # 10. annotations / memos 테이블 (하이라이트/메모의 서버 미러). 프론트의
        #     loadAnnotations/saveAnnotations, loadMemos/saveMemos는 항상 "문서
        #     전체" 단위로 통째로 읽고 쓰며, 하이라이트는 안정적인 id 필드조차
        #     없어 관계형 키 설계가 오히려 복잡해진다. documents.metadata와
        #     동일한 "1 row = 1 blob, 통째로 덮어쓰기" 방식을 쓴다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS annotations (
            doc_id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,
            item_versions TEXT NOT NULL DEFAULT '{}',
            tombstones TEXT NOT NULL DEFAULT '{}',
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS memos (
            doc_id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,
            item_versions TEXT NOT NULL DEFAULT '{}',
            tombstones TEXT NOT NULL DEFAULT '{}',
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        for table in ("annotations", "memos"):
            for column_sql in (
                f"ALTER TABLE {table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0",
                f"ALTER TABLE {table} ADD COLUMN item_versions TEXT NOT NULL DEFAULT '{{}}'",
                f"ALTER TABLE {table} ADD COLUMN tombstones TEXT NOT NULL DEFAULT '{{}}'",
            ):
                try:
                    cursor.execute(column_sql)
                except sqlite3.OperationalError:
                    pass
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS annotation_mutations (
            resource TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            mutation_id TEXT NOT NULL,
            result TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (resource, doc_id, client_id, mutation_id),
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)

        # 11. question_papers / question_concepts 테이블 (지식 그래프 2차: 질문
        #     노드). 질문(chats.role='user' 행) 하나가 어떤 논문(들)에 대한
        #     것인지는 다대다다 - 단일 논문 채팅은 1행이지만, 비교(compare)
        #     채팅은 doc_id가 "cmp_"+hash 가상 id라 compare_sessions.doc_ids로
        #     역매핑한 실제 문서마다 1행씩 생긴다. nullable FK 두 개를 두는
        #     대신 다대다 정규화로 단일/비교 케이스를 동일한 구조로 다룬다.
        #     question_concepts는 질문이 어떤 기존 Concept과 관련 있는지를
        #     나타내며, 새 개념을 여기서 만들지 않고 이미 sync_document_for_graph가
        #     추출해둔 개념 중에서만 고르는 폐쇄형 매칭이다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS question_papers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_id INTEGER NOT NULL,
            doc_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (chat_id) REFERENCES chats (id) ON DELETE CASCADE,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            UNIQUE(chat_id, doc_id)
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS question_concepts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_id INTEGER NOT NULL,
            concept_id INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (chat_id) REFERENCES chats (id) ON DELETE CASCADE,
            FOREIGN KEY (concept_id) REFERENCES concepts (id) ON DELETE CASCADE,
            UNIQUE(chat_id, concept_id)
        )
        """)

        # 12. concept_edges 테이블 (지식 그래프 2차: AI Graph Linking). 의미가
        #     유사한 Concept끼리의 비파괴적 연결(병합이 아니다 - LLM 판단만으로
        #     결정하므로 오판이 나도 데이터 손실이 없도록 엣지만 추가한다).
        #     대칭 관계라 (a,b)/(b,a) 중복이 생기지 않도록 삽입 시 항상
        #     concept_id_a < concept_id_b로 정렬해서 저장한다(db_upsert_concept_edge).
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS concept_edges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            concept_id_a INTEGER NOT NULL,
            concept_id_b INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (concept_id_a) REFERENCES concepts (id) ON DELETE CASCADE,
            FOREIGN KEY (concept_id_b) REFERENCES concepts (id) ON DELETE CASCADE,
            UNIQUE(concept_id_a, concept_id_b)
        )
        """)

        # 13. reading_time 테이블 (Reading History의 "읽은 시간" 실측치). 뷰어/비교
        #     화면이 화면에 보이고 포커스된 동안 프런트가 일정 간격(하트비트)으로
        #     경과 초를 보내오면 (doc_id, username, day, category) 단위로 누적한다.
        #     category는 'reading'(PDF 영역 상호작용)/'chat'(채팅 영역 상호작용)/
        #     'compare'(논문 비교 채팅 화면) 중 하나 - 실제로 구분 가능한 화면
        #     상태만 카테고리로 쓰고, 근거 없는 세부 항목(예: "메모 작성 시간")은
        #     만들지 않는다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS reading_time (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            username TEXT NOT NULL,
            day TEXT NOT NULL,
            category TEXT NOT NULL,
            seconds INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            UNIQUE(doc_id, username, day, category)
        )
        """)

        # Retrying a persisted heartbeat must not count its time twice. Keep the
        # receipt and aggregate update in the same transaction.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS reading_time_receipts (
            username TEXT NOT NULL,
            request_id TEXT NOT NULL,
            PRIMARY KEY (username, request_id)
        )
        """)

        # 라이브러리 목록/문서 조회가 doc_id(+suffix)로 translations를,
        # doc_id로 documents/page_insights/chats를 매번 훑는데(문서 수 x
        # 페이지 수만큼 뻥튀기됨) 인덱스가 없어 전부 풀스캔이었다. 목록
        # 화면을 열 때마다, 그리고 4초 폴링마다 이 비용을 반복해서 냈다.
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_translations_doc_suffix ON translations(doc_id, suffix, page_num)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_translations_doc_saved ON translations(doc_id, saved_at)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_page_insights_doc ON page_insights(doc_id, kind, suffix)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_documents_username_deleted ON documents(username, is_deleted, created_at)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_documents_username_mode_deleted ON documents(username, document_mode, is_deleted, created_at)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_chats_doc ON chats(doc_id, id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_chats_conversation ON chats(conversation_id, id)")
        # AI 패널 대화. 대상(target)은 문서가 아닐 수도 있어 FK를 두지 않는다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            kind TEXT NOT NULL,
            target TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            session_key TEXT NOT NULL,
            legacy INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_conversations_target ON conversations(username, kind, target)")
        # AI Chats 목록: 고정 순서(NULL이면 고정 안 됨)와 삭제 잠금.
        for column_sql in (
            "ALTER TABLE conversations ADD COLUMN pin_order INTEGER",
            "ALTER TABLE conversations ADD COLUMN locked INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                cursor.execute(column_sql)
            except sqlite3.OperationalError:
                pass
        # 그래프 대화가 근거로 쓴 논문. AI Chats의 '논문별' 묶음이 이걸로 그래프 대화를 논문에 붙인다.
        # 영구 삭제된 논문을 썼던 화면·화이트보드 대화도 여기 남는다(db_delete_document 참고).
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS conversation_docs (
            conversation_id TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            PRIMARY KEY (conversation_id, doc_id)
        )
        """)
        # '논문별' 묶음 하나(사용자 x 논문)의 이름, 고정 순서, 삭제 잠금.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS chat_paper_groups (
            username TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            pin_order INTEGER,
            locked INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (username, doc_id)
        )
        """)
        # 생성된 인터랙티브 아티팩트(SandboxVisual / A2UI) 독립 보관함.
        # 대화 삭제나 Brief 다시 그리기로 원본이 바뀌어도 여기 행은 남는다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS artifacts (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            title TEXT NOT NULL,
            caption TEXT NOT NULL DEFAULT '',
            artifact_kind TEXT NOT NULL,
            source_kind TEXT NOT NULL,
            source_conversation_id TEXT,
            source_message_id INTEGER,
            document_mode TEXT NOT NULL DEFAULT 'research',
            payload_json TEXT NOT NULL,
            payload_hash TEXT NOT NULL DEFAULT '',
            pin_order INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_artifacts_user_mode_created "
            "ON artifacts(username, document_mode, created_at DESC)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_artifacts_source_msg "
            "ON artifacts(username, source_message_id)"
        )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS artifact_docs (
            artifact_id TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            PRIMARY KEY (artifact_id, doc_id)
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_artifact_docs_doc "
            "ON artifact_docs(doc_id, artifact_id)"
        )

        # AI 메모: AI 대화가 사용자에 대해 적어 둔 짧은 글(services/memory_notes.py). 대화나 논문을 지워도 남는다.
        # 모델이 번호로 메모를 가리키므로 지운 번호를 다시 쓰지 않는다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS memory_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            text TEXT NOT NULL,
            source TEXT NOT NULL,
            conversation_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (username, text)
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_concepts_doc ON paper_concepts(doc_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_concepts_concept ON paper_concepts(concept_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_edges_a ON paper_edges(doc_id_a)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_edges_b ON paper_edges(doc_id_b)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_question_papers_doc ON question_papers(doc_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_question_papers_chat ON question_papers(chat_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_question_concepts_concept ON question_concepts(concept_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_question_concepts_chat ON question_concepts(chat_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_concept_edges_a ON concept_edges(concept_id_a)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_concept_edges_b ON concept_edges(concept_id_b)")
        # 14. reading_sessions 테이블 (Reading Analytics System)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS reading_sessions (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            paper_id TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            active_reading_time INTEGER NOT NULL DEFAULT 0,
            version INTEGER NOT NULL DEFAULT 0,
            page_sessions_json TEXT,
            interaction_summary_json TEXT,
            reading_depth TEXT DEFAULT 'Opened',
            reading_score REAL DEFAULT 0.0,
            reading_confidence REAL DEFAULT 0.0,
            verified_pages_count INTEGER DEFAULT 0,
            verified_pages_json TEXT,
            total_pages INTEGER DEFAULT 0,
            reading_activity TEXT DEFAULT 'unclassified',
            minimum_evidence_time REAL DEFAULT 90.0,
            analytics_version INTEGER NOT NULL DEFAULT 3,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """)

        # 15. user_reading_profiles 테이블 (EMA Learning)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_reading_profiles (
            username TEXT PRIMARY KEY,
            ema_seconds_per_page REAL DEFAULT 600.0,
            session_count INTEGER DEFAULT 0,
            updated_at TEXT NOT NULL
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS reading_page_evidence (
            username TEXT NOT NULL,
            paper_id TEXT NOT NULL,
            page_number INTEGER NOT NULL,
            best_score REAL NOT NULL,
            evidence_time REAL NOT NULL,
            interaction_quality REAL NOT NULL,
            source_session_id TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (username, paper_id, page_number)
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_reading_stats (
            username TEXT NOT NULL,
            paper_id TEXT NOT NULL,
            reading_score REAL NOT NULL DEFAULT 0.0,
            reading_confidence REAL NOT NULL DEFAULT 0.0,
            reading_depth TEXT NOT NULL DEFAULT 'Opened',
            verified_pages_count INTEGER NOT NULL DEFAULT 0,
            meaningful_pages_count INTEGER NOT NULL DEFAULT 0,
            total_pages INTEGER NOT NULL DEFAULT 0,
            active_reading_time INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (username, paper_id)
        )
        """)

        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reading_page_evidence_user_paper ON reading_page_evidence(username, paper_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_reading_stats_user_updated ON paper_reading_stats(username, updated_at)")

        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_paper ON reading_sessions(username, paper_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_updated ON reading_sessions(username, updated_at)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reading_time_username_day ON reading_time(username, day)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_reading_time_doc ON reading_time(doc_id, username)")

        # UI의 폴더 구조는 실제 PDF 디렉터리와 분리해 관리한다.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY, username TEXT NOT NULL, parent_id TEXT,
            name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6b7280',
            sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE,
            FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS document_folders (
            doc_id TEXT PRIMARY KEY, folder_id TEXT,
            FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE,
            FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
        )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_folders_user_parent ON folders(username, parent_id, sort_order)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_document_folders_folder ON document_folders(folder_id)")
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_workspace_settings (
            username TEXT PRIMARY KEY,
            onboarding_version INTEGER NOT NULL DEFAULT 0,
            preferred_workspace_mode TEXT,
            document_type_options TEXT,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)
        cursor.execute(
            """INSERT OR IGNORE INTO user_workspace_settings
               (username, onboarding_version, preferred_workspace_mode, document_type_options, updated_at)
               SELECT username, 1, 'research', '{}', ? FROM users""",
            (datetime.now(timezone.utc).isoformat(),),
        )
        uls_existed = (
            cursor.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_language_settings'"
            ).fetchone()
            is not None
        )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS user_language_settings (
            username TEXT PRIMARY KEY,
            ui_locale TEXT,
            default_source_language TEXT NOT NULL DEFAULT 'auto',
            target_language TEXT NOT NULL DEFAULT 'ko',
            default_reading_mode TEXT NOT NULL DEFAULT 'bilingual',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)
        try:
            cursor.execute(
                "ALTER TABLE user_language_settings "
                "ADD COLUMN default_reading_mode TEXT NOT NULL DEFAULT 'bilingual'"
            )
        except sqlite3.OperationalError:
            pass
        try:
            # {target_lang: [{"source", "target"}]}
            cursor.execute("ALTER TABLE user_language_settings ADD COLUMN glossary TEXT")
        except sqlite3.OperationalError:
            pass
        if not uls_existed:
            cursor.execute(
                """INSERT OR IGNORE INTO user_language_settings
                   (username, ui_locale, default_source_language, target_language, default_reading_mode, updated_at)
                   SELECT username, NULL, 'auto', 'ko', 'bilingual', ? FROM users""",
                (datetime.now(timezone.utc).isoformat(),),
            )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS research_whiteboards (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            title TEXT NOT NULL,
            viewport_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}',
            state_json TEXT NOT NULL DEFAULT '{}',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_research_whiteboards_user_updated "
            "ON research_whiteboards(username, updated_at DESC)"
        )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper2code_eligibility (
            doc_id TEXT PRIMARY KEY,
            content_revision INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'pending',
            eligible INTEGER NOT NULL DEFAULT 0,
            domain_category TEXT NOT NULL DEFAULT 'unknown',
            reason TEXT NOT NULL DEFAULT '',
            suggested_language TEXT NOT NULL DEFAULT 'python',
            suggested_framework TEXT NOT NULL DEFAULT '',
            prose_language TEXT NOT NULL DEFAULT 'ko',
            detected_repos_json TEXT NOT NULL DEFAULT '[]',
            error TEXT,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper2code_projects (
            doc_id TEXT PRIMARY KEY,
            content_revision INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'ready',
            active_task_id TEXT,
            source_type TEXT NOT NULL DEFAULT 'ai_generated',
            repo_url TEXT,
            repo_branch TEXT,
            repo_verified INTEGER NOT NULL DEFAULT 0,
            repo_files_json TEXT NOT NULL DEFAULT '[]',
            language TEXT NOT NULL DEFAULT 'python',
            framework TEXT NOT NULL DEFAULT '',
            prose_language TEXT NOT NULL DEFAULT 'ko',
            provider TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            effort TEXT,
            overview_summary TEXT NOT NULL DEFAULT '',
            verification_summary_json TEXT NOT NULL DEFAULT '{}',
            full_example_code TEXT,
            full_example_user_code TEXT,
            full_example_verification_json TEXT,
            full_example_language TEXT,
            error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper2code_concepts (
            id TEXT PRIMARY KEY,
            doc_id TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            title TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            paper_section TEXT NOT NULL DEFAULT '',
            paper_page_num INTEGER,
            paper_equations_json TEXT NOT NULL DEFAULT '[]',
            source_file_path TEXT,
            source_line_start INTEGER,
            source_line_end INTEGER,
            github_permalink TEXT,
            key_lines_json TEXT NOT NULL DEFAULT '[]',
            original_code TEXT NOT NULL DEFAULT '',
            user_code TEXT,
            verification_status TEXT NOT NULL DEFAULT 'verified',
            verification_notes_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_paper2code_concepts_doc_pos "
            "ON paper2code_concepts(doc_id, position)"
        )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper2code_comments (
            id TEXT PRIMARY KEY,
            doc_id TEXT NOT NULL,
            target_type TEXT NOT NULL DEFAULT 'concept',
            p2c_concept_id TEXT,
            line_start INTEGER NOT NULL,
            line_end INTEGER NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE,
            FOREIGN KEY (p2c_concept_id) REFERENCES paper2code_concepts (id) ON DELETE CASCADE
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_paper2code_comments_doc_target "
            "ON paper2code_comments(doc_id, target_type, p2c_concept_id)"
        )
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper2code_chats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            code_ref_json TEXT,
            evidence_verification TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (doc_id) REFERENCES documents (id) ON DELETE CASCADE
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_paper2code_chats_doc "
            "ON paper2code_chats(doc_id, id)"
        )
        try:
            cursor.execute("ALTER TABLE paper2code_chats ADD COLUMN conversation_id TEXT")
        except sqlite3.OperationalError:
            pass
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_paper2code_chats_conversation ON paper2code_chats(conversation_id, id)"
        )

        # Track 2: Research workflow integrations (pending_imports + Zotero sync state;
        # Zotero API keys are NEVER stored in SQLite — they live exclusively in SecretStore).
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS pending_imports (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            source TEXT NOT NULL,
            external_key TEXT,
            title TEXT NOT NULL,
            bibliography_json TEXT NOT NULL,
            folder_id TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]',
            note_html TEXT,
            pdf_url TEXT,
            status TEXT NOT NULL DEFAULT 'awaiting_pdf',
            error_code TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE,
            FOREIGN KEY (folder_id) REFERENCES folders (id) ON DELETE SET NULL
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_pending_imports_user_created "
            "ON pending_imports(username, created_at DESC)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_pending_imports_user_ext "
            "ON pending_imports(username, source, external_key)"
        )

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS zotero_connections (
            username TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            library_type TEXT NOT NULL DEFAULT 'user',
            group_ids_json TEXT NOT NULL DEFAULT '[]',
            allow_group_folder_push INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 0,
            auto_sync_interval_min INTEGER NOT NULL DEFAULT 15,
            remote_delete_policy TEXT NOT NULL DEFAULT 'trash',
            local_delete_policy TEXT NOT NULL DEFAULT 'unlink_only',
            prefer_local_api INTEGER NOT NULL DEFAULT 1,
            sync_notes INTEGER NOT NULL DEFAULT 1,
            sync_tags INTEGER NOT NULL DEFAULT 1,
            sync_auto_tags INTEGER NOT NULL DEFAULT 0,
            push_ai_tags INTEGER NOT NULL DEFAULT 0,
            sync_collections INTEGER NOT NULL DEFAULT 1,
            sync_pdfs INTEGER NOT NULL DEFAULT 1,
            last_library_version INTEGER NOT NULL DEFAULT 0,
            group_versions_json TEXT NOT NULL DEFAULT '{}',
            last_synced_at TEXT,
            last_status TEXT,
            last_error TEXT,
            backoff_until TEXT,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS zotero_links (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            local_id TEXT NOT NULL,
            zotero_library TEXT NOT NULL,
            zotero_key TEXT NOT NULL,
            last_synced_version INTEGER NOT NULL DEFAULT 0,
            base_snapshot_json TEXT NOT NULL DEFAULT '{}',
            local_hash TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE,
            UNIQUE(username, entity_type, local_id),
            UNIQUE(username, entity_type, zotero_library, zotero_key)
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_zotero_links_user_type "
            "ON zotero_links(username, entity_type)"
        )

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS zotero_conflicts (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            local_id TEXT NOT NULL,
            zotero_library TEXT NOT NULL,
            zotero_key TEXT NOT NULL,
            conflict_kind TEXT NOT NULL,
            base_json TEXT NOT NULL,
            local_json TEXT NOT NULL,
            remote_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            resolution TEXT,
            created_at TEXT NOT NULL,
            resolved_at TEXT,
            FOREIGN KEY (username) REFERENCES users (username) ON DELETE CASCADE ON UPDATE CASCADE
        )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_zotero_conflicts_user_status "
            "ON zotero_conflicts(username, status, created_at DESC)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_zotero_conflicts_user_entity "
            "ON zotero_conflicts(username, entity_type, local_id, status)"
        )

        # foreign_keys 설정이 꺼진 기존 설치에서 영구 삭제된 논문이나 폴더를
        # 가리키는 매핑이 남을 수 있으므로 시작 시 기존 데이터도 정리한다.
        cursor.execute("DELETE FROM document_folders WHERE doc_id NOT IN (SELECT id FROM documents)")
        cursor.execute(
            "UPDATE document_folders SET folder_id = NULL "
            "WHERE folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM folders)"
        )
        cursor.execute(
            "UPDATE pending_imports SET folder_id = NULL "
            "WHERE folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM folders)"
        )
        cursor.execute(
            "UPDATE folders AS child SET parent_id = NULL WHERE parent_id IS NOT NULL "
            "AND NOT EXISTS (SELECT 1 FROM folders AS parent "
            "WHERE parent.id = child.parent_id AND parent.username = child.username)"
        )

        conn.commit()

        from services.artifacts import backfill_existing_artifacts
        backfill_existing_artifacts(conn)

        # reading_time 테이블 동적 스키마 마이그레이션: doc_title 컬럼 추가
        # 논문이 영구 삭제된 후에도 제목을 보존하기 위해 하트비트 시 스냅샷 저장.
        try:
            cursor.execute("ALTER TABLE reading_time ADD COLUMN doc_title TEXT")
            conn.commit()
        except sqlite3.OperationalError:
            pass  # 이미 존재하면 무시

        for column_sql in (
            "ALTER TABLE reading_sessions ADD COLUMN reading_activity TEXT DEFAULT 'unclassified'",
            "ALTER TABLE reading_sessions ADD COLUMN minimum_evidence_time REAL DEFAULT 90.0",
            "ALTER TABLE reading_sessions ADD COLUMN verified_pages_json TEXT",
            "ALTER TABLE reading_sessions ADD COLUMN analytics_version INTEGER NOT NULL DEFAULT 1",
        ):
            try:
                cursor.execute(column_sql)
                conn.commit()
            except sqlite3.OperationalError:
                pass

        # WAL: 여러 읽기 커넥션이 번역 잡의 쓰기 커넥션과 부딪혀 잠기는
        # 문제를 줄인다. 커넥션 단위 PRAGMA가 아니라 DB 파일에 영속되는
        # 설정이라 여기서 한 번만 켜두면 이후 모든 커넥션에 적용된다.
        conn.execute("PRAGMA journal_mode=WAL")
        
    # 기본 관리자 계정 초기 생성
    from config import get_app_username, get_app_password_hash
    default_user = get_app_username()
    default_hash = get_app_password_hash()
    
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT username FROM users WHERE username = ?", (default_user,))
        if not cursor.fetchone():
            cursor.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (default_user, default_hash, datetime.now(timezone.utc).isoformat())
            )
            conn.commit()
            print(f"Default user '{default_user}' created in SQLite database.")

    db_migrate_reading_analytics_v2()
    db_migrate_reading_analytics_v3()
    db_backfill_document_titles()

    from services.lab import migrate
    migrate()


# ── 사용자 (Users) ───────────────────────────────────────────────────────────

def get_user(username: str) -> Optional[dict]:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT username, password_hash, created_at FROM users WHERE username = ?", (username,))
        row = cursor.fetchone()
        if row:
            return dict(row)
        return None

def create_user(username: str, password_hash: str) -> bool:
    try:
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (username, password_hash, datetime.now(timezone.utc).isoformat())
            )
            conn.commit()
            return True
    except sqlite3.IntegrityError:
        return False

def update_user_credentials(old_username: str, new_username: str, new_password_hash: str) -> bool:
    try:
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute(
                "UPDATE users SET username = ?, password_hash = ? WHERE username = ?",
                (new_username, new_password_hash, old_username)
            )
            # 여기까지 왔으면 새 아이디를 쓰는 계정은 없다. 그 아이디로 남아
            # 있던 행이 겹치면 지금 계정의 행으로 바꾼다.
            if new_username != old_username:
                move_user_rows(conn, old_username, new_username)
            conn.commit()
            return True
    except Exception:
        return False


def move_user_rows(conn: sqlite3.Connection, old_username: str, new_username: str) -> None:
    """한 아이디의 데이터를 모두 다른 아이디로 옮긴다. users 행과 커밋은 호출하는 쪽이 맡는다.

    사용자별 데이터 테이블은 SQLite의 ON UPDATE CASCADE에 의존하지 않고 같은
    트랜잭션에서 명시적으로 함께 갱신한다. 대상은 username 열이 있는 모든
    테이블이다. 손으로 적은 목록에는 나중에 생긴 테이블이 빠져, 아이디 변경 후
    대화와 화이트보드가 예전 아이디에 남고 새 아이디로 조회되지 않았다.
    """
    tables = conn.execute(
        "SELECT t.name FROM sqlite_master t JOIN pragma_table_info(t.name) c "
        "WHERE t.type = 'table' AND t.name != 'users' AND c.name = 'username'"
    ).fetchall()
    for (table,) in tables:
        conn.execute(
            f'UPDATE OR REPLACE "{table}" SET username = ? WHERE username = ?',
            (new_username, old_username),
        )
    # 추천 논문과 인사이트처럼 며칠만 보관하는 결과는 키가 "종류:아이디:..."다.
    # 다시 만들 수 있으므로 옮기지 않고, 두 아이디로 남은 것을 지운다.
    for name in (old_username, new_username):
        conn.execute(
            "DELETE FROM app_meta WHERE substr(key, instr(key, ':') + 1, length(?) + 1) = ? || ':'",
            (name, name),
        )


# ── 문서 (Documents) ──────────────────────────────────────────────────────────

def db_save_document(
    doc_id: str, username: str, filename: str, pdf_path: str, total_pages: int,
    metadata: dict, document_mode: str = "research",
    document_type: str = "research_paper", mode_schema_version: int = 1,
    classification_status: str = "confirmed",
    source_language: str = "auto", detected_source_language: str = "und",
    source_language_confidence: Optional[float] = None,
    preferred_target_language: Optional[str] = None,
    processing_policy: str = "inherit",
    content_revision: int = 1, parser_engine: str = "pymupdf",
    parser_version: Optional[str] = None,
    source_origin: str = "local", content_kind: str = "pdf",
    source_url: Optional[str] = None, canonical_url: Optional[str] = None,
    fetched_at: Optional[str] = None, content_schema_version: int = 1,
    content_unit_count: Optional[int] = None,
) -> dict:
    meta_str = json.dumps(metadata, ensure_ascii=False)
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT OR REPLACE INTO documents
                (id, username, filename, pdf_path, total_pages, metadata,
                 document_mode, document_type, mode_schema_version, classification_status, source_language, detected_source_language, source_language_confidence, preferred_target_language, processing_policy, content_revision, parser_engine, parser_version, source_origin, content_kind, source_url, canonical_url, fetched_at, content_schema_version, content_unit_count, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (doc_id, username, filename, pdf_path, total_pages, meta_str,
             document_mode, document_type, mode_schema_version, classification_status, source_language, detected_source_language,
             source_language_confidence, preferred_target_language, processing_policy, int(content_revision), parser_engine, parser_version, source_origin, content_kind, source_url, canonical_url, fetched_at, int(content_schema_version), int(content_unit_count if content_unit_count is not None else total_pages), created_at)
        )
        conn.commit()
    return {
        "id": doc_id, "username": username, "filename": filename,
        "pdf_path": pdf_path, "total_pages": total_pages, "metadata": metadata,
        "document_mode": document_mode, "document_type": document_type,
        "mode_schema_version": mode_schema_version, "classification_status": classification_status, "created_at": created_at,
        "source_language": source_language, "detected_source_language": detected_source_language,
        "source_language_confidence": source_language_confidence,
        "preferred_target_language": preferred_target_language,
        "processing_policy": processing_policy,
        "content_revision": int(content_revision), "parser_engine": parser_engine,
        "parser_version": parser_version,
        "source_origin": source_origin, "content_kind": content_kind,
        "source_url": source_url, "canonical_url": canonical_url, "fetched_at": fetched_at,
        "content_schema_version": int(content_schema_version),
        "content_unit_count": int(content_unit_count if content_unit_count is not None else total_pages),
    }


def db_finalize_document_parse(
    doc_id: str, total_pages: int, metadata: dict,
    detected_source_language: str, source_language_confidence: Optional[float],
    parser_engine: str, parser_version: Optional[str],
) -> bool:
    """Finalize an existing document without replacing its related records."""
    with get_db() as conn:
        cursor = conn.execute(
            """UPDATE documents
               SET total_pages = ?, metadata = ?, detected_source_language = ?,
                   source_language_confidence = ?, parser_engine = ?, parser_version = ?
               WHERE id = ?""",
            (
                int(total_pages), json.dumps(metadata, ensure_ascii=False),
                detected_source_language, source_language_confidence,
                parser_engine, parser_version, doc_id,
            ),
        )
        conn.commit()
    return cursor.rowcount == 1


def db_get_document(doc_id: str) -> Optional[dict]:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, username, filename, pdf_path, total_pages, metadata, document_mode, document_type, mode_schema_version, classification_status, classification_result, classification_error, source_language, detected_source_language, source_language_confidence, preferred_target_language, processing_policy, content_revision, parser_engine, parser_version, source_origin, content_kind, source_url, canonical_url, fetched_at, content_schema_version, content_unit_count, is_deleted, created_at FROM documents WHERE id = ?",
            (doc_id,)
        )
        row = cursor.fetchone()
        if row:
            doc = dict(row)
            doc["metadata"] = json.loads(doc["metadata"]) if doc["metadata"] else {}
            doc["classification_result"] = json.loads(doc["classification_result"]) if doc.get("classification_result") else None
            return doc
        return None

def db_list_documents(username: Optional[str] = None, only_trash: bool = False, include_deleted: bool = False, document_mode: Optional[str] = None) -> list:
    conditions = []
    params = []
    if username:
        conditions.append("username = ?")
        params.append(username)
    if not include_deleted:
        conditions.append("is_deleted = ?")
        params.append(1 if only_trash else 0)
    if document_mode is not None:
        conditions.append("document_mode = ?")
        params.append(document_mode)

    query = (
        "SELECT id, username, filename, pdf_path, total_pages, metadata, "
        "document_mode, document_type, mode_schema_version, classification_status, classification_result, classification_error, source_language, detected_source_language, "
        "source_language_confidence, preferred_target_language, processing_policy, content_revision, parser_engine, parser_version, source_origin, content_kind, source_url, canonical_url, fetched_at, content_schema_version, content_unit_count, is_deleted, created_at "
        "FROM documents"
    )
    if conditions:
        query += " WHERE " + " AND ".join(conditions)
    query += " ORDER BY created_at DESC"

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(query, params)
        docs = []
        for row in cursor.fetchall():
            doc = dict(row)
            doc["metadata"] = json.loads(doc["metadata"]) if doc["metadata"] else {}
            doc["classification_result"] = json.loads(doc["classification_result"]) if doc.get("classification_result") else None
            docs.append(doc)
        return docs

def _escape_like(text: str) -> str:
    """LIKE 패턴의 와일드카드(%, _)를 리터럴로 취급하도록 이스케이프한다."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def db_search_documents(username: str, query: str, only_trash: bool = False, document_mode: Optional[str] = None,
                        limit: Optional[int] = None, body: bool = True) -> list:
    """Search metadata and, with `body`, translations and indexed original page paragraphs."""
    from services.context_retrieval import has_spaceless_script, tokenize_multilingual
    is_deleted_val = 1 if only_trash else 0
    like_query = f"%{_escape_like(query)}%"
    fts_doc_ids: list[str] = []
    tokens = list(dict.fromkeys(tokenize_multilingual(query)))[:12] if body else []

    with get_db() as conn:
        cursor = conn.cursor()
        if tokens:
            # unicode61 keeps a run of CJK text as one token, so MATCH cannot find words inside it.
            spaceless = has_spaceless_script(query)
            condition = "content LIKE ? ESCAPE '\\'" if spaceless else "document_chunks_fts MATCH ?"
            # A Korean noun is indexed together with its particle ("메커니즘을"), so it is matched as a prefix.
            expression = like_query if spaceless else " OR ".join(
                f'"{token}"' + ("*" if "가" <= token[-1] <= "힣" else "") for token in tokens)
            try:
                fts_doc_ids = [row["doc_id"] for row in cursor.execute(
                    f"""SELECT DISTINCT doc_id FROM document_chunks_fts WHERE {condition}
                        AND doc_id IN (SELECT id FROM documents WHERE username = ?)""",
                    (expression, username),
                ).fetchall()]
            except sqlite3.OperationalError:
                fts_doc_ids = []

        original_clause = ""
        params: list[Any] = [username, is_deleted_val, document_mode, document_mode, like_query, like_query]
        if body:
            original_clause = " OR t.translation LIKE ? ESCAPE '\\'"
            params.append(like_query)
        if fts_doc_ids:
            original_clause += " OR d.id IN (SELECT value FROM json_each(?))"
            params.append(json.dumps(fts_doc_ids))
        cursor.execute(
            f"""
            SELECT DISTINCT d.id, d.username, d.filename, d.pdf_path, d.total_pages,
                   d.metadata, d.document_mode, d.document_type,
                   d.mode_schema_version, d.source_language, d.detected_source_language,
                   d.source_language_confidence, d.preferred_target_language, d.processing_policy,
                   d.content_revision, d.parser_engine, d.parser_version, d.source_origin, d.content_kind, d.source_url, d.canonical_url, d.fetched_at, d.content_schema_version, d.content_unit_count, d.is_deleted, d.created_at
            FROM documents d
            LEFT JOIN translations t ON t.doc_id = d.id AND t.content_revision = d.content_revision
            WHERE d.username = ? AND d.is_deleted = ?
              AND (? IS NULL OR d.document_mode = ?)
              AND (
                    d.filename LIKE ? ESCAPE '\\'
                 OR d.metadata LIKE ? ESCAPE '\\'
                 {original_clause}
              )
            ORDER BY d.created_at DESC LIMIT ?
            """,
            [*params, max(0, int(limit)) if limit is not None else -1],
        )
        docs = []
        for row in cursor.fetchall():
            doc = dict(row)
            doc["metadata"] = json.loads(doc["metadata"]) if doc["metadata"] else {}
            docs.append(doc)
        return docs


def db_delete_document(doc_id: str) -> bool:
    # documents FK들은 전부 ON DELETE CASCADE로 선언돼 있지만, SQLite는
    # 커넥션마다 PRAGMA foreign_keys=ON을 켜야 실제로 CASCADE가 동작하는데
    # 이 프로젝트는 그 PRAGMA를 켜지 않는다(update_user_credentials 참고).
    # 그래서 documents 삭제만으로는 연관 레코드가 전혀 지워지지 않아
    # translations/chats/... 가 고아로 영구히 남는다. 여기서 명시적으로
    # 정리한다. reading_time/reading_sessions/compare_sessions은 "삭제된
    # 논문도 제목/기록을 보존해서 보여준다"는 의도된 설계라 대상에서
    # 제외한다(reading_time.doc_title 컬럼 참고). concepts/concept_edges는
    # 문서가 아니라 개념 간 전역 관계라 문서 삭제와 무관하다.
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM documents WHERE id = ?", (doc_id,))
        if not cursor.fetchone():
            return False

        cursor.execute("SELECT id FROM chats WHERE doc_id = ?", (doc_id,))
        chat_ids = [row["id"] for row in cursor.fetchall()]
        if chat_ids:
            placeholders = ",".join("?" for _ in chat_ids)
            cursor.execute(
                f"DELETE FROM question_concepts WHERE chat_id IN ({placeholders})",
                chat_ids,
            )

        cursor.execute("DELETE FROM question_papers WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper_concepts WHERE doc_id = ?", (doc_id,))
        cursor.execute(
            "DELETE FROM paper_edges WHERE doc_id_a = ? OR doc_id_b = ?",
            (doc_id, doc_id),
        )
        cursor.execute("DELETE FROM annotations WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM memos WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM document_task_pages WHERE task_id IN (SELECT id FROM document_tasks WHERE doc_id = ?)", (doc_id,))
        cursor.execute("DELETE FROM document_tasks WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM parsing_diagnostics WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM reparse_previews WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM page_insights WHERE doc_id = ?", (doc_id,))
        try:
            cursor.execute("DELETE FROM document_chunks_fts WHERE doc_id = ?", (doc_id,))
        except sqlite3.OperationalError:
            pass
        cursor.execute("DELETE FROM translations WHERE doc_id = ?", (doc_id,))
        # 화면·그래프·화이트보드 대화는 남고, 이 논문을 썼다는 연결(conversation_docs)도 남긴다.
        # 논문이 사라지면 처리 정책을 알 수 없으므로 이 연결이 있는 대화는 다른 대화의 기억에서 빠진다.
        # 로컬 전용 논문은 어느 대화에 쓰였는지 기록이 없어 지금 있는 대화 전부에 연결한다.
        cursor.execute(
            """INSERT OR IGNORE INTO conversation_docs (conversation_id, doc_id)
               SELECT cv.id, d.id FROM documents d JOIN conversations cv ON cv.username = d.username
               WHERE d.id = ? AND cv.kind NOT IN ('document', 'paper2code', 'compare') AND (
                   d.processing_policy = 'local_only' OR cv.id IN (
                       SELECT c.conversation_id FROM chats c JOIN chat_evidence e ON e.answer_message_id = c.id
                       WHERE e.doc_id = d.id))""",
            (doc_id,),
        )
        cursor.execute("DELETE FROM chat_evidence WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM chats WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper2code_chats WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper2code_comments WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper2code_concepts WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper2code_projects WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM paper2code_eligibility WHERE doc_id = ?", (doc_id,))
        cursor.execute(
            "DELETE FROM conversations WHERE kind IN ('document', 'paper2code') AND target = ?", (doc_id,)
        )
        cursor.execute("DELETE FROM chat_paper_groups WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM artifact_docs WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
        cursor.execute("DELETE FROM document_folders WHERE doc_id = ?", (doc_id,))
        conn.commit()
        return True

def db_soft_delete_document(doc_id: str) -> bool:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM documents WHERE id = ?", (doc_id,))
        if not cursor.fetchone():
            return False
        cursor.execute("UPDATE documents SET is_deleted = 1 WHERE id = ?", (doc_id,))
        conn.commit()
        return True

def db_restore_document(doc_id: str) -> bool:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM documents WHERE id = ?", (doc_id,))
        if not cursor.fetchone():
            return False
        cursor.execute("UPDATE documents SET is_deleted = 0 WHERE id = ?", (doc_id,))
        conn.commit()
        return True


# ── 번역 (Translations) ────────────────────────────────────────────────────────


def db_get_content_revision(doc_id: str) -> int:
    with get_db() as conn:
        row = conn.execute("SELECT content_revision FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return int(row["content_revision"]) if row else 1


def db_save_translation(doc_id: str, page_num: int, translation: str, suffix: str = "",
                        content_revision: Optional[int] = None) -> None:
    saved_at = datetime.now(timezone.utc).isoformat()
    from services.document_workers import is_deleted
    if is_deleted(doc_id):
        return
    with get_db() as conn:
        revision = content_revision
        if revision is None:
            row = conn.execute("SELECT content_revision FROM documents WHERE id = ?", (doc_id,)).fetchone()
            revision = int(row["content_revision"]) if row else 1
        conn.execute(
            """INSERT OR REPLACE INTO translations
               (doc_id, page_num, suffix, content_revision, translation, saved_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (doc_id, page_num, suffix, int(revision), translation, saved_at),
        )
        conn.commit()

def extract_translation_text(raw: Optional[str]) -> str:
    """translations.translation JSON 래퍼({"translation": ..., "sentences": ...})나
    잘린 JSON 문자열에서 실제 번역 본문만 꺼낸다."""
    if not raw:
        return ""
    text = str(raw).strip()
    if not text:
        return ""
    if text.startswith("{"):
        try:
            data = json.loads(text)
            if isinstance(data, dict) and isinstance(data.get("translation"), str):
                return data["translation"].strip()
        except Exception:
            # 과거 chat_evidence.translation_quote에 800자로 잘려 저장된 JSON 래퍼 복구
            match = re.match(r'^\{\s*"translation"\s*:\s*"', text)
            if match:
                body = text[match.end():]
                out: List[str] = []
                i = 0
                n = len(body)
                while i < n:
                    ch = body[i]
                    if ch == '"':
                        break
                    if ch == '\\':
                        if i + 1 >= n:
                            break
                        nxt = body[i + 1]
                        if nxt == 'n':
                            out.append('\n')
                            i += 2
                        elif nxt == 'r':
                            out.append('\r')
                            i += 2
                        elif nxt == 't':
                            out.append('\t')
                            i += 2
                        elif nxt in ('"', '\\', '/'):
                            out.append(nxt)
                            i += 2
                        elif nxt == 'u' and i + 5 < n:
                            hex_part = body[i + 2:i + 6]
                            try:
                                out.append(chr(int(hex_part, 16)))
                                i += 6
                            except ValueError:
                                out.append(nxt)
                                i += 2
                        else:
                            out.append(nxt)
                            i += 2
                    else:
                        out.append(ch)
                        i += 1
                return "".join(out).strip()
    return text


def db_get_translation(doc_id: str, page_num: int, suffix: str = "", fallback: bool = True,
                       content_revision: Optional[int] = None) -> Optional[str]:
    with get_db() as conn:
        revision = content_revision
        if revision is None:
            row = conn.execute("SELECT content_revision FROM documents WHERE id = ?", (doc_id,)).fetchone()
            revision = int(row["content_revision"]) if row else 1
        if suffix:
            row = conn.execute(
                """SELECT translation FROM translations
                   WHERE doc_id = ? AND page_num = ? AND suffix = ? AND content_revision = ?""",
                (doc_id, page_num, suffix, int(revision)),
            ).fetchone()
            if row:
                return row["translation"]
        if fallback:
            row = conn.execute(
                """SELECT translation FROM translations
                   WHERE doc_id = ? AND page_num = ? AND content_revision = ?
                   ORDER BY saved_at DESC LIMIT 1""",
                (doc_id, page_num, int(revision)),
            ).fetchone()
            if row:
                return row["translation"]
        return None

def db_list_translated_pages(doc_id: str, suffix: str = "") -> List[int]:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT t.page_num FROM translations t JOIN documents d ON d.id = t.doc_id
               WHERE t.doc_id = ? AND t.suffix = ? AND t.content_revision = d.content_revision
               ORDER BY t.page_num ASC""",
            (doc_id, suffix),
        )
        return [r["page_num"] for r in cursor.fetchall()]


def db_bulk_translation_rows(doc_ids: List[str]) -> Dict[str, List[tuple]]:
    """여러 문서의 (page_num, suffix, saved_at) 행을 한 번의 커넥션으로 모아
    doc_id별로 묶어 반환합니다.

    라이브러리 목록 화면은 문서마다 번역 완료 페이지 목록을 보여주는데,
    예전에는 문서 개수(N)만큼 매번 새 sqlite3 커넥션을 열어 최대 3개의
    쿼리를 던졌다(list_documents 참고). 문서가 늘어날수록, 그리고 4초
    폴링이 반복될수록 이 비용이 그대로 누적돼 라이브러리 화면 자체가
    느려지는 원인이었다. IN절 변수 개수 제한(SQLITE_MAX_VARIABLE_NUMBER,
    보통 999)을 넘지 않도록 청크 단위로 나눠 조회한다.
    """
    result: Dict[str, list] = {doc_id: [] for doc_id in doc_ids}
    if not doc_ids:
        return result

    CHUNK = 500
    with get_db() as conn:
        cursor = conn.cursor()
        for i in range(0, len(doc_ids), CHUNK):
            chunk = doc_ids[i:i + CHUNK]
            placeholders = ",".join("?" for _ in chunk)
            cursor.execute(
                f"""SELECT t.doc_id, t.page_num, t.suffix, t.saved_at
                    FROM translations t JOIN documents d ON d.id = t.doc_id
                    WHERE t.doc_id IN ({placeholders})
                      AND t.content_revision = d.content_revision""",
                chunk,
            )
            for row in cursor.fetchall():
                result[row["doc_id"]].append((row["page_num"], row["suffix"], row["saved_at"]))
    return result


# ── 채팅 (Chats) ──────────────────────────────────────────────────────────────

def db_save_chat_message(doc_id: str, role: str, content: str,
                         conversation_id: Optional[str] = None) -> Optional[int]:
    """저장된 chats 행의 id를 반환한다(지식 그래프 2차: Question 노드 연결에
    필요한 chat_id를 얻기 위함). 직전 메시지와 완전히 동일해 저장을 건너뛰거나
    이미 존재하는 경우 None을 반환하며, 이 반환값을 쓰지 않는 기존 호출부는
    영향받지 않는다."""
    created_at = datetime.now(timezone.utc).isoformat()
    from services.document_workers import is_deleted
    if is_deleted(doc_id):
        return
    with get_db() as conn:
        cursor = conn.cursor()
        # Safety check: avoid duplicating the exact last message
        cursor.execute(
            "SELECT role, content FROM chats WHERE doc_id = ? AND conversation_id IS ? ORDER BY id DESC LIMIT 1",
            (doc_id, conversation_id)
        )
        last_msg = cursor.fetchone()
        if last_msg and last_msg["role"] == role and last_msg["content"] == content:
            return None

        revision_row = cursor.execute(
            "SELECT content_revision FROM documents WHERE id = ?", (doc_id,)
        ).fetchone()
        revision = int(revision_row["content_revision"]) if revision_row else 1
        cursor.execute(
            """INSERT INTO chats (doc_id, role, content, content_revision, created_at, conversation_id)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (doc_id, role, content, revision, created_at, conversation_id),
        )
        conn.commit()
        return cursor.lastrowid

def db_save_chat_verification(answer_message_id: int, verification: Dict[str, Any]) -> None:
    if not answer_message_id:
        return
    with get_db() as conn:
        conn.execute(
            "UPDATE chats SET evidence_verification = ? WHERE id = ?",
            (json.dumps(verification, ensure_ascii=False), int(answer_message_id)),
        )
        conn.commit()


def db_save_chat_ui(answer_message_id: int, ui_payload: Optional[Dict[str, Any]]) -> None:
    if not answer_message_id or not ui_payload:
        return
    with get_db() as conn:
        conn.execute(
            "UPDATE chats SET ui_payload = ? WHERE id = ?",
            (json.dumps(ui_payload, ensure_ascii=False), int(answer_message_id)),
        )
        conn.commit()


def db_save_chat_evidence(answer_message_id: int, doc_id: str, evidence: List[Dict[str, Any]],
                          verification: Dict[str, Any]) -> None:
    if not answer_message_id or not evidence:
        return
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.executemany(
            """INSERT OR REPLACE INTO chat_evidence
               (answer_message_id, doc_id, evidence_id, content_revision, page_num, section, quote,
                translation_quote, char_start, char_end, occurrence, bbox, verification, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [(
                int(answer_message_id), item.get("doc_id") or doc_id, item["evidence_id"],
                int(item.get("content_revision") or 1), int(item["page_num"]),
                item.get("section"), item.get("quote") or "",
                item.get("translation_quote"), item.get("char_start"), item.get("char_end"),
                int(item.get("occurrence") or 1),
                json.dumps(item.get("bbox"), ensure_ascii=False) if item.get("bbox") is not None else None,
                json.dumps(verification, ensure_ascii=False), created_at,
            ) for item in evidence],
        )
        conn.commit()


def db_get_chat_evidence(answer_message_id: int) -> List[Dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT doc_id, evidence_id, content_revision, page_num, section, quote, translation_quote, char_start,
                      char_end, occurrence, bbox, verification
               FROM chat_evidence WHERE answer_message_id = ? ORDER BY id""",
            (int(answer_message_id),),
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        if item.get("translation_quote"):
            item["translation_quote"] = extract_translation_text(item["translation_quote"])
        item["bbox"] = json.loads(item["bbox"]) if item.get("bbox") else None
        item["verification"] = json.loads(item["verification"]) if item.get("verification") else None
        result.append(item)
    return result


def db_get_chat_history(doc_id: str, include_revision: bool = False,
                        conversation_id: Optional[str] = None) -> List[Dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT c.id, c.role, c.content, c.content_revision, c.evidence_verification, c.ui_payload,
                      COALESCE(d.content_revision, c.content_revision) AS current_revision
               FROM chats c LEFT JOIN documents d ON d.id = c.doc_id
               WHERE c.doc_id = ? AND c.conversation_id IS ? ORDER BY c.id ASC""",
            (doc_id, conversation_id),
        ).fetchall()
        if not include_revision:
            result = []
            for row in rows:
                entry: Dict[str, Any] = {"role": row["role"], "content": row["content"]}
                if row["ui_payload"]:
                    try:
                        entry["ui"] = json.loads(row["ui_payload"])
                    except Exception:
                        pass
                result.append(entry)
            return result
        answer_ids = [int(row["id"]) for row in rows if row["role"] == "assistant"]
        evidence_by_answer = {answer_id: [] for answer_id in answer_ids}
        if answer_ids:
            placeholders = ",".join("?" for _ in answer_ids)
            evidence_rows = conn.execute(
                f"""SELECT answer_message_id, doc_id, evidence_id, content_revision, page_num, section, quote,
                           translation_quote, char_start, char_end, occurrence, bbox, verification
                    FROM chat_evidence WHERE answer_message_id IN ({placeholders}) ORDER BY id""",
                answer_ids,
            ).fetchall()
            for evidence_row in evidence_rows:
                item = dict(evidence_row)
                answer_id = int(item.pop("answer_message_id"))
                if item.get("translation_quote"):
                    item["translation_quote"] = extract_translation_text(item["translation_quote"])
                item["bbox"] = json.loads(item["bbox"]) if item.get("bbox") else None
                item["verification"] = json.loads(item["verification"]) if item.get("verification") else None
                evidence_by_answer[answer_id].append(item)
    history = []
    for row in rows:
        parsed_ui = None
        if row["ui_payload"]:
            try:
                parsed_ui = json.loads(row["ui_payload"])
            except Exception:
                parsed_ui = None
        history.append({
            "id": int(row["id"]), "role": row["role"], "content": row["content"],
            "content_revision": int(row["content_revision"]),
            "stale": int(row["content_revision"]) < int(row["current_revision"]),
            "evidence": evidence_by_answer.get(int(row["id"]), []),
            "verification": json.loads(row["evidence_verification"]) if row["evidence_verification"] else None,
            "ui": parsed_ui,
        })
    return history

def db_clear_chat_history(doc_id: str) -> None:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM chat_evidence WHERE doc_id = ?", (doc_id,))
        cursor.execute("DELETE FROM chats WHERE doc_id = ?", (doc_id,))
        conn.commit()


def db_upsert_compare_session(compare_id: str, username: str, doc_ids: List[str]) -> None:
    """비교 채팅 세션 id와 그 대상 문서 id 목록의 매핑을 저장/갱신합니다."""
    now = datetime.now(timezone.utc).isoformat()
    doc_ids_json = json.dumps(doc_ids, ensure_ascii=False)
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO compare_sessions (id, username, doc_ids, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
            """,
            (compare_id, username, doc_ids_json, now, now)
        )
        conn.commit()


def db_get_compare_doc_ids(compare_id: str) -> List[str]:
    """비교 세션 가상 id(cmp_+hash)를 실제 문서 id 목록으로 역매핑한다.
    이 해시는 단방향이라 compare_sessions 테이블 조회 없이는 복원할 수 없다."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT doc_ids FROM compare_sessions WHERE id = ?", (compare_id,))
        row = cursor.fetchone()
        if not row:
            return []
        return json.loads(row["doc_ids"])


# ── 페이지 인사이트 (키워드/단어, 요약) ─────────────────────────────────────────

def db_save_page_insight(doc_id: str, page_num: int, kind: str, content: str, suffix: str = "",
                         content_revision: Optional[int] = None) -> None:
    saved_at = datetime.now(timezone.utc).isoformat()
    from services.document_workers import is_deleted
    if is_deleted(doc_id):
        return
    with get_db() as conn:
        revision = content_revision
        if revision is None:
            row = conn.execute("SELECT content_revision FROM documents WHERE id = ?", (doc_id,)).fetchone()
            revision = int(row["content_revision"]) if row else 1
        conn.execute(
            """INSERT OR REPLACE INTO page_insights
               (doc_id, page_num, kind, suffix, content_revision, content, saved_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (doc_id, page_num, kind, suffix, int(revision), content, saved_at),
        )
        conn.commit()

def db_get_page_insight(doc_id: str, page_num: int, kind: str, suffix: str = "") -> Optional[str]:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT content FROM page_insights
               WHERE doc_id = ? AND page_num = ? AND kind = ? AND suffix = ?
                 AND content_revision = COALESCE(
                     (SELECT content_revision FROM documents WHERE id = ?), 1
                 )""",
            (doc_id, page_num, kind, suffix, doc_id),
        )
        row = cursor.fetchone()
        return row["content"] if row else None

def db_list_page_insights(doc_id: str, page_num: int, kind: str) -> list[tuple[str, str]]:
    """현재 revision에서 suffix(언어·버전)와 무관하게 (suffix, content)를 최신순으로."""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT suffix, content FROM page_insights
               WHERE doc_id = ? AND page_num = ? AND kind = ?
                 AND content_revision = COALESCE(
                     (SELECT content_revision FROM documents WHERE id = ?), 1
                 )
               ORDER BY saved_at DESC""",
            (doc_id, page_num, kind, doc_id),
        ).fetchall()
        return [(row["suffix"], row["content"]) for row in rows]

def db_list_page_insights_for_docs(doc_ids: List[str], kind: str) -> Dict[str, list[tuple[str, str]]]:
    """여러 문서의 현재 revision 인사이트를 한 번에: {doc_id: [(suffix, content), ...]}, 문서마다 최신순."""
    if not doc_ids:
        return {}
    placeholders = ",".join("?" for _ in doc_ids)
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT p.doc_id, p.suffix, p.content FROM page_insights p
                JOIN documents d ON d.id = p.doc_id AND d.content_revision = p.content_revision
                WHERE p.kind = ? AND p.doc_id IN ({placeholders})
                ORDER BY p.saved_at DESC""",
            (kind, *doc_ids),
        ).fetchall()
    found: Dict[str, list[tuple[str, str]]] = {}
    for row in rows:
        found.setdefault(row["doc_id"], []).append((row["suffix"], row["content"]))
    return found

def db_has_page_insight(doc_id: str, kind: str, page_num: Optional[int] = None) -> bool:
    """현재 revision에 지정한 kind의 page_insights 행이 하나 이상 있는지 확인한다."""
    with get_db() as conn:
        if page_num is None:
            row = conn.execute(
                """SELECT 1 FROM page_insights
                   WHERE doc_id = ? AND kind = ?
                     AND content_revision = COALESCE(
                         (SELECT content_revision FROM documents WHERE id = ?), 1
                     )
                   LIMIT 1""",
                (doc_id, kind, doc_id),
            ).fetchone()
        else:
            row = conn.execute(
                """SELECT 1 FROM page_insights
                   WHERE doc_id = ? AND page_num = ? AND kind = ?
                     AND content_revision = COALESCE(
                         (SELECT content_revision FROM documents WHERE id = ?), 1
                     )
                   LIMIT 1""",
                (doc_id, page_num, kind, doc_id),
            ).fetchone()
        return row is not None

def db_clear_page_insights(doc_id: str) -> None:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM page_insights WHERE doc_id = ?", (doc_id,))
        try:
            cursor.execute("DELETE FROM document_chunks_fts WHERE doc_id = ?", (doc_id,))
        except sqlite3.OperationalError:
            pass
        conn.commit()

def db_delete_page_insight(doc_id: str, page_num: int, kind: str, suffix: str = "") -> None:
    """특정 kind/suffix 하나만 지운다. db_clear_page_insights는 문서의 모든
    인사이트(키워드/요약/브리핑 등, 언어별로도 전부)를 지워버려 "이 브리핑
    하나만 다시 생성" 같은 용도로 쓰기엔 범위가 너무 넓다."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """DELETE FROM page_insights WHERE doc_id = ? AND page_num = ? AND kind = ? AND suffix = ?
               AND content_revision = (SELECT content_revision FROM documents WHERE id = ?)""",
            (doc_id, page_num, kind, suffix, doc_id)
        )
        conn.commit()


def db_clear_translations(doc_id: str) -> None:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM translations WHERE doc_id = ?", (doc_id,))
        conn.commit()

def db_update_document_metadata(doc_id: str, metadata: dict) -> None:
    meta_str = json.dumps(metadata, ensure_ascii=False)
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE documents SET metadata = ? WHERE id = ?",
            (meta_str, doc_id)
        )
        conn.commit()


def db_patch_document_metadata(
    doc_id: str,
    updates: dict,
    remove_keys: tuple[str, ...] = (),
) -> Optional[dict]:
    """Merge individual metadata fields without overwriting concurrent changes."""
    with get_db() as conn:
        # Keep the read/merge/write sequence inside one write transaction. Long
        # running jobs often hold an old metadata snapshot, so callers that only
        # changed one field must not replace the whole JSON document with it.
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT metadata FROM documents WHERE id = ?",
            (doc_id,),
        ).fetchone()
        if row is None:
            return None

        try:
            metadata = json.loads(row["metadata"]) if row["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            metadata = {}
        metadata.update(updates)
        for key in remove_keys:
            metadata.pop(key, None)

        conn.execute(
            "UPDATE documents SET metadata = ? WHERE id = ?",
            (json.dumps(metadata, ensure_ascii=False), doc_id),
        )
        conn.commit()
        return metadata


# ── 라이브러리 폴더 ───────────────────────────────────────────────────────────

def db_list_folders(username: str) -> List[Dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("SELECT id, username, parent_id, name, color, sort_order, created_at, updated_at FROM folders WHERE username = ? ORDER BY sort_order, name COLLATE NOCASE", (username,)).fetchall()
        return [dict(row) for row in rows]

def db_get_folder(folder_id: str, username: str) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute("SELECT id, username, parent_id, name, color, sort_order, created_at, updated_at FROM folders WHERE id = ? AND username = ?", (folder_id, username)).fetchone()
        return dict(row) if row else None

def db_create_folder(folder_id: str, username: str, name: str, parent_id: Optional[str], color: str) -> Dict[str, Any]:
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute("INSERT INTO folders (id, username, parent_id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (folder_id, username, parent_id, name, color, now, now))
        conn.commit()
    return {"id": folder_id, "username": username, "parent_id": parent_id, "name": name, "color": color, "created_at": now, "updated_at": now}

def db_update_folder(folder_id: str, username: str, **updates: Any) -> bool:
    allowed = {key: value for key, value in updates.items() if key in {"name", "color", "parent_id"}}
    if not allowed: return False
    allowed["updated_at"] = datetime.now(timezone.utc).isoformat()
    set_sql = ", ".join(f"{key} = ?" for key in allowed)
    with get_db() as conn:
        cursor = conn.execute(f"UPDATE folders SET {set_sql} WHERE id = ? AND username = ?", (*allowed.values(), folder_id, username))
        conn.commit()
        return cursor.rowcount == 1

def db_delete_folder(folder_id: str, username: str, delete_papers: bool = False,
                     document_mode: Optional[str] = None) -> bool:
    """Delete a folder tree. Folders are shared by both workspaces, so
    ``document_mode`` limits which documents go to the trash; the others move out."""
    with get_db() as conn:
        rows = conn.execute(
            """
            WITH RECURSIVE folder_tree(id) AS (
                SELECT id FROM folders WHERE id = ? AND username = ?
                UNION ALL
                SELECT child.id
                FROM folders child
                JOIN folder_tree parent ON child.parent_id = parent.id
                WHERE child.username = ?
            )
            SELECT id FROM folder_tree
            """,
            (folder_id, username, username),
        ).fetchall()
        folder_ids = [row["id"] for row in rows]
        if not folder_ids:
            return False

        placeholders = ",".join("?" for _ in folder_ids)
        # 삭제를 선택한 경우 하위 폴더를 포함한 트리 전체의 논문을 휴지통으로 보낸다.
        if delete_papers:
            conn.execute(
                f"UPDATE documents SET is_deleted = 1 WHERE username = ? AND (? IS NULL OR document_mode = ?) "
                f"AND id IN (SELECT doc_id FROM document_folders WHERE folder_id IN ({placeholders}))",
                (username, document_mode, document_mode, *folder_ids),
            )
        conn.execute(f"UPDATE document_folders SET folder_id = NULL WHERE folder_id IN ({placeholders})", folder_ids)
        conn.execute(
            f"UPDATE pending_imports SET folder_id = NULL WHERE username = ? AND folder_id IN ({placeholders})",
            (username, *folder_ids),
        )
        conn.execute(f"DELETE FROM folders WHERE username = ? AND id IN ({placeholders})", (username, *folder_ids))
        conn.commit()
        return True

def db_get_document_folder_map(username: str) -> Dict[str, Optional[str]]:
    with get_db() as conn:
        rows = conn.execute("SELECT df.doc_id, df.folder_id FROM document_folders df JOIN documents d ON d.id = df.doc_id WHERE d.username = ?", (username,)).fetchall()
        return {row["doc_id"]: row["folder_id"] for row in rows}

def db_move_documents_to_folder(doc_ids: List[str], username: str, folder_id: Optional[str]) -> int:
    if not doc_ids: return 0
    placeholders = ",".join("?" for _ in doc_ids)
    with get_db() as conn:
        rows = conn.execute(f"SELECT id FROM documents WHERE username = ? AND id IN ({placeholders})", (username, *doc_ids)).fetchall()
        owned_ids = [row["id"] for row in rows]
        for doc_id in owned_ids:
            conn.execute("INSERT INTO document_folders (doc_id, folder_id) VALUES (?, ?) ON CONFLICT(doc_id) DO UPDATE SET folder_id = excluded.folder_id", (doc_id, folder_id))
        conn.commit()
        return len(owned_ids)


def db_document_has_mode_sensitive_data(doc_id: str) -> bool:
    with get_db() as conn:
        row = conn.execute(
            """SELECT
                 EXISTS(SELECT 1 FROM translations WHERE doc_id = ?) AS has_translations,
                 EXISTS(SELECT 1 FROM page_insights WHERE doc_id = ?) AS has_insights""",
            (doc_id, doc_id),
        ).fetchone()
    return bool(row["has_translations"] or row["has_insights"])


def db_update_document_classification(doc_id: str, document_mode: str, document_type: str, mode_schema_version: int = 1) -> bool:
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE documents SET document_mode = ?, document_type = ?, mode_schema_version = ?, classification_status = 'confirmed', classification_error = NULL WHERE id = ?",
            (document_mode, document_type, mode_schema_version, doc_id),
        )
        conn.commit()
        return cursor.rowcount == 1

def db_update_document_classification_recommendation(doc_id: str, status: str, result: Optional[dict] = None, error: Optional[str] = None) -> bool:
    if status not in {"pending", "needs_confirmation", "confirmed", "failed"}:
        raise ValueError("invalid_classification_status")
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE documents SET classification_status = ?, classification_result = ?, classification_error = ? WHERE id = ?",
            (status, json.dumps(result, ensure_ascii=False) if result else None, error, doc_id),
        )
        conn.commit()
        return cursor.rowcount == 1



def db_get_workspace_settings(username: str) -> dict:
    with get_db() as conn:
        row = conn.execute(
            "SELECT onboarding_version, preferred_workspace_mode, document_type_options, updated_at FROM user_workspace_settings WHERE username = ?",
            (username,),
        ).fetchone()
    if not row:
        return {"onboarding_version": 0, "preferred_workspace_mode": None, "document_type_options": {}, "updated_at": None}
    data = dict(row)
    try:
        data["document_type_options"] = json.loads(data["document_type_options"] or "{}")
    except (TypeError, json.JSONDecodeError):
        data["document_type_options"] = {}
    return data


def db_upsert_workspace_settings(username: str, onboarding_version: int, preferred_workspace_mode: Optional[str], document_type_options: dict) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    options_json = json.dumps(document_type_options, ensure_ascii=False)
    with get_db() as conn:
        conn.execute(
            """INSERT INTO user_workspace_settings
               (username, onboarding_version, preferred_workspace_mode, document_type_options, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(username) DO UPDATE SET
                 onboarding_version = excluded.onboarding_version,
                 preferred_workspace_mode = excluded.preferred_workspace_mode,
                 document_type_options = excluded.document_type_options,
                 updated_at = excluded.updated_at""",
            (username, onboarding_version, preferred_workspace_mode, options_json, now),
        )
        conn.commit()
    return db_get_workspace_settings(username)
# ── 사용자/문서 언어 설정 ───────────────────────────────────────────────────

def db_get_language_settings(username: str) -> dict:
    with get_db() as conn:
        row = conn.execute(
            "SELECT ui_locale, default_source_language, target_language, default_reading_mode, updated_at "
            "FROM user_language_settings WHERE username = ?", (username,),
        ).fetchone()
    if not row:
        return {
            "ui_locale": None,
            "default_source_language": "auto",
            "target_language": None,
            "default_reading_mode": "bilingual",
        }
    # Empty: the row exists only for the glossary and no language was chosen yet.
    return {**dict(row), "target_language": row["target_language"] or None}


def db_upsert_language_settings(
    username: str,
    ui_locale: Optional[str],
    default_source_language: str,
    target_language: Optional[str],
    default_reading_mode: Optional[str] = None,
) -> dict:
    updated_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT target_language, default_reading_mode FROM user_language_settings WHERE username = ?",
            (username,),
        ).fetchone()
        resolved_target = (
            target_language
            if target_language is not None
            else (existing["target_language"] if existing and existing["target_language"] else (ui_locale or "en"))
        )
        resolved_reading_mode = (
            default_reading_mode
            if default_reading_mode is not None
            else (existing["default_reading_mode"] if existing and existing["default_reading_mode"] else "bilingual")
        )
        conn.execute(
            """INSERT INTO user_language_settings
               (username, ui_locale, default_source_language, target_language, default_reading_mode, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(username) DO UPDATE SET ui_locale=excluded.ui_locale,
                 default_source_language=excluded.default_source_language,
                 target_language=excluded.target_language,
                 default_reading_mode=excluded.default_reading_mode,
                 updated_at=excluded.updated_at""",
            (username, ui_locale, default_source_language, resolved_target, resolved_reading_mode, updated_at),
        )
        conn.commit()
    return db_get_language_settings(username)


def db_get_glossary(username: str) -> Dict[str, List[Dict[str, str]]]:
    """The user's own translation terms by target language."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT glossary FROM user_language_settings WHERE username = ?", (username,)).fetchone()
    return json.loads(row["glossary"]) if row and row["glossary"] else {}


def db_write_glossary(conn, username: str, glossary: Dict[str, List[Dict[str, str]]]) -> None:
    conn.execute(
        """INSERT INTO user_language_settings (username, target_language, glossary, updated_at)
           VALUES (?, '', ?, ?)
           ON CONFLICT(username) DO UPDATE SET glossary=excluded.glossary, updated_at=excluded.updated_at""",
        (username, json.dumps(glossary, ensure_ascii=False), datetime.now(timezone.utc).isoformat()),
    )


def db_set_glossary(username: str, target_lang: str, terms: List[Dict[str, str]],
                    base: Optional[List[Dict[str, str]]] = None) -> List[Dict[str, str]]:
    """Save one language and return what is stored. `base` is the list the edit started from:
    with it, terms that arrived since (a sync, another tab) are kept."""
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT glossary FROM user_language_settings WHERE username = ?", (username,)).fetchone()
        glossary = json.loads(row["glossary"]) if row and row["glossary"] else {}
        if base is not None:
            stored = {target_lang: glossary.get(target_lang, [])}
            terms = merge_glossary({target_lang: base}, {target_lang: terms}, stored).get(target_lang, [])
        glossary[target_lang] = terms
        db_write_glossary(conn, username, glossary)
        conn.commit()
    return terms


def db_update_document_languages(doc_id: str, source_language: str,
                                 preferred_target_language: Optional[str]) -> bool:
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE documents SET source_language = ?, preferred_target_language = ? WHERE id = ?",
            (source_language, preferred_target_language, doc_id),
        )
        conn.commit()
        return cursor.rowcount > 0


def db_update_processing_policy(doc_id: str, policy: str) -> dict:
    with get_db() as conn:
        cursor = conn.execute("UPDATE documents SET processing_policy = ? WHERE id = ?", (policy, doc_id))
        if cursor.rowcount != 1:
            raise ValueError("document not found")
        conn.commit()
    return db_get_document(doc_id)


def db_update_detected_source_language(doc_id: str, detected_source_language: str,
                                       confidence: Optional[float]) -> bool:
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE documents SET detected_source_language = ?, source_language_confidence = ? WHERE id = ?",
            (detected_source_language, confidence, doc_id),
        )
        conn.commit()
        return cursor.rowcount > 0


# ── 앱 내부 상태 (app_meta) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

def db_get_meta(key: str) -> Optional[str]:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT value FROM app_meta WHERE key = ?", (key,))
        row = cursor.fetchone()
        return row["value"] if row else None


def db_set_meta(key: str, value: str) -> None:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO app_meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value)
        )
        conn.commit()


# ── 지식 그래프 (개념 / 논문 간 인용 엣지) ───────────────────────────────────────

def db_upsert_concept(name: str, normalized_name: str, kind: Optional[str] = None) -> int:
    """개념을 normalized_name 기준으로 upsert하고 concept id를 반환한다."""
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO concepts (name, normalized_name, kind, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(normalized_name) DO UPDATE SET kind = COALESCE(excluded.kind, concepts.kind)
            """,
            (name, normalized_name, kind, created_at)
        )
        cursor.execute("SELECT id FROM concepts WHERE normalized_name = ?", (normalized_name,))
        conn.commit()
        return cursor.fetchone()["id"]


def db_link_paper_concept(doc_id: str, concept_id: int) -> None:
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT OR IGNORE INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)",
            (doc_id, concept_id, created_at)
        )
        conn.commit()


def db_get_concepts_for_docs(doc_ids: List[str]) -> List[Dict[str, Any]]:
    """주어진 문서들에 연결된 (doc_id, concept) 쌍을 모두 반환한다."""
    if not doc_ids:
        return []
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)
        cursor.execute(
            f"""
            SELECT pc.doc_id, c.id AS concept_id, c.name, c.kind
            FROM paper_concepts pc
            JOIN concepts c ON c.id = pc.concept_id
            WHERE pc.doc_id IN ({placeholders})
            """,
            doc_ids
        )
        return [dict(r) for r in cursor.fetchall()]


def db_upsert_paper_edge(doc_id_a: str, doc_id_b: str, edge_type: str, detail: Optional[dict] = None) -> None:
    created_at = datetime.now(timezone.utc).isoformat()
    detail_str = json.dumps(detail, ensure_ascii=False) if detail else None
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO paper_edges (doc_id_a, doc_id_b, edge_type, detail, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(doc_id_a, doc_id_b, edge_type) DO UPDATE SET detail = excluded.detail
            """,
            (doc_id_a, doc_id_b, edge_type, detail_str, created_at)
        )
        conn.commit()


def db_delete_paper_edge(doc_id_a: str, doc_id_b: str, edge_type: str) -> bool:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM paper_edges WHERE doc_id_a = ? AND doc_id_b = ? AND edge_type = ?",
            (doc_id_a, doc_id_b, edge_type),
        )
        deleted = cursor.rowcount > 0
        conn.commit()
        return deleted


def db_delete_paper_edges_by_type_for_docs(doc_ids: List[str], edge_type: str) -> int:
    """주어진 사용자 소유 문서 집합 내부의 특정 edge_type 엣지를 일괄 삭제한다(재분석 초기화용)."""
    if not doc_ids or not edge_type:
        return 0
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)
        cursor.execute(
            f"""
            DELETE FROM paper_edges
            WHERE edge_type = ?
              AND doc_id_a IN ({placeholders})
              AND doc_id_b IN ({placeholders})
            """,
            [edge_type] + list(doc_ids) + list(doc_ids),
        )
        count = cursor.rowcount or 0
        conn.commit()
        return count


def db_get_paper_edges_for_docs(doc_ids: List[str]) -> List[Dict[str, Any]]:
    """양쪽 doc_id가 모두 주어진 집합에 속하는 엣지만 반환한다(다른 사용자
    소유 문서로 향하는 엣지가 섞여 나오지 않도록 호출부에서 doc_ids를
    "이 사용자가 소유한 문서 id 목록"으로 제한해서 넘겨야 한다)."""
    if not doc_ids:
        return []
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)
        cursor.execute(
            f"""
            SELECT doc_id_a, doc_id_b, edge_type, detail, created_at
            FROM paper_edges
            WHERE doc_id_a IN ({placeholders}) AND doc_id_b IN ({placeholders})
            """,
            doc_ids + doc_ids
        )
        edges = []
        for r in cursor.fetchall():
            row = dict(r)
            raw_detail = row.get("detail")
            if raw_detail:
                try:
                    parsed = json.loads(raw_detail)
                    row["detail"] = parsed if isinstance(parsed, dict) else None
                except (TypeError, ValueError):
                    row["detail"] = None
            else:
                row["detail"] = None
            edges.append(row)
        return edges


def _extract_insight_summary(raw_content: Any) -> str:
    """Extract a concise human-readable summary snippet from cached primer/overview JSON."""
    if not isinstance(raw_content, str) or not raw_content.strip():
        return ""
    text = raw_content.strip()
    try:
        parsed = json.loads(text)
    except (TypeError, ValueError):
        parsed = None
    if isinstance(parsed, dict):
        for key in ("hook", "summary", "one_line_summary", "feynman", "overview"):
            val = parsed.get(key)
            if isinstance(val, str) and val.strip():
                clean = " ".join(val.strip().split())
                return clean[:260]
    return ""


def db_get_graph_paper_enrichment(username: str, doc_ids: List[str]) -> Dict[str, Dict[str, Any]]:
    """Batch-fetch lightweight reading stats, cached primer summaries, Q&A counts,
    and highlight counts for Research Graph hover/inspector quick previews."""
    if not doc_ids:
        return {}
    result: Dict[str, Dict[str, Any]] = {
        doc_id: {
            "summary": "",
            "reading_seconds": 0,
            "reading_depth": None,
            "reading_score": 0.0,
            "pages_read": 0,
            "question_count": 0,
            "highlight_count": 0,
        }
        for doc_id in doc_ids
    }
    placeholders = ",".join("?" for _ in doc_ids)
    with get_db() as conn:
        cursor = conn.cursor()

        # 1. Cached primer / overview summary (page_num = 0, current content_revision)
        cursor.execute(
            f"""
            SELECT pi.doc_id, pi.kind, pi.content, pi.saved_at
            FROM page_insights pi
            JOIN documents d ON d.id = pi.doc_id
            WHERE pi.doc_id IN ({placeholders})
              AND pi.page_num = 0
              AND pi.content_revision = COALESCE(d.content_revision, 1)
              AND pi.kind IN ('primer_v2', 'adaptive_briefing_v3', 'document_overview_v2')
            ORDER BY pi.saved_at DESC
            """,
            doc_ids,
        )
        for r in cursor.fetchall():
            did = r["doc_id"]
            if did in result and not result[did]["summary"]:
                snippet = _extract_insight_summary(r["content"])
                if snippet:
                    result[did]["summary"] = snippet

        # 2. Reading analytics stats
        cursor.execute(
            f"""
            SELECT paper_id, reading_score, reading_depth, verified_pages_count,
                   meaningful_pages_count, active_reading_time
            FROM paper_reading_stats
            WHERE username = ? AND paper_id IN ({placeholders})
            """,
            [username, *doc_ids],
        )
        for r in cursor.fetchall():
            did = r["paper_id"]
            if did not in result:
                continue
            result[did]["reading_score"] = float(r["reading_score"] or 0.0)
            result[did]["reading_depth"] = r["reading_depth"]
            result[did]["pages_read"] = int(max(r["verified_pages_count"] or 0, r["meaningful_pages_count"] or 0))
            result[did]["reading_seconds"] = int(r["active_reading_time"] or 0)

        # 3. Fallback total reading time from reading_time table
        cursor.execute(
            f"""
            SELECT doc_id, SUM(seconds) AS total_sec
            FROM reading_time
            WHERE username = ? AND doc_id IN ({placeholders})
            GROUP BY doc_id
            """,
            [username, *doc_ids],
        )
        for r in cursor.fetchall():
            did = r["doc_id"]
            if did in result:
                result[did]["reading_seconds"] = max(result[did]["reading_seconds"], int(r["total_sec"] or 0))

        # 4. User AI questions count per paper
        cursor.execute(
            f"""
            SELECT doc_id, COUNT(*) AS cnt
            FROM chats
            WHERE doc_id IN ({placeholders}) AND role = 'user'
            GROUP BY doc_id
            """,
            doc_ids,
        )
        for r in cursor.fetchall():
            did = r["doc_id"]
            if did in result:
                result[did]["question_count"] = int(r["cnt"] or 0)

        # 5. Highlight/underline counts from mirrored annotations
        cursor.execute(
            f"SELECT doc_id, data FROM annotations WHERE doc_id IN ({placeholders})",
            doc_ids,
        )
        for r in cursor.fetchall():
            did = r["doc_id"]
            if did not in result:
                continue
            try:
                blob = json.loads(r["data"]) if r["data"] else None
            except (TypeError, ValueError):
                continue
            if not isinstance(blob, dict):
                continue
            count = 0
            for items in blob.values():
                if isinstance(items, list):
                    count += sum(1 for item in items if isinstance(item, dict))
            result[did]["highlight_count"] = count

    return result


def db_upsert_concept_edge(concept_id_x: int, concept_id_y: int) -> None:
    """의미가 유사한 두 Concept을 비파괴적으로 연결한다(병합 아님). 대칭
    관계이므로 (a,b)/(b,a) 중복이 생기지 않도록 항상 작은 id를 concept_id_a로
    정렬해서 저장한다."""
    if concept_id_x == concept_id_y:
        return
    concept_id_a, concept_id_b = sorted([concept_id_x, concept_id_y])
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT OR IGNORE INTO concept_edges (concept_id_a, concept_id_b, created_at) VALUES (?, ?, ?)",
            (concept_id_a, concept_id_b, created_at)
        )
        conn.commit()


def db_get_concept_edges_for_concepts(concept_ids: List[int]) -> List[Dict[str, Any]]:
    """양쪽 concept_id가 모두 주어진 집합에 속하는 유사 개념 엣지만 반환한다
    (다른 사용자 소유 문서에서만 등장하는 개념으로 향하는 엣지가 섞이지
    않도록, 호출부에서 concept_ids를 "이 사용자의 그래프에 실제로 등장하는
    concept id 목록"으로 제한해서 넘겨야 한다)."""
    if not concept_ids:
        return []
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in concept_ids)
        cursor.execute(
            f"""
            SELECT concept_id_a, concept_id_b
            FROM concept_edges
            WHERE concept_id_a IN ({placeholders}) AND concept_id_b IN ({placeholders})
            """,
            concept_ids + concept_ids
        )
        return [dict(r) for r in cursor.fetchall()]


# ── 지식 그래프 (질문 노드) ──────────────────────────────────────────────────

def db_link_question_paper(chat_id: int, doc_id: str) -> None:
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT OR IGNORE INTO question_papers (chat_id, doc_id, created_at) VALUES (?, ?, ?)",
            (chat_id, doc_id, created_at)
        )
        conn.commit()


def db_link_question_concept(chat_id: int, concept_id: int) -> None:
    created_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT OR IGNORE INTO question_concepts (chat_id, concept_id, created_at) VALUES (?, ?, ?)",
            (chat_id, concept_id, created_at)
        )
        conn.commit()


def db_mark_question_synced(chat_id: int) -> None:
    synced_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE chats SET graph_synced_at = ? WHERE id = ?", (synced_at, chat_id))
        conn.commit()


def db_get_unsynced_questions(doc_ids: List[str], limit: int = 20) -> List[Dict[str, Any]]:
    """주어진 문서들에 속한 질문(role='user') 중 아직 개념 매칭이 안 된
    것을 오래된 순으로 최대 limit개 반환한다. 비교 세션 채팅은 doc_id가
    documents 테이블에 없는 가상 id(cmp_...)라 이 함수의 doc_ids 스캔에는
    잡히지 않는다 - 비교 채팅의 backfill은 compare_sessions를 별도로
    순회해야 하며, 지식 그래프 조회 시점 backfill(get_graph_data)은
    사용자 소유 문서 기준으로만 동작하므로 범위 밖이다."""
    if not doc_ids:
        return []
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)
        cursor.execute(
            f"""
            SELECT id, doc_id, content
            FROM chats
            WHERE doc_id IN ({placeholders}) AND role = 'user' AND graph_synced_at IS NULL
            ORDER BY id ASC
            LIMIT ?
            """,
            doc_ids + [limit]
        )
        return [dict(r) for r in cursor.fetchall()]


def db_get_question_count_for_concepts(concept_ids: List[int]) -> Dict[int, int]:
    if not concept_ids:
        return {}
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in concept_ids)
        cursor.execute(
            f"""
            SELECT concept_id, COUNT(*) AS cnt
            FROM question_concepts
            WHERE concept_id IN ({placeholders})
            GROUP BY concept_id
            """,
            concept_ids
        )
        return {r["concept_id"]: r["cnt"] for r in cursor.fetchall()}


def db_get_question_doc_concept_counts(doc_ids: List[str]) -> Dict[Tuple[str, int], int]:
    """(논문, 개념) 쌍마다 그 논문에 대해 그 개념과 관련된 질문이 몇 개 있었는지 센다.
    새 테이블 없이 question_papers(질문-논문)와 question_concepts(질문-개념)를 chat_id로
    조인해 교집합만 집계한다 - Concept Heatmap 매트릭스의 셀 강도에 쓰인다."""
    if not doc_ids:
        return {}
    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)
        cursor.execute(
            f"""
            SELECT qp.doc_id, qc.concept_id, COUNT(*) AS cnt
            FROM question_papers qp
            JOIN question_concepts qc ON qc.chat_id = qp.chat_id
            WHERE qp.doc_id IN ({placeholders})
            GROUP BY qp.doc_id, qc.concept_id
            """,
            doc_ids
        )
        return {(r["doc_id"], r["concept_id"]): r["cnt"] for r in cursor.fetchall()}


def db_get_related_questions_for_concept(concept_id: int, limit: int = 50) -> List[Dict[str, Any]]:
    """이 Concept과 연결된 질문들을 최신순으로 반환한다(소속 논문 제목 포함)."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT c.content, c.created_at, d.id AS doc_id, d.filename, d.metadata
            FROM question_concepts qc
            JOIN chats c ON c.id = qc.chat_id
            LEFT JOIN question_papers qp ON qp.chat_id = c.id
            LEFT JOIN documents d ON d.id = qp.doc_id
            WHERE qc.concept_id = ?
            ORDER BY c.id DESC
            LIMIT ?
            """,
            (concept_id, limit)
        )
        results = []
        for r in cursor.fetchall():
            row = dict(r)
            metadata = json.loads(row["metadata"]) if row.get("metadata") else {}
            results.append({
                "content": row["content"],
                "created_at": row["created_at"],
                "doc_id": row.get("doc_id"),
                "doc_title": metadata.get("title") or row.get("filename"),
            })
        return results


def db_get_related_questions_for_doc(doc_id: str, limit: int = 50) -> List[Dict[str, Any]]:
    """이 논문에 대해 오간 질문들을 최신순으로 반환한다."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT c.id, c.content, c.created_at
            FROM question_papers qp
            JOIN chats c ON c.id = qp.chat_id
            WHERE qp.doc_id = ?
            ORDER BY c.id DESC
            LIMIT ?
            """,
            (doc_id, limit)
        )
        return [dict(r) for r in cursor.fetchall()]


def db_get_all_concepts() -> List[Dict[str, Any]]:
    """전체 개념 목록을 반환한다. concepts 테이블은 normalized_name으로만
    전역 중복 제거되며(사용자별로 분리되지 않음, paper_concepts를 통해 어떤
    문서에 연결됐는지로만 사용자 범위가 결정된다), AI Graph Linking(새 개념과
    기존 개념의 유사도 비교)에 필요한 "기존 개념 전체 이름 목록"을 얻기 위해
    쓰인다."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, name, normalized_name FROM concepts")
        return [dict(r) for r in cursor.fetchall()]


def db_search_graph_nodes(doc_ids: List[str], query: str) -> Dict[str, List[str]]:
    """이 사용자가 소유한 doc_ids 범위 안에서 논문/개념/메모(Note)/질문을
    검색해 매칭된 그래프 노드 id를 타입별로 반환한다. 질문은 그래프 노드가
    아니므로, 매칭되면 그 질문이 연결된 concept/paper 노드로 대체 매핑한다."""
    trimmed = (query or "").strip()
    if not doc_ids or not trimmed:
        return {"paper": [], "concept": [], "note": []}

    like_query = f"%{_escape_like(trimmed)}%"
    needle = trimmed.lower()
    paper_ids: set = set()
    concept_ids: set = set()
    note_ids: set = set()

    with get_db() as conn:
        cursor = conn.cursor()
        placeholders = ",".join("?" for _ in doc_ids)

        cursor.execute(
            f"""
            SELECT id FROM documents
            WHERE id IN ({placeholders})
              AND (filename LIKE ? ESCAPE '\\' OR metadata LIKE ? ESCAPE '\\')
            """,
            doc_ids + [like_query, like_query]
        )
        paper_ids.update(r["id"] for r in cursor.fetchall())

        cursor.execute(
            f"""
            SELECT DISTINCT c.id FROM concepts c
            JOIN paper_concepts pc ON pc.concept_id = c.id
            WHERE pc.doc_id IN ({placeholders}) AND c.name LIKE ? ESCAPE '\\'
            """,
            doc_ids + [like_query]
        )
        concept_ids.update(r["id"] for r in cursor.fetchall())

        cursor.execute(
            f"SELECT doc_id, data FROM memos WHERE doc_id IN ({placeholders}) AND data LIKE ? ESCAPE '\\'",
            doc_ids + [like_query]
        )
        for r in cursor.fetchall():
            try:
                blob = json.loads(r["data"])
            except (TypeError, ValueError):
                continue
            if not isinstance(blob, dict):
                continue
            for items in blob.values():
                if not isinstance(items, list):
                    continue
                for item in items:
                    if not isinstance(item, dict) or not item.get("id"):
                        continue
                    if any(
                        isinstance(item.get(field), str) and needle in item.get(field).lower()
                        for field in ("content", "text", "sentenceText")
                    ):
                        note_ids.add(f"{r['doc_id']}:{item['id']}")

        cursor.execute(
            f"SELECT id FROM chats WHERE doc_id IN ({placeholders}) AND role = 'user' AND content LIKE ? ESCAPE '\\'",
            doc_ids + [like_query]
        )
        chat_ids = [r["id"] for r in cursor.fetchall()]
        if chat_ids:
            chat_placeholders = ",".join("?" for _ in chat_ids)
            cursor.execute(
                f"SELECT DISTINCT doc_id FROM question_papers WHERE chat_id IN ({chat_placeholders})",
                chat_ids
            )
            paper_ids.update(r["doc_id"] for r in cursor.fetchall())
            cursor.execute(
                f"SELECT DISTINCT concept_id FROM question_concepts WHERE chat_id IN ({chat_placeholders})",
                chat_ids
            )
            concept_ids.update(r["concept_id"] for r in cursor.fetchall())

    return {
        "paper": [f"paper:{d}" for d in paper_ids],
        "concept": [f"concept:{c}" for c in concept_ids],
        "note": [f"note:{n}" for n in note_ids],
    }


# ── 메모 / 하이라이트 서버 미러 ───────────────────────────────────────────────

def db_get_annotations(doc_id: str) -> Optional[Dict[str, Any]]:
    from services.annotation_sync import get_snapshot
    return get_snapshot("annotations", doc_id)


def db_put_annotations(doc_id: str, data: dict) -> None:
    from services.annotation_sync import legacy_merge
    legacy_merge("annotations", doc_id, data)


def db_get_memos(doc_id: str) -> Optional[Dict[str, Any]]:
    from services.annotation_sync import get_snapshot
    return get_snapshot("memos", doc_id)


def db_put_memos(doc_id: str, data: dict) -> None:
    from services.annotation_sync import legacy_merge
    legacy_merge("memos", doc_id, data)


def db_get_memo_counts_for_docs(doc_ids: List[str]) -> Dict[str, int]:
    """문서별 메모 개수를 반환한다. 메모는 문서당 1개의 JSON blob으로
    저장되어 있어(_queue_note_nodes와 동일한 이유) SQL COUNT로 셀 수 없고
    각 blob을 순회해 항목 수를 더해야 한다. 메모가 0개인 문서는 결과에
    포함하지 않는다(호출부가 .get(doc_id, 0)으로 기본값을 다루도록)."""
    if not doc_ids:
        return {}
    counts = {}
    for doc_id in doc_ids:
        mirrored = db_get_memos(doc_id)
        total = sum(len(items or []) for items in (mirrored or {}).get("data", {}).values())
        if total:
            counts[doc_id] = total
    return counts


def db_add_reading_time(doc_id: str, username: str, category: str, seconds: int, request_id: Optional[str] = None, recorded_day: Optional[str] = None) -> None:
    """뷰어/비교 화면 하트비트로 들어온 경과 초를 (doc_id, username, 오늘 날짜,
    category) 버킷에 누적한다. 하루 단위로 쌓아두면 캘린더 히트맵/기간별 통계를
    reading_time만으로 바로 집계할 수 있다.
    논문이 나중에 영구 삭제되더라도 제목을 보존하기 위해 documents 테이블에서
    현재 제목을 조회해 doc_title 컬럼에 스냅샷한다."""
    if seconds <= 0:
        return
    day = recorded_day or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        if request_id:
            cursor.execute(
                "INSERT OR IGNORE INTO reading_time_receipts (username, request_id) VALUES (?, ?)",
                (username, request_id),
            )
            if cursor.rowcount == 0:
                return
        # 논문 제목 스냅샷: 영구 삭제 후에도 제목을 복원하기 위해 저장
        doc_title: Optional[str] = None
        try:
            cursor.execute(
                "SELECT filename, metadata FROM documents WHERE id = ?",
                (doc_id,)
            )
            row = cursor.fetchone()
            if row:
                meta = json.loads(row["metadata"]) if row["metadata"] else {}
                doc_title = meta.get("title") or row["filename"] or None
        except Exception:
            pass

        cursor.execute(
            """
            INSERT INTO reading_time (doc_id, username, day, category, seconds, updated_at, doc_title)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(doc_id, username, day, category)
            DO UPDATE SET
                seconds = seconds + excluded.seconds,
                updated_at = excluded.updated_at,
                doc_title = COALESCE(excluded.doc_title, reading_time.doc_title)
            """,
            (doc_id, username, day, category, int(seconds), now, doc_title)
        )
        conn.commit()


def db_get_reading_time_stats(username: str, since_days: Optional[int] = None, document_mode: Optional[str] = None) -> Dict[str, Any]:
    """사용자의 실측 읽기 시간을 세 가지 형태로 집계해서 반환한다:
    - total_seconds_by_category: {"reading": n, "chat": n, "compare": n} (시간 분포용)
    - total_seconds_by_doc: {doc_id: seconds} (Top Papers by Reading Time용, 카테고리 무관 합계)
    - total_seconds_by_day: {"YYYY-MM-DD": seconds} (일별 총 읽기 시간)
    since_days가 주어지면 오늘 포함 최근 N일로 제한한다."""
    with get_db() as conn:
        cursor = conn.cursor()
        params: List[Any] = [username]
        day_filter = ""
        if since_days is not None:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=since_days - 1)).strftime("%Y-%m-%d")
            day_filter = " AND day >= ?"
            params.append(cutoff)
        mode_join = ""
        if document_mode is not None:
            mode_join = " JOIN documents d ON d.id = rt.doc_id"
            day_filter += " AND d.document_mode = ?"
            params.append(document_mode)
        cursor.execute(
            f"SELECT rt.doc_id, rt.day, rt.category, rt.seconds FROM reading_time rt{mode_join} WHERE rt.username = ?{day_filter}",
            params,
        )
        rows = cursor.fetchall()

    by_category: Dict[str, int] = {}
    by_doc: Dict[str, int] = {}
    by_day: Dict[str, int] = {}
    total_seconds = 0
    for r in rows:
        by_category[r["category"]] = by_category.get(r["category"], 0) + r["seconds"]
        by_doc[r["doc_id"]] = by_doc.get(r["doc_id"], 0) + r["seconds"]
        by_day[r["day"]] = by_day.get(r["day"], 0) + r["seconds"]
        total_seconds += r["seconds"]

    # doc별 저장된 제목 스냅샷 조회 (영구 삭제된 논문 제목 복원용)
    title_by_doc: Dict[str, str] = {}
    with get_db() as conn:
        cursor = conn.cursor()
        try:
            cursor.execute(
                "SELECT doc_id, doc_title FROM reading_time WHERE username = ? AND doc_title IS NOT NULL GROUP BY doc_id",
                (username,)
            )
            for tr in cursor.fetchall():
                if tr["doc_id"] and tr["doc_title"]:
                    title_by_doc[tr["doc_id"]] = tr["doc_title"]
        except Exception:
            pass

    return {
        "total_seconds": total_seconds,
        "total_seconds_by_category": by_category,
        "total_seconds_by_doc": by_doc,
        "total_seconds_by_day": by_day,
        "title_by_doc": title_by_doc,
    }


def db_get_latest_reading_session(paper_id: str, username: str) -> Optional[Dict[str, Any]]:
    """Gets the most recently updated reading session for a given paper and user."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, paper_id, started_at, ended_at, active_reading_time, version,
                   page_sessions_json, interaction_summary_json, reading_depth,
                   reading_score, reading_confidence, verified_pages_count,
                   verified_pages_json, total_pages, reading_activity,
                   minimum_evidence_time, analytics_version, created_at, updated_at
            FROM reading_sessions
            WHERE username = ? AND paper_id = ?
            ORDER BY updated_at DESC LIMIT 1
            """,
            (username, paper_id),
        )
        row = cursor.fetchone()
        if not row:
            return None
        return dict(row)


def db_get_reading_session(session_id: str, username: str) -> Optional[Dict[str, Any]]:
    """Gets a specific reading session by ID."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, paper_id, started_at, ended_at, active_reading_time, version,
                   page_sessions_json, interaction_summary_json, reading_depth,
                   reading_score, reading_confidence, verified_pages_count,
                   verified_pages_json, total_pages, reading_activity,
                   minimum_evidence_time, analytics_version, created_at, updated_at
            FROM reading_sessions
            WHERE id = ? AND username = ?
            """,
            (session_id, username),
        )
        row = cursor.fetchone()
        if not row:
            return None
        return dict(row)


def db_save_reading_session(
    session_id: str,
    username: str,
    paper_id: str,
    started_at: str,
    ended_at: Optional[str],
    active_reading_time: int,
    version: int,
    page_sessions_json: str,
    interaction_summary_json: str,
    reading_depth: str,
    reading_score: float,
    reading_confidence: float,
    verified_pages_count: int,
    total_pages: int,
    reading_activity: str = "unclassified",
    minimum_evidence_time: float = 90.0,
    verified_pages_json: Optional[str] = None,
    analytics_version: int = 3,
) -> bool:
    """Insert a session or replace it only with a newer heartbeat version."""
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO reading_sessions (
                id, username, paper_id, started_at, ended_at, active_reading_time, version,
                page_sessions_json, interaction_summary_json, reading_depth,
                reading_score, reading_confidence, verified_pages_count, total_pages,
                reading_activity, minimum_evidence_time, verified_pages_json,
                analytics_version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                ended_at = excluded.ended_at,
                active_reading_time = excluded.active_reading_time,
                version = excluded.version,
                page_sessions_json = excluded.page_sessions_json,
                interaction_summary_json = excluded.interaction_summary_json,
                reading_depth = excluded.reading_depth,
                reading_score = excluded.reading_score,
                reading_confidence = excluded.reading_confidence,
                verified_pages_count = excluded.verified_pages_count,
                verified_pages_json = excluded.verified_pages_json,
                total_pages = excluded.total_pages,
                reading_activity = excluded.reading_activity,
                minimum_evidence_time = excluded.minimum_evidence_time,
                analytics_version = excluded.analytics_version,
                updated_at = excluded.updated_at
            WHERE excluded.version > reading_sessions.version
            """,
            (
                session_id,
                username,
                paper_id,
                started_at,
                ended_at,
                active_reading_time,
                version,
                page_sessions_json,
                interaction_summary_json,
                reading_depth,
                reading_score,
                reading_confidence,
                verified_pages_count,
                total_pages,
                reading_activity,
                minimum_evidence_time,
                verified_pages_json,
                analytics_version,
                now_iso,
                now_iso,
            ),
        )
        saved = cursor.rowcount > 0
        conn.commit()
        return saved


def db_get_reading_sessions_for_user(username: str) -> List[Dict[str, Any]]:
    """Return Reading Analytics sessions for Timeline, newest first."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT rs.id, rs.paper_id, rs.started_at, rs.ended_at,
                   rs.active_reading_time, rs.version, rs.page_sessions_json,
                   rs.reading_depth, rs.reading_score, rs.reading_confidence,
                   rs.verified_pages_count, rs.verified_pages_json,
                   rs.total_pages, rs.reading_activity,
                   rs.minimum_evidence_time, rs.analytics_version, rs.updated_at,
                   titles.doc_title
            FROM reading_sessions AS rs
            LEFT JOIN (
                SELECT doc_id, MAX(doc_title) AS doc_title
                FROM reading_time
                WHERE username = ? AND doc_title IS NOT NULL
                GROUP BY doc_id
            ) AS titles ON titles.doc_id = rs.paper_id
            WHERE rs.username = ?
            ORDER BY rs.started_at DESC
            """,
            (username, username),
        )
        return [dict(row) for row in cursor.fetchall()]


def db_get_user_reading_profile(username: str) -> Dict[str, Any]:
    """Gets or initializes the user EMA reading profile."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT ema_seconds_per_page, session_count FROM user_reading_profiles WHERE username = ?",
            (username,),
        )
        row = cursor.fetchone()
        if not row:
            return {"ema_seconds_per_page": 600.0, "session_count": 0}
        return dict(row)


def db_save_user_reading_profile(username: str, ema_seconds_per_page: float, session_count: int) -> None:
    """Updates user EMA profile."""
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO user_reading_profiles (username, ema_seconds_per_page, session_count, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(username) DO UPDATE SET
                ema_seconds_per_page = excluded.ema_seconds_per_page,
                session_count = excluded.session_count,
                updated_at = excluded.updated_at
            """,
            (username, ema_seconds_per_page, session_count, now_iso),
        )
        conn.commit()



def db_upsert_reading_page_evidence(
    username: str,
    paper_id: str,
    source_session_id: str,
    page_evidence: Dict[int, Dict[str, float]],
    total_pages: int,
) -> Optional[Dict[str, Any]]:
    """Keep the strongest evidence per page and refresh cumulative paper stats."""
    if not page_evidence:
        return db_get_paper_reading_stats(paper_id, username)

    from services.reading_analytics import calculate_paper_reading_analytics

    now_iso = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        for page, evidence in page_evidence.items():
            conn.execute(
                """
                INSERT INTO reading_page_evidence (
                    username, paper_id, page_number, best_score, evidence_time,
                    interaction_quality, source_session_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(username, paper_id, page_number) DO UPDATE SET
                    best_score = excluded.best_score,
                    evidence_time = excluded.evidence_time,
                    interaction_quality = excluded.interaction_quality,
                    source_session_id = excluded.source_session_id,
                    updated_at = excluded.updated_at
                WHERE excluded.best_score > reading_page_evidence.best_score
                   OR (
                        excluded.best_score = reading_page_evidence.best_score
                        AND excluded.evidence_time > reading_page_evidence.evidence_time
                   )
                """,
                (
                    username, paper_id, int(page), float(evidence.get("score", 0.0)),
                    float(evidence.get("evidence_time", 0.0)),
                    float(evidence.get("interaction_quality", 0.0)),
                    source_session_id, now_iso,
                ),
            )

        rows = conn.execute(
            """
            SELECT page_number, best_score, evidence_time, interaction_quality
            FROM reading_page_evidence
            WHERE username = ? AND paper_id = ?
            ORDER BY page_number
            """,
            (username, paper_id),
        ).fetchall()
        cumulative_evidence = {
            row["page_number"]: {
                "score": row["best_score"],
                "evidence_time": row["evidence_time"],
                "interaction_quality": row["interaction_quality"],
            }
            for row in rows
        }
        previous = conn.execute(
            """
            SELECT reading_score, reading_depth
            FROM paper_reading_stats
            WHERE username = ? AND paper_id = ?
            """,
            (username, paper_id),
        ).fetchone()
        session_totals = conn.execute(
            """
            SELECT COALESCE(SUM(active_reading_time), 0) AS active_time,
                   COALESCE(MAX(total_pages), 0) AS total_pages
            FROM reading_sessions
            WHERE username = ? AND paper_id = ?
              AND reading_activity IN ('browsed', 'read')
            """,
            (username, paper_id),
        ).fetchone()
        aggregate = calculate_paper_reading_analytics(
            cumulative_evidence,
            total_pages=max(total_pages, session_totals["total_pages"] or 0),
            active_reading_time=session_totals["active_time"] or 0,
            previous_reading_score=previous["reading_score"] if previous else 0.0,
            previous_reading_depth=previous["reading_depth"] if previous else "Opened",
        )
        conn.execute(
            """
            INSERT INTO paper_reading_stats (
                username, paper_id, reading_score, reading_confidence, reading_depth,
                verified_pages_count, meaningful_pages_count, total_pages,
                active_reading_time, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(username, paper_id) DO UPDATE SET
                reading_score = excluded.reading_score,
                reading_confidence = excluded.reading_confidence,
                reading_depth = excluded.reading_depth,
                verified_pages_count = excluded.verified_pages_count,
                meaningful_pages_count = excluded.meaningful_pages_count,
                total_pages = excluded.total_pages,
                active_reading_time = excluded.active_reading_time,
                updated_at = excluded.updated_at
            """,
            (
                username, paper_id, aggregate.readingScore, aggregate.readingConfidence,
                aggregate.readingDepth, aggregate.verifiedPagesCount,
                aggregate.meaningfulPagesCount, aggregate.totalPages,
                int(aggregate.activeReadingTime), now_iso,
            ),
        )
        conn.commit()

    return db_get_paper_reading_stats(paper_id, username)


def db_get_paper_reading_stats(paper_id: str, username: str) -> Optional[Dict[str, Any]]:
    """Return cumulative paper analytics and strongest page scores."""
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT paper_id, reading_score, reading_confidence, reading_depth,
                   verified_pages_count, meaningful_pages_count, total_pages,
                   active_reading_time, updated_at
            FROM paper_reading_stats
            WHERE username = ? AND paper_id = ?
            """,
            (username, paper_id),
        ).fetchone()
        if not row:
            return None
        result = dict(row)
        page_rows = conn.execute(
            """
            SELECT page_number, best_score
            FROM reading_page_evidence
            WHERE username = ? AND paper_id = ?
            ORDER BY page_number
            """,
            (username, paper_id),
        ).fetchall()
        result["page_scores"] = {
            row["page_number"]: row["best_score"] for row in page_rows
        }
        return result

def db_migrate_reading_analytics_v2() -> None:
    """Recalculate legacy sessions and rebuild EMA from meaningful page visits."""
    from services.reading_analytics import (
        InteractionSummary, PageSession,
        ReadingSessionPayload, count_meaningful_page_sessions,
        process_reading_analytics, update_user_ema,
    )

    target_version = 2

    with get_db() as conn:
        affected_rows = conn.execute(
            "SELECT DISTINCT username FROM reading_sessions WHERE analytics_version < ?",
            (target_version,),
        ).fetchall()
        affected_users = [row["username"] for row in affected_rows]
        if not affected_users:
            return

        placeholders = ",".join("?" for _ in affected_users)
        rows = conn.execute(
            f"""
            SELECT id, username, paper_id, version, active_reading_time, ended_at,
                   page_sessions_json, interaction_summary_json, total_pages, analytics_version
            FROM reading_sessions
            WHERE username IN ({placeholders})
            ORDER BY username, started_at, created_at
            """,
            affected_users,
        ).fetchall()

        profiles = {username: (600.0, 0) for username in affected_users}
        for row in rows:
            username = row["username"]
            user_ema, session_count = profiles[username]
            try:
                raw_pages = json.loads(row["page_sessions_json"] or "[]")
                raw_interaction = json.loads(row["interaction_summary_json"] or "{}")
                page_sessions = [
                    PageSession(**page) for page in raw_pages if isinstance(page, dict)
                ]
                interaction = InteractionSummary(**raw_interaction)
                payload = ReadingSessionPayload(
                    sessionId=row["id"],
                    paperId=row["paper_id"],
                    version=max(0, row["version"] or 0),
                    currentPage=max([page.page for page in page_sessions], default=1),
                    activeReadingTime=max(0, row["active_reading_time"] or 0),
                    pageSessions=page_sessions,
                    interactionSummary=interaction,
                )
            except (TypeError, ValueError, json.JSONDecodeError):
                conn.execute(
                    "UPDATE reading_sessions SET analytics_version = ? WHERE id = ?",
                    (target_version, row["id"]),
                )
                continue

            if (row["analytics_version"] < target_version):
                result = process_reading_analytics(
                    payload, max(0, row["total_pages"] or 0), user_ema,
                )
                verified_pages = sorted(
                    page for page, score in result.pageScores.items() if score >= 50.0
                )
                conn.execute(
                    """
                    UPDATE reading_sessions
                    SET reading_depth = ?, reading_score = ?, reading_confidence = ?,
                        verified_pages_count = ?, verified_pages_json = ?, total_pages = ?,
                        reading_activity = ?, minimum_evidence_time = ?, analytics_version = ?
                    WHERE id = ?
                    """,
                    (
                        result.readingDepth, result.readingScore, result.readingConfidence,
                        result.verifiedPagesCount, json.dumps(verified_pages), result.totalPages,
                        result.readingActivity, result.minimumEvidenceTime,
                        target_version, row["id"],
                    ),
                )

            meaningful_pages = count_meaningful_page_sessions(page_sessions)
            if row["ended_at"] and meaningful_pages > 0:
                profiles[username] = update_user_ema(
                    user_ema, session_count, payload.activeReadingTime, meaningful_pages,
                )

        now_iso = datetime.now(timezone.utc).isoformat()
        for username, (ema_seconds, session_count) in profiles.items():
            conn.execute(
                """
                INSERT INTO user_reading_profiles
                    (username, ema_seconds_per_page, session_count, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(username) DO UPDATE SET
                    ema_seconds_per_page = excluded.ema_seconds_per_page,
                    session_count = excluded.session_count,
                    updated_at = excluded.updated_at
                """,
                (username, ema_seconds, session_count, now_iso),
            )
        conn.commit()



def db_migrate_reading_analytics_v3() -> None:
    """Build cumulative per-page evidence for installations upgrading to v3."""
    from services.reading_analytics import (
        READING_ANALYTICS_VERSION, PageSession, build_page_evidence,
    )

    with get_db() as conn:
        affected = conn.execute(
            """
            SELECT DISTINCT username
            FROM reading_sessions
            WHERE analytics_version < ?
            """,
            (READING_ANALYTICS_VERSION,),
        ).fetchall()
        affected_users = [row["username"] for row in affected]
        if not affected_users:
            return
        placeholders = ",".join("?" for _ in affected_users)
        rows = conn.execute(
            f"""
            SELECT id, username, paper_id, page_sessions_json, total_pages,
                   reading_activity
            FROM reading_sessions
            WHERE username IN ({placeholders})
            ORDER BY started_at, created_at
            """,
            affected_users,
        ).fetchall()
        profile_rows = conn.execute(
            f"""
            SELECT username, ema_seconds_per_page
            FROM user_reading_profiles
            WHERE username IN ({placeholders})
            """,
            affected_users,
        ).fetchall()
        profiles = {
            row["username"]: row["ema_seconds_per_page"] for row in profile_rows
        }
        conn.execute(
            f"DELETE FROM reading_page_evidence WHERE username IN ({placeholders})",
            affected_users,
        )
        conn.execute(
            f"DELETE FROM paper_reading_stats WHERE username IN ({placeholders})",
            affected_users,
        )
        conn.commit()

    for row in rows:
        if row["reading_activity"] not in ("browsed", "read"):
            continue
        try:
            raw_pages = json.loads(row["page_sessions_json"] or "[]")
            page_sessions = [
                PageSession(**page) for page in raw_pages if isinstance(page, dict)
            ]
        except (TypeError, ValueError, json.JSONDecodeError):
            continue
        user_ema = profiles.get(row["username"], 600.0)
        evidence = build_page_evidence(
            page_sessions, user_ema, max(0, row["total_pages"] or 0),
        )
        if evidence:
            db_upsert_reading_page_evidence(
                row["username"], row["paper_id"], row["id"], evidence,
                max(0, row["total_pages"] or 0),
            )

    with get_db() as conn:
        conn.execute(
            f"""
            UPDATE reading_sessions
            SET analytics_version = ?
            WHERE username IN ({placeholders})
            """,
            [READING_ANALYTICS_VERSION, *affected_users],
        )
        conn.commit()

def db_backfill_document_titles() -> None:
    """Restore extracted paper titles lost by legacy metadata replacement."""
    from services.pdf_parser import get_pdf_metadata

    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, pdf_path, metadata FROM documents WHERE is_deleted = 0"
        ).fetchall()

    for row in rows:
        try:
            metadata = json.loads(row["metadata"] or "{}")
        except (TypeError, json.JSONDecodeError):
            metadata = {}
        if (metadata.get("title") or not os.path.isfile(row["pdf_path"] or "")):
            continue
        try:
            title = (get_pdf_metadata(row["pdf_path"]).get("title") or "").strip()
        except Exception:
            continue
        if not title:
            continue
        metadata["title"] = title
        with get_db() as conn:
            conn.execute(
                "UPDATE documents SET metadata = ? WHERE id = ?",
                (json.dumps(metadata, ensure_ascii=False), row["id"]),
            )
            conn.execute(
                "UPDATE reading_time SET doc_title = ? WHERE doc_id = ?",
                (title, row["id"]),
            )
            conn.commit()


def db_get_all_reading_analytics_summary(username: str, since_days: Optional[int] = None, document_mode: Optional[str] = None) -> Dict[str, Any]:
    """Aggregate cumulative paper achievements for dashboard and history."""
    with get_db() as conn:
        params: List[Any] = [username]
        day_filter = ""
        if since_days is not None:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=since_days - 1)).strftime("%Y-%m-%d")
            day_filter = " AND updated_at >= ?"
            params.append(cutoff)

        mode_join = ""
        if document_mode is not None:
            mode_join = " JOIN documents d ON d.id = prs.paper_id"
            day_filter += " AND d.document_mode = ?"
            params.append(document_mode)
        rows = conn.execute(
            f"""
            SELECT prs.paper_id, prs.reading_score, prs.reading_confidence, prs.reading_depth,
                   prs.verified_pages_count, prs.meaningful_pages_count, prs.total_pages,
                   prs.active_reading_time, prs.updated_at
            FROM paper_reading_stats prs{mode_join}
            WHERE prs.username = ?{day_filter}
            ORDER BY prs.updated_at DESC
            """,
            params,
        ).fetchall()

    paper_stats = {row["paper_id"]: dict(row) for row in rows}
    scores = [row["reading_score"] for row in rows]
    confidences = [row["reading_confidence"] for row in rows]
    return {
        "overall_avg_score": round(sum(scores) / len(scores), 1) if scores else 0.0,
        "overall_avg_confidence": round(sum(confidences) / len(confidences), 1) if confidences else 0.0,
        "overall_verified_pages": sum(row["verified_pages_count"] for row in rows),
        "total_active_reading_time": sum(row["active_reading_time"] for row in rows),
        "paper_stats": paper_stats,
    }


# ── Research Whiteboards ────────────────────────────────────────────────────

def db_list_whiteboards(username: str) -> List[Dict[str, Any]]:
    """List whiteboards owned by the user ordered by most recently updated."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, username, title, viewport_json, state_json, version, created_at, updated_at
            FROM research_whiteboards
            WHERE username = ?
            ORDER BY updated_at DESC, created_at DESC
            """,
            (username,),
        ).fetchall()
    return [dict(row) for row in rows]


def db_get_whiteboard(board_id: str, username: str) -> Optional[Dict[str, Any]]:
    """Fetch a single whiteboard scoped to its owner."""
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT id, username, title, viewport_json, state_json, version, created_at, updated_at
            FROM research_whiteboards
            WHERE id = ? AND username = ?
            """,
            (board_id, username),
        ).fetchone()
    return dict(row) if row else None


def db_create_whiteboard(
    board_id: str,
    username: str,
    title: str,
    viewport_json: str,
    state_json: str,
) -> Dict[str, Any]:
    """Create and return a new research whiteboard."""
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO research_whiteboards
                (id, username, title, viewport_json, state_json, version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (board_id, username, title, viewport_json, state_json, now, now),
        )
        conn.commit()
    return {
        "id": board_id,
        "username": username,
        "title": title,
        "viewport_json": viewport_json,
        "state_json": state_json,
        "version": 1,
        "created_at": now,
        "updated_at": now,
    }


def db_update_whiteboard(
    board_id: str,
    username: str,
    *,
    title: Optional[str] = None,
    viewport_json: Optional[str] = None,
    state_json: Optional[str] = None,
    expected_version: Optional[int] = None,
) -> tuple[Optional[Dict[str, Any]], bool]:
    """Update a whiteboard and atomically increment version.

    Moving the view alone is not an edit: it leaves the version and the
    modified time as they are.

    Returns ``(record, conflict)``. When the whiteboard does not exist or is
    owned by another user, returns ``(None, False)``. When ``expected_version``
    is provided and differs from the stored version, returns ``(current, True)``
    without mutating the row.
    """
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        existing = conn.execute(
            """
            SELECT id, username, title, viewport_json, state_json, version, created_at, updated_at
            FROM research_whiteboards
            WHERE id = ? AND username = ?
            """,
            (board_id, username),
        ).fetchone()
        if not existing:
            return None, False
        current = dict(existing)
        if expected_version is not None and current["version"] != expected_version:
            return current, True

        next_title = title if title is not None else current["title"]
        next_viewport = viewport_json if viewport_json is not None else current["viewport_json"]
        next_state = state_json if state_json is not None else current["state_json"]
        next_version = int(current["version"]) + 1
        if title is None and state_json is None:
            next_version, now = int(current["version"]), current["updated_at"]

        if expected_version is not None:
            cur = conn.execute(
                """
                UPDATE research_whiteboards
                SET title = ?, viewport_json = ?, state_json = ?, version = ?, updated_at = ?
                WHERE id = ? AND username = ? AND version = ?
                """,
                (next_title, next_viewport, next_state, next_version, now, board_id, username, expected_version),
            )
            if cur.rowcount == 0:
                latest = conn.execute(
                    """
                    SELECT id, username, title, viewport_json, state_json, version, created_at, updated_at
                    FROM research_whiteboards
                    WHERE id = ? AND username = ?
                    """,
                    (board_id, username),
                ).fetchone()
                return (dict(latest) if latest else None), True
        else:
            conn.execute(
                """
                UPDATE research_whiteboards
                SET title = ?, viewport_json = ?, state_json = ?, version = ?, updated_at = ?
                WHERE id = ? AND username = ?
                """,
                (next_title, next_viewport, next_state, next_version, now, board_id, username),
            )
        conn.commit()
    return {
        "id": board_id,
        "username": username,
        "title": next_title,
        "viewport_json": next_viewport,
        "state_json": next_state,
        "version": next_version,
        "created_at": current["created_at"],
        "updated_at": now,
    }, False


def db_delete_whiteboard(board_id: str, username: str) -> bool:
    """Delete an owned whiteboard. Returns True if a row was removed."""
    with get_db() as conn:
        cur = conn.execute(
            "DELETE FROM research_whiteboards WHERE id = ? AND username = ?",
            (board_id, username),
        )
        conn.commit()
    return cur.rowcount > 0


def db_get_shared_concepts_for_docs(doc_ids: List[str]) -> Dict[tuple[str, str], List[str]]:
    """Return shared concept names keyed by ordered ``(doc_a, doc_b)`` pairs."""
    unique_ids = list(dict.fromkeys(doc_ids))
    if len(unique_ids) < 2:
        return {}
    placeholders = ",".join("?" for _ in unique_ids)
    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT pc.doc_id, c.name
            FROM paper_concepts pc
            JOIN concepts c ON c.id = pc.concept_id
            WHERE pc.doc_id IN ({placeholders})
            """,
            unique_ids,
        ).fetchall()
    by_concept: Dict[str, List[str]] = {}
    for row in rows:
        by_concept.setdefault(row["name"], []).append(row["doc_id"])
    shared: Dict[tuple[str, str], List[str]] = {}
    for concept_name, linked_docs in by_concept.items():
        deduped = sorted(set(linked_docs))
        if len(deduped) < 2:
            continue
        for i in range(len(deduped)):
            for j in range(i + 1, len(deduped)):
                pair = (deduped[i], deduped[j])
                shared.setdefault(pair, []).append(concept_name)
    return shared


# ── Paper2Code ───────────────────────────────────────────────────────────────


def _p2c_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _p2c_json_loads(raw: Any, default: Any) -> Any:
    if raw is None or raw == "":
        return None if default is None else json.loads(json.dumps(default))
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None if default is None else json.loads(json.dumps(default))


def _p2c_json_dumps(value: Any, *, default_json: Optional[str] = None) -> Optional[str]:
    if value is None:
        return default_json
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def _decode_p2c_eligibility(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "doc_id": data["doc_id"],
        "content_revision": int(data["content_revision"]),
        "status": data["status"],
        "eligible": bool(data["eligible"]),
        "domain_category": data["domain_category"],
        "reason": data["reason"],
        "suggested_language": data["suggested_language"],
        "suggested_framework": data["suggested_framework"],
        "prose_language": data["prose_language"],
        "detected_repos": _p2c_json_loads(data.get("detected_repos_json"), []),
        "error": data.get("error"),
        "updated_at": data["updated_at"],
    }


def _decode_p2c_project(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "doc_id": data["doc_id"],
        "content_revision": int(data["content_revision"]),
        "status": data["status"],
        "active_task_id": data.get("active_task_id"),
        "source_type": data["source_type"],
        "repo_url": data.get("repo_url"),
        "repo_branch": data.get("repo_branch"),
        "repo_verified": bool(data["repo_verified"]),
        "repo_files": _p2c_json_loads(data.get("repo_files_json"), []),
        "language": data["language"],
        "framework": data["framework"],
        "prose_language": data["prose_language"],
        "provider": data["provider"],
        "model": data["model"],
        "effort": data.get("effort"),
        "overview_summary": data["overview_summary"],
        "verification_summary": _p2c_json_loads(data.get("verification_summary_json"), {}),
        "full_example_code": data.get("full_example_code"),
        "full_example_user_code": data.get("full_example_user_code"),
        "full_example_verification": _p2c_json_loads(data.get("full_example_verification_json"), None),
        "full_example_language": data.get("full_example_language"),
        "error": data.get("error"),
        "created_at": data["created_at"],
        "updated_at": data["updated_at"],
    }


def _decode_p2c_concept(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "doc_id": data["doc_id"],
        "position": int(data["position"]),
        "title": data["title"],
        "summary": data["summary"],
        "paper_section": data["paper_section"],
        "paper_page_num": data.get("paper_page_num"),
        "paper_equations": _p2c_json_loads(data.get("paper_equations_json"), []),
        "source_file_path": data.get("source_file_path"),
        "source_line_start": data.get("source_line_start"),
        "source_line_end": data.get("source_line_end"),
        "github_permalink": data.get("github_permalink"),
        "key_lines": _p2c_json_loads(data.get("key_lines_json"), []),
        "original_code": data["original_code"],
        "user_code": data.get("user_code"),
        "verification_status": data["verification_status"],
        "verification_notes": _p2c_json_loads(data.get("verification_notes_json"), []),
        "updated_at": data["updated_at"],
    }


def _decode_p2c_comment(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "doc_id": data["doc_id"],
        "target_type": data["target_type"],
        "p2c_concept_id": data.get("p2c_concept_id"),
        "line_start": int(data["line_start"]),
        "line_end": int(data["line_end"]),
        "content": data["content"],
        "created_at": data["created_at"],
        "updated_at": data["updated_at"],
    }


def _decode_p2c_chat(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": int(data["id"]),
        "doc_id": data["doc_id"],
        "role": data["role"],
        "content": data["content"],
        "code_ref": _p2c_json_loads(data.get("code_ref_json"), None),
        "evidence_verification": _p2c_json_loads(data.get("evidence_verification"), None),
        "created_at": data["created_at"],
    }


def _p2c_partial_upsert(
    table: str,
    doc_id: str,
    defaults: Dict[str, Any],
    updates: Dict[str, Any],
    now: str,
) -> None:
    """Update only provided columns if row exists, else insert with defaults."""
    with get_db() as conn:
        exists = conn.execute(
            f"SELECT 1 FROM {table} WHERE doc_id = ?",
            (doc_id,),
        ).fetchone()
        if exists:
            assignments = [f"{col} = ?" for col in updates] + ["updated_at = ?"]
            conn.execute(
                f"UPDATE {table} SET {', '.join(assignments)} WHERE doc_id = ?",
                [*updates.values(), now, doc_id],
            )
        else:
            row = {**defaults, **updates, "doc_id": doc_id, "updated_at": now}
            cols = list(row.keys())
            placeholders = ", ".join("?" for _ in cols)
            conn.execute(
                f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders})",
                [row[c] for c in cols],
            )
        conn.commit()


def db_get_paper2code_eligibility(doc_id: str) -> Optional[Dict[str, Any]]:
    """Fetch Paper2Code eligibility status for a document."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM paper2code_eligibility WHERE doc_id = ?",
            (doc_id,),
        ).fetchone()
    return _decode_p2c_eligibility(row) if row else None


def db_upsert_paper2code_eligibility(doc_id: str, **fields: Any) -> Dict[str, Any]:
    """Create or partially update a Paper2Code eligibility row."""
    allowed = {
        "content_revision", "status", "eligible", "domain_category", "reason",
        "suggested_language", "suggested_framework", "prose_language",
        "detected_repos", "detected_repos_json", "error",
    }
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Unsupported paper2code_eligibility fields: {sorted(unknown)}")

    updates: Dict[str, Any] = {}
    for key, value in fields.items():
        if key == "detected_repos":
            updates["detected_repos_json"] = _p2c_json_dumps(value, default_json="[]")
        elif key == "detected_repos_json":
            updates.setdefault("detected_repos_json", _p2c_json_dumps(value, default_json="[]"))
        elif key == "eligible":
            updates["eligible"] = int(bool(value))
        elif key == "content_revision":
            updates["content_revision"] = int(value)
        else:
            updates[key] = value

    defaults: Dict[str, Any] = {
        "content_revision": 1,
        "status": "pending",
        "eligible": 0,
        "domain_category": "unknown",
        "reason": "",
        "suggested_language": "python",
        "suggested_framework": "",
        "prose_language": "ko",
        "detected_repos_json": "[]",
        "error": None,
    }
    _p2c_partial_upsert("paper2code_eligibility", doc_id, defaults, updates, _p2c_now())
    return db_get_paper2code_eligibility(doc_id)


def db_get_paper2code_project(doc_id: str) -> Optional[Dict[str, Any]]:
    """Fetch Paper2Code project metadata and full-example state for a document."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM paper2code_projects WHERE doc_id = ?",
            (doc_id,),
        ).fetchone()
    return _decode_p2c_project(row) if row else None


def db_upsert_paper2code_project(doc_id: str, **fields: Any) -> Dict[str, Any]:
    """Create or partially update a Paper2Code project row."""
    json_map = {
        "repo_files": ("repo_files_json", "[]"),
        "verification_summary": ("verification_summary_json", "{}"),
        "full_example_verification": ("full_example_verification_json", None),
    }
    raw_json_cols = {"repo_files_json", "verification_summary_json", "full_example_verification_json"}
    scalar_cols = {
        "content_revision", "status", "active_task_id", "source_type", "repo_url",
        "repo_branch", "repo_verified", "language", "framework", "prose_language",
        "provider", "model", "effort", "overview_summary", "full_example_code",
        "full_example_user_code", "full_example_language", "error",
    }
    allowed = set(json_map) | raw_json_cols | scalar_cols
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Unsupported paper2code_projects fields: {sorted(unknown)}")

    updates: Dict[str, Any] = {}
    for key, value in fields.items():
        if key in json_map:
            col, default_json = json_map[key]
            updates[col] = _p2c_json_dumps(value, default_json=default_json)
        elif key in raw_json_cols:
            default_json = "{}" if key == "verification_summary_json" else ("[]" if key == "repo_files_json" else None)
            updates.setdefault(key, _p2c_json_dumps(value, default_json=default_json))
        elif key == "repo_verified":
            updates["repo_verified"] = int(bool(value))
        elif key == "content_revision":
            updates["content_revision"] = int(value)
        else:
            updates[key] = value

    now = _p2c_now()
    defaults: Dict[str, Any] = {
        "content_revision": 1,
        "status": "ready",
        "active_task_id": None,
        "source_type": "ai_generated",
        "repo_url": None,
        "repo_branch": None,
        "repo_verified": 0,
        "repo_files_json": "[]",
        "language": "python",
        "framework": "",
        "prose_language": "ko",
        "provider": "",
        "model": "",
        "effort": None,
        "overview_summary": "",
        "verification_summary_json": "{}",
        "full_example_code": None,
        "full_example_user_code": None,
        "full_example_verification_json": None,
        "full_example_language": None,
        "error": None,
        "created_at": now,
    }
    _p2c_partial_upsert("paper2code_projects", doc_id, defaults, updates, now)
    return db_get_paper2code_project(doc_id)


def db_replace_paper2code_concepts(doc_id: str, concepts: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Replace all Paper2Code concepts for a document in a single transaction."""
    now = _p2c_now()
    rows = []
    new_ids: List[str] = []
    for idx, item in enumerate(concepts):
        concept_id = item.get("id") or f"p2c_{uuid.uuid4().hex[:12]}"
        new_ids.append(concept_id)
        original_code = item["original_code"] if item.get("original_code") is not None else (item.get("code") or "")
        eqs = item["paper_equations"] if "paper_equations" in item else item.get("paper_equations_json")
        keys = item["key_lines"] if "key_lines" in item else item.get("key_lines_json")
        notes = item["verification_notes"] if "verification_notes" in item else item.get("verification_notes_json")
        rows.append((
            concept_id,
            doc_id,
            int(item.get("position", idx)),
            item.get("title") or "",
            item.get("summary") or "",
            item.get("paper_section") or "",
            int(item["paper_page_num"]) if item.get("paper_page_num") is not None else None,
            _p2c_json_dumps(eqs, default_json="[]"),
            item.get("source_file_path"),
            int(item["source_line_start"]) if item.get("source_line_start") is not None else None,
            int(item["source_line_end"]) if item.get("source_line_end") is not None else None,
            item.get("github_permalink"),
            _p2c_json_dumps(keys, default_json="[]"),
            original_code,
            item.get("user_code"),
            item.get("verification_status") or "verified",
            _p2c_json_dumps(notes, default_json="[]"),
            now,
        ))

    with get_db() as conn:
        conn.execute("DELETE FROM paper2code_concepts WHERE doc_id = ?", (doc_id,))
        if rows:
            conn.executemany(
                """
                INSERT INTO paper2code_concepts (
                    id, doc_id, position, title, summary, paper_section, paper_page_num,
                    paper_equations_json, source_file_path, source_line_start, source_line_end,
                    github_permalink, key_lines_json, original_code, user_code,
                    verification_status, verification_notes_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            placeholders = ", ".join("?" for _ in new_ids)
            conn.execute(
                f"DELETE FROM paper2code_comments WHERE doc_id = ? AND p2c_concept_id IS NOT NULL AND p2c_concept_id NOT IN ({placeholders})",
                [doc_id, *new_ids],
            )
        else:
            conn.execute(
                "DELETE FROM paper2code_comments WHERE doc_id = ? AND p2c_concept_id IS NOT NULL",
                (doc_id,),
            )
        conn.commit()
    return db_list_paper2code_concepts(doc_id)


def db_list_paper2code_concepts(doc_id: str) -> List[Dict[str, Any]]:
    """List Paper2Code concepts for a document ordered by position."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM paper2code_concepts WHERE doc_id = ? ORDER BY position ASC, id ASC",
            (doc_id,),
        ).fetchall()
    return [_decode_p2c_concept(row) for row in rows]


def db_update_paper2code_concept_code(doc_id: str, concept_id: str, user_code: Optional[str]) -> Optional[Dict[str, Any]]:
    """Save or reset user_code on a Paper2Code concept."""
    now = _p2c_now()
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE paper2code_concepts SET user_code = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
            (user_code, now, doc_id, concept_id),
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
        row = conn.execute(
            "SELECT * FROM paper2code_concepts WHERE doc_id = ? AND id = ?",
            (doc_id, concept_id),
        ).fetchone()
    return _decode_p2c_concept(row) if row else None


def db_update_paper2code_full_example_code(doc_id: str, user_code: Optional[str]) -> Optional[Dict[str, Any]]:
    """Save or reset full_example_user_code on a Paper2Code project."""
    now = _p2c_now()
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE paper2code_projects SET full_example_user_code = ?, updated_at = ? WHERE doc_id = ?",
            (user_code, now, doc_id),
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
    return db_get_paper2code_project(doc_id)


def db_list_paper2code_comments(doc_id: str) -> List[Dict[str, Any]]:
    """List line-anchored Paper2Code comments for a document."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM paper2code_comments WHERE doc_id = ? ORDER BY created_at ASC, id ASC",
            (doc_id,),
        ).fetchall()
    return [_decode_p2c_comment(row) for row in rows]


def db_create_paper2code_comment(
    doc_id: str,
    target_type: str,
    p2c_concept_id: Optional[str],
    line_start: int,
    line_end: int,
    content: str,
) -> Dict[str, Any]:
    """Create a line-anchored comment on a Paper2Code concept or full example."""
    now = _p2c_now()
    comment_id = f"p2c_cmt_{uuid.uuid4().hex[:12]}"
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO paper2code_comments
                (id, doc_id, target_type, p2c_concept_id, line_start, line_end, content, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (comment_id, doc_id, target_type, p2c_concept_id, int(line_start), int(line_end), content, now, now),
        )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM paper2code_comments WHERE id = ?",
            (comment_id,),
        ).fetchone()
    return _decode_p2c_comment(row)


def db_update_paper2code_comment(
    doc_id: str,
    comment_id: str,
    *,
    content: Optional[str] = None,
    line_start: Optional[int] = None,
    line_end: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """Partially update a Paper2Code comment's text or line range."""
    updates: Dict[str, Any] = {}
    if content is not None:
        updates["content"] = content
    if line_start is not None:
        updates["line_start"] = int(line_start)
    if line_end is not None:
        updates["line_end"] = int(line_end)

    now = _p2c_now()
    with get_db() as conn:
        existing = conn.execute(
            "SELECT * FROM paper2code_comments WHERE doc_id = ? AND id = ?",
            (doc_id, comment_id),
        ).fetchone()
        if not existing:
            return None
        if updates:
            assignments = [f"{col} = ?" for col in updates] + ["updated_at = ?"]
            conn.execute(
                f"UPDATE paper2code_comments SET {', '.join(assignments)} WHERE doc_id = ? AND id = ?",
                [*updates.values(), now, doc_id, comment_id],
            )
            conn.commit()
        row = conn.execute(
            "SELECT * FROM paper2code_comments WHERE doc_id = ? AND id = ?",
            (doc_id, comment_id),
        ).fetchone()
    return _decode_p2c_comment(row) if row else None


def db_delete_paper2code_comment(doc_id: str, comment_id: str) -> bool:
    """Delete a Paper2Code comment belonging to doc_id."""
    with get_db() as conn:
        cur = conn.execute(
            "DELETE FROM paper2code_comments WHERE doc_id = ? AND id = ?",
            (doc_id, comment_id),
        )
        conn.commit()
    return cur.rowcount > 0


def db_delete_paper2code_comments_by_target(doc_id: str, target_type: str) -> int:
    """Delete all Paper2Code comments for a document matching target_type."""
    with get_db() as conn:
        cur = conn.execute(
            "DELETE FROM paper2code_comments WHERE doc_id = ? AND target_type = ?",
            (doc_id, target_type),
        )
        conn.commit()
    return cur.rowcount


def db_list_paper2code_chats(doc_id: str, conversation_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """List one conversation's Paper2Code chat messages in insertion order (None: legacy history)."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM paper2code_chats WHERE doc_id = ? AND conversation_id IS ? ORDER BY id ASC",
            (doc_id, conversation_id),
        ).fetchall()
    return [_decode_p2c_chat(row) for row in rows]


def db_save_paper2code_chat(
    doc_id: str,
    role: str,
    content: str,
    *,
    code_ref: Optional[Dict[str, Any]] = None,
    evidence_verification: Optional[Dict[str, Any]] = None,
    conversation_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Append a message to the isolated Paper2Code chat history."""
    now = _p2c_now()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO paper2code_chats
                (doc_id, role, content, code_ref_json, evidence_verification, created_at, conversation_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                doc_id,
                role,
                content,
                _p2c_json_dumps(code_ref),
                _p2c_json_dumps(evidence_verification),
                now,
                conversation_id,
            ),
        )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM paper2code_chats WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
    return _decode_p2c_chat(row)


def db_recover_stale_paper2code_projects() -> int:
    """Recover orphaned generating Paper2Code projects after server restart, preserving existing concepts."""
    now = _p2c_now()
    with get_db() as conn:
        cur = conn.execute(
            """
            UPDATE paper2code_projects
            SET status = CASE
                    WHEN EXISTS (
                        SELECT 1 FROM paper2code_concepts c WHERE c.doc_id = paper2code_projects.doc_id
                    ) THEN 'ready'
                    ELSE 'failed'
                END,
                error = 'interrupted_by_restart',
                active_task_id = NULL,
                updated_at = ?
            WHERE status = 'generating'
            """,
            (now,),
        )
        conn.commit()
    return cur.rowcount


# ── Track 2: Pending Imports & Zotero Sync State ─────────────────────────────

def _workflow_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _workflow_json_dumps(value: Any, default_json: str) -> str:
    if value is None:
        return default_json
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def _workflow_json_loads(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


def _decode_pending_import(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "username": data["username"],
        "source": data["source"],
        "external_key": data.get("external_key"),
        "title": data["title"],
        "bibliography": _workflow_json_loads(data.get("bibliography_json"), {}),
        "bibliography_json": data.get("bibliography_json") or "{}",
        "folder_id": data.get("folder_id"),
        "tags": _workflow_json_loads(data.get("tags_json"), []),
        "tags_json": data.get("tags_json") or "[]",
        "note_html": data.get("note_html"),
        "pdf_url": data.get("pdf_url"),
        "status": data["status"],
        "error_code": data.get("error_code"),
        "created_at": data["created_at"],
        "updated_at": data["updated_at"],
    }


def db_create_pending_import(
    username: str,
    source: str,
    title: str,
    bibliography: Any = None,
    *,
    pending_id: Optional[str] = None,
    external_key: Optional[str] = None,
    folder_id: Optional[str] = None,
    tags: Any = None,
    note_html: Optional[str] = None,
    pdf_url: Optional[str] = None,
    status: str = "awaiting_pdf",
    error_code: Optional[str] = None,
) -> Dict[str, Any]:
    """Create a pending_imports queue entry awaiting PDF attachment or OA retry."""
    now = _workflow_now()
    row_id = pending_id or f"pend_{uuid.uuid4().hex[:12]}"
    bib_json = _workflow_json_dumps(bibliography, "{}")
    tags_json = _workflow_json_dumps(tags, "[]")
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO pending_imports (
                id, username, source, external_key, title, bibliography_json,
                folder_id, tags_json, note_html, pdf_url, status, error_code,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                row_id, username, source, external_key, title, bib_json,
                folder_id, tags_json, note_html, pdf_url, status, error_code,
                now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM pending_imports WHERE id = ?", (row_id,)).fetchone()
    return _decode_pending_import(row)


def db_list_pending_imports(username: str, *, status: Optional[str] = None) -> List[Dict[str, Any]]:
    """List pending imports owned by username, newest first."""
    with get_db() as conn:
        if status is not None:
            rows = conn.execute(
                "SELECT * FROM pending_imports WHERE username = ? AND status = ? ORDER BY created_at DESC, id DESC",
                (username, status),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM pending_imports WHERE username = ? ORDER BY created_at DESC, id DESC",
                (username,),
            ).fetchall()
    return [_decode_pending_import(row) for row in rows]


def db_get_pending_import(pending_id: str, username: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Fetch a single pending import row (optionally scoped to username)."""
    with get_db() as conn:
        if username is not None:
            row = conn.execute(
                "SELECT * FROM pending_imports WHERE id = ? AND username = ?",
                (pending_id, username),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM pending_imports WHERE id = ?",
                (pending_id,),
            ).fetchone()
    return _decode_pending_import(row) if row else None


def db_update_pending_import(
    pending_id: str,
    username: Optional[str] = None,
    **fields: Any,
) -> Optional[Dict[str, Any]]:
    """Partially update a pending_imports row and return the updated record."""
    allowed = {
        "source", "external_key", "title", "bibliography", "bibliography_json",
        "folder_id", "tags", "tags_json", "note_html", "pdf_url", "status", "error_code",
    }
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Unsupported pending_imports fields: {sorted(unknown)}")

    updates: Dict[str, Any] = {}
    for key, value in fields.items():
        if key == "bibliography":
            updates["bibliography_json"] = _workflow_json_dumps(value, "{}")
        elif key == "bibliography_json":
            updates.setdefault("bibliography_json", _workflow_json_dumps(value, "{}"))
        elif key == "tags":
            updates["tags_json"] = _workflow_json_dumps(value, "[]")
        elif key == "tags_json":
            updates.setdefault("tags_json", _workflow_json_dumps(value, "[]"))
        else:
            updates[key] = value

    now = _workflow_now()
    where_sql = "id = ? AND username = ?" if username is not None else "id = ?"
    where_params = [pending_id, username] if username is not None else [pending_id]

    with get_db() as conn:
        existing = conn.execute(f"SELECT 1 FROM pending_imports WHERE {where_sql}", where_params).fetchone()
        if not existing:
            return None
        if updates:
            assignments = [f"{col} = ?" for col in updates] + ["updated_at = ?"]
            conn.execute(
                f"UPDATE pending_imports SET {', '.join(assignments)} WHERE {where_sql}",
                [*updates.values(), now, *where_params],
            )
            conn.commit()
        row = conn.execute(f"SELECT * FROM pending_imports WHERE {where_sql}", where_params).fetchone()
    return _decode_pending_import(row) if row else None


def db_delete_pending_import(pending_id: str, username: Optional[str] = None) -> bool:
    """Delete a pending_imports row (optionally scoped to username)."""
    with get_db() as conn:
        if username is not None:
            cur = conn.execute(
                "DELETE FROM pending_imports WHERE id = ? AND username = ?",
                (pending_id, username),
            )
        else:
            cur = conn.execute("DELETE FROM pending_imports WHERE id = ?", (pending_id,))
        conn.commit()
    return cur.rowcount > 0


def _decode_zotero_connection(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "username": data["username"],
        "user_id": data["user_id"],
        "library_type": data["library_type"],
        "group_ids": _workflow_json_loads(data.get("group_ids_json"), []),
        "group_ids_json": data.get("group_ids_json") or "[]",
        "allow_group_folder_push": bool(data["allow_group_folder_push"]),
        "enabled": bool(data["enabled"]),
        "auto_sync_interval_min": int(data["auto_sync_interval_min"]),
        "remote_delete_policy": data["remote_delete_policy"],
        "local_delete_policy": data["local_delete_policy"],
        "prefer_local_api": bool(data["prefer_local_api"]),
        "sync_notes": bool(data["sync_notes"]),
        "sync_tags": bool(data["sync_tags"]),
        "sync_auto_tags": bool(data["sync_auto_tags"]),
        "push_ai_tags": bool(data["push_ai_tags"]),
        "sync_collections": bool(data["sync_collections"]),
        "sync_pdfs": bool(data["sync_pdfs"]),
        "last_library_version": int(data["last_library_version"]),
        "group_versions": _workflow_json_loads(data.get("group_versions_json"), {}),
        "group_versions_json": data.get("group_versions_json") or "{}",
        "last_synced_at": data.get("last_synced_at"),
        "last_status": data.get("last_status"),
        "last_error": data.get("last_error"),
        "backoff_until": data.get("backoff_until"),
        "updated_at": data["updated_at"],
    }


def db_get_zotero_connection(username: str) -> Optional[Dict[str, Any]]:
    """Fetch Zotero sync configuration for username (never contains API keys)."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM zotero_connections WHERE username = ?",
            (username,),
        ).fetchone()
    return _decode_zotero_connection(row) if row else None


def db_upsert_zotero_connection(username: str, **fields: Any) -> Dict[str, Any]:
    """Create or partially update a user's Zotero connection config. Never accepts API keys."""
    bool_cols = {
        "allow_group_folder_push", "enabled", "prefer_local_api",
        "sync_notes", "sync_tags", "sync_auto_tags", "push_ai_tags",
        "sync_collections", "sync_pdfs",
    }
    int_cols = {"auto_sync_interval_min", "last_library_version"}
    json_aliases = {
        "group_ids": ("group_ids_json", "[]"),
        "group_versions": ("group_versions_json", "{}"),
    }
    raw_json_cols = {"group_ids_json", "group_versions_json"}
    scalar_cols = {
        "user_id", "library_type", "remote_delete_policy", "local_delete_policy",
        "last_synced_at", "last_status", "last_error", "backoff_until",
    }
    allowed = bool_cols | int_cols | set(json_aliases) | raw_json_cols | scalar_cols
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Unsupported zotero_connections fields: {sorted(unknown)}")

    updates: Dict[str, Any] = {}
    for key, value in fields.items():
        if key in json_aliases:
            col, default_json = json_aliases[key]
            updates[col] = _workflow_json_dumps(value, default_json)
        elif key in raw_json_cols:
            default_json = "[]" if key == "group_ids_json" else "{}"
            updates.setdefault(key, _workflow_json_dumps(value, default_json))
        elif key in bool_cols:
            updates[key] = int(bool(value))
        elif key in int_cols:
            updates[key] = int(value)
        else:
            updates[key] = value

    now = _workflow_now()
    defaults: Dict[str, Any] = {
        "library_type": "user",
        "group_ids_json": "[]",
        "allow_group_folder_push": 0,
        "enabled": 0,
        "auto_sync_interval_min": 15,
        "remote_delete_policy": "trash",
        "local_delete_policy": "unlink_only",
        "prefer_local_api": 1,
        "sync_notes": 1,
        "sync_tags": 1,
        "sync_auto_tags": 0,
        "push_ai_tags": 0,
        "sync_collections": 1,
        "sync_pdfs": 1,
        "last_library_version": 0,
        "group_versions_json": "{}",
        "last_synced_at": None,
        "last_status": None,
        "last_error": None,
        "backoff_until": None,
    }

    with get_db() as conn:
        exists = conn.execute(
            "SELECT 1 FROM zotero_connections WHERE username = ?",
            (username,),
        ).fetchone()
        if exists:
            assignments = [f"{col} = ?" for col in updates] + ["updated_at = ?"]
            conn.execute(
                f"UPDATE zotero_connections SET {', '.join(assignments)} WHERE username = ?",
                [*updates.values(), now, username],
            )
        else:
            if not updates.get("user_id"):
                raise ValueError("user_id is required when creating a zotero_connections row")
            row_data = {**defaults, **updates, "username": username, "updated_at": now}
            cols = list(row_data.keys())
            placeholders = ", ".join("?" for _ in cols)
            conn.execute(
                f"INSERT INTO zotero_connections ({', '.join(cols)}) VALUES ({placeholders})",
                [row_data[c] for c in cols],
            )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM zotero_connections WHERE username = ?",
            (username,),
        ).fetchone()
    return _decode_zotero_connection(row)


def db_delete_zotero_connection(username: str, *, delete_links: bool = False) -> bool:
    """Delete a user's Zotero connection row (and optionally their links/conflicts)."""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM zotero_connections WHERE username = ?", (username,))
        if delete_links:
            conn.execute("DELETE FROM zotero_links WHERE username = ?", (username,))
            conn.execute("DELETE FROM zotero_conflicts WHERE username = ?", (username,))
        conn.commit()
    return cur.rowcount > 0


def db_list_enabled_zotero_connections() -> List[Dict[str, Any]]:
    """List all Zotero connections with enabled = 1 for the periodic sync scheduler."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM zotero_connections WHERE enabled = 1 ORDER BY username ASC"
        ).fetchall()
    return [_decode_zotero_connection(row) for row in rows]


def _decode_zotero_link(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "username": data["username"],
        "entity_type": data["entity_type"],
        "local_id": data["local_id"],
        "zotero_library": data["zotero_library"],
        "zotero_key": data["zotero_key"],
        "last_synced_version": int(data["last_synced_version"]),
        "base_snapshot": _workflow_json_loads(data.get("base_snapshot_json"), {}),
        "base_snapshot_json": data.get("base_snapshot_json") or "{}",
        "local_hash": data.get("local_hash") or "",
        "updated_at": data["updated_at"],
    }


def db_get_zotero_link_by_local(
    username: str, entity_type: str, local_id: str
) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute(
            """SELECT * FROM zotero_links
               WHERE username = ? AND entity_type = ? AND local_id = ?""",
            (username, entity_type, local_id),
        ).fetchone()
    return _decode_zotero_link(row) if row else None


def db_get_zotero_link_by_remote(
    username: str, entity_type: str, zotero_library: str, zotero_key: str
) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute(
            """SELECT * FROM zotero_links
               WHERE username = ? AND entity_type = ? AND zotero_library = ? AND zotero_key = ?""",
            (username, entity_type, zotero_library, zotero_key),
        ).fetchone()
    return _decode_zotero_link(row) if row else None


def db_list_zotero_links(
    username: str,
    *,
    entity_type: Optional[str] = None,
    zotero_library: Optional[str] = None,
) -> List[Dict[str, Any]]:
    conditions = ["username = ?"]
    params: List[Any] = [username]
    if entity_type is not None:
        conditions.append("entity_type = ?")
        params.append(entity_type)
    if zotero_library is not None:
        conditions.append("zotero_library = ?")
        params.append(zotero_library)
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM zotero_links WHERE {' AND '.join(conditions)} ORDER BY updated_at DESC, id ASC",
            params,
        ).fetchall()
    return [_decode_zotero_link(row) for row in rows]


def db_upsert_zotero_link(
    username: str,
    entity_type: str,
    local_id: str,
    zotero_library: str,
    zotero_key: str,
    *,
    link_id: Optional[str] = None,
    last_synced_version: int = 0,
    base_snapshot: Any = None,
    base_snapshot_json: Optional[str] = None,
    local_hash: str = "",
) -> Dict[str, Any]:
    """Update an existing identical link pair in place, or insert a new link enforcing both UNIQUE constraints."""
    now = _workflow_now()
    snap_json = (
        _workflow_json_dumps(base_snapshot, "{}")
        if base_snapshot is not None
        else _workflow_json_dumps(base_snapshot_json, "{}")
    )
    with get_db() as conn:
        existing = conn.execute(
            """SELECT id FROM zotero_links
               WHERE username = ? AND entity_type = ? AND local_id = ?
                 AND zotero_library = ? AND zotero_key = ?""",
            (username, entity_type, local_id, zotero_library, zotero_key),
        ).fetchone()
        if existing:
            row_id = existing["id"]
            conn.execute(
                """UPDATE zotero_links
                   SET last_synced_version = ?, base_snapshot_json = ?, local_hash = ?, updated_at = ?
                   WHERE id = ?""",
                (int(last_synced_version), snap_json, local_hash, now, row_id),
            )
        else:
            row_id = link_id or f"zlink_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """INSERT INTO zotero_links (
                    id, username, entity_type, local_id, zotero_library, zotero_key,
                    last_synced_version, base_snapshot_json, local_hash, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    row_id, username, entity_type, local_id, zotero_library, zotero_key,
                    int(last_synced_version), snap_json, local_hash, now,
                ),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM zotero_links WHERE id = ?", (row_id,)).fetchone()
    return _decode_zotero_link(row)


def db_delete_zotero_link(link_id: str, username: Optional[str] = None) -> bool:
    with get_db() as conn:
        if username is not None:
            cur = conn.execute(
                "DELETE FROM zotero_links WHERE id = ? AND username = ?",
                (link_id, username),
            )
        else:
            cur = conn.execute("DELETE FROM zotero_links WHERE id = ?", (link_id,))
        conn.commit()
    return cur.rowcount > 0


def _decode_zotero_conflict(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    return {
        "id": data["id"],
        "username": data["username"],
        "entity_type": data["entity_type"],
        "local_id": data["local_id"],
        "zotero_library": data["zotero_library"],
        "zotero_key": data["zotero_key"],
        "conflict_kind": data["conflict_kind"],
        "base": _workflow_json_loads(data.get("base_json"), {}),
        "base_json": data.get("base_json") or "{}",
        "local": _workflow_json_loads(data.get("local_json"), {}),
        "local_json": data.get("local_json") or "{}",
        "remote": _workflow_json_loads(data.get("remote_json"), {}),
        "remote_json": data.get("remote_json") or "{}",
        "status": data["status"],
        "resolution": data.get("resolution"),
        "created_at": data["created_at"],
        "resolved_at": data.get("resolved_at"),
    }


def db_create_zotero_conflict(
    username: str,
    entity_type: str,
    local_id: str,
    zotero_library: str,
    zotero_key: str,
    conflict_kind: str,
    base: Any,
    local: Any,
    remote: Any,
    *,
    conflict_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Record an open Zotero sync conflict for interactive user resolution."""
    now = _workflow_now()
    row_id = conflict_id or f"zconf_{uuid.uuid4().hex[:12]}"
    with get_db() as conn:
        conn.execute(
            """INSERT INTO zotero_conflicts (
                id, username, entity_type, local_id, zotero_library, zotero_key,
                conflict_kind, base_json, local_json, remote_json,
                status, resolution, created_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, NULL)""",
            (
                row_id, username, entity_type, local_id, zotero_library, zotero_key,
                conflict_kind,
                _workflow_json_dumps(base, "{}"),
                _workflow_json_dumps(local, "{}"),
                _workflow_json_dumps(remote, "{}"),
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM zotero_conflicts WHERE id = ?", (row_id,)).fetchone()
    return _decode_zotero_conflict(row)


def db_list_zotero_conflicts(username: str, *, status: Optional[str] = None) -> List[Dict[str, Any]]:
    with get_db() as conn:
        if status is not None:
            rows = conn.execute(
                "SELECT * FROM zotero_conflicts WHERE username = ? AND status = ? ORDER BY created_at DESC, id DESC",
                (username, status),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM zotero_conflicts WHERE username = ? ORDER BY created_at DESC, id DESC",
                (username,),
            ).fetchall()
    return [_decode_zotero_conflict(row) for row in rows]


def db_get_zotero_conflict(conflict_id: str, username: Optional[str] = None) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        if username is not None:
            row = conn.execute(
                "SELECT * FROM zotero_conflicts WHERE id = ? AND username = ?",
                (conflict_id, username),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM zotero_conflicts WHERE id = ?",
                (conflict_id,),
            ).fetchone()
    return _decode_zotero_conflict(row) if row else None


def db_resolve_zotero_conflict(
    conflict_id: str,
    resolution: str,
    *,
    username: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Mark a Zotero conflict resolved and record the chosen resolution."""
    now = _workflow_now()
    where_sql = "id = ? AND username = ?" if username is not None else "id = ?"
    where_params = [conflict_id, username] if username is not None else [conflict_id]
    with get_db() as conn:
        cur = conn.execute(
            f"UPDATE zotero_conflicts SET status = 'resolved', resolution = ?, resolved_at = ? WHERE {where_sql}",
            [resolution, now, *where_params],
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
        row = conn.execute(f"SELECT * FROM zotero_conflicts WHERE {where_sql}", where_params).fetchone()
    return _decode_zotero_conflict(row) if row else None
