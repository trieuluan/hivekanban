"""Read-only fork audit. Never print prompts, paths, or native credentials."""
import argparse
import json
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path


def connect(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def inventory(db):
    groups = defaultdict(dict)
    for session, executor, native in db.execute("""
        SELECT hex(e.session_id), json_extract(e.executor_action,
               '$.typ.executor_config.executor'), t.agent_session_id
        FROM execution_processes e JOIN coding_agent_turns t
        ON t.execution_process_id=e.id
        WHERE NOT e.dropped AND e.run_reason='codingagent'
          AND trim(t.agent_session_id) <> ''
        ORDER BY e.created_at, e.rowid
    """):
        groups[executor, session][native] = None
    return groups


def lineage(codex, thread):
    row = codex.execute("SELECT rollout_path FROM threads WHERE id=?", (thread,)).fetchone()
    if not row:
        return None
    try:
        with Path(row[0]).open('rb') as stream:
            meta = json.loads(stream.readline(4 * 1024 * 1024))
        payload = meta['payload']
        if meta['type'] == 'session_meta' and payload['id'] == thread:
            return payload
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def audit(groups, codex):
    counts = defaultdict(Counter)
    owners = Counter((executor, thread) for (executor, _), ids in groups.items()
                     for thread in ids)
    for (executor, _), ids in groups.items():
        if len(ids) < 2:
            continue
        stats = counts[executor]
        stats['multiple_ids'] += 1
        stats['extra_ids'] += len(ids) - 1
        if executor != 'CODEX':
            stats['unverified'] += len(ids) - 1
            continue
        previous = None
        for thread in ids:
            meta = lineage(codex, thread)
            if previous:
                if not (meta and meta.get('forked_from_id') == previous
                        and owners[executor, previous] == owners[executor, thread] == 1):
                    stats['unverified'] += 1
                elif meta.get('history_base'):
                    stats['inherited_history'] += 1
                else:
                    # Parentage alone cannot prove all parent turns survived.
                    stats['requires_transcript_check'] += 1
            previous = thread
    return dict(counts)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', type=Path)
    parser.add_argument('--codex-state', type=Path,
                        default=Path.home() / '.codex/state_5.sqlite')
    args = parser.parse_args()
    print(json.dumps(audit(inventory(connect(args.database)), connect(args.codex_state)),
                     indent=2, sort_keys=True))
