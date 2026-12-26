"""Offline replay agent. The line protocol has only inference, test and finish.
The broker never executes a path or command chosen by the model on the host.
"""
import json
import sys


def receive():
    return json.loads(sys.stdin.readline())


def send(event, **data):
    print(json.dumps(dict(event=event, **data), ensure_ascii=False), flush=True)


def exchange(event, **data):
    send(event, **data)
    return receive()


def apply(files, edits, numbered=False):
    if not isinstance(edits, list) or not 1 <= len(edits) <= 16:
        raise ValueError("Return a nonempty edits array.")
    changed = files.copy()
    for edit in edits:
        if not isinstance(edit, dict):
            raise ValueError("Each edit must be an object.")
        path, find, replace = (edit.get(k) for k in ("path", "find", "replace"))
        if numbered and isinstance(path, str) and path in changed and "line" in edit:
            lines = changed[path].splitlines(keepends=True)
            line = edit["line"]
            if type(line) is not int or not 1 <= line <= len(lines) or not isinstance(replace, str):
                raise ValueError("Invalid line edit.")
            if len(replace.encode()) > 8192 or "\0" in replace or "\n" in replace or "\r" in replace:
                raise ValueError("Use one replacement line.")
            old = lines[line - 1]
            lines[line - 1] = replace + old[len(old.rstrip("\r\n")):]
            changed[path] = "".join(lines)
            continue
        if not all(isinstance(v, str) for v in (path, find, replace)) or path not in files:
            raise ValueError("Use only the listed file paths.")
        if not find or find == replace or changed[path].count(find) != 1:
            raise ValueError("Use an exact unique find string and a different replacement.")
        if "\0" in replace or len(replace.encode()) > 8192:
            raise ValueError("Replacement is not bounded text.")
        changed[path] = changed[path].replace(find, replace, 1)
    if sum(len(text.encode()) for text in changed.values()) > 49152:
        raise ValueError("Edit exceeds context budget.")
    return changed


def run():
    first = receive()
    original = first["files"]
    files = original.copy()
    plan = exchange("plan", files=files, feedback=first["feedback"])["text"][:1500]
    feedback = first["feedback"]
    numbered = False
    tested = False
    for step in range(3):
        answer = exchange("edit", files=files, plan=plan, feedback=feedback, numbered=numbered)["text"]
        try:
            patch = json.loads(answer.strip().removeprefix("```json").removesuffix("```"))
            candidate = apply(files, patch.get("edits") if isinstance(patch, dict) else patch, numbered)
            if candidate == original or candidate == files:
                raise ValueError("No net change.")
        except (ValueError, UnicodeError, RecursionError):
            numbered = True
            feedback = "The previous response did not apply. Correct the numbered lines."
            continue
        numbered = False
        files = candidate
        report = exchange("test", files=files)
        tested = True
        feedback = report["feedback"]
        if report["passed"]:
            break
    if tested:
        exchange("review", files=files, feedback=feedback)
    send("finish", tested=tested)


if __name__ == "__main__":
    run()
