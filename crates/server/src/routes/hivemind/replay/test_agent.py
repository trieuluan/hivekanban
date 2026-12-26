"""Exercise the offline protocol without provider credentials or repository access."""
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import agent


class AgentTests(unittest.TestCase):
    def test_atomic_edits(self):
        files = {"a.py": "return 1", "b.py": "return 2"}
        first = dict(path="a.py", find="1", replace="3")
        with self.assertRaises(ValueError):
            agent.apply(files, [first, dict(path="outside", find="1", replace="2")])
        self.assertEqual(files["a.py"], "return 1")
        result = agent.apply(files, [first, dict(path="b.py", find="2", replace="4")])
        self.assertEqual(result, {"a.py": "return 3", "b.py": "return 4"})

    def test_reject_ambiguous_or_out_of_range(self):
        files = {"a.py": "a\na\n"}
        for edit in [dict(find="a", replace="b"), dict(line=0, replace="b"),
                     dict(line=3, replace="b"), dict(line=1, replace="b\nc")]:
            with self.assertRaises(ValueError):
                agent.apply(files, [dict(path="a.py", **edit)], True)
        self.assertEqual(agent.apply(files, [dict(path="a.py", line=2, replace="b")], True)["a.py"], "a\nb\n")

    def test_repair_uses_latest_candidate_and_review(self):
        def reply(edit):
            return {"text": json.dumps({"edits": [dict(path="x.py", **edit)]})}
        responses = [
            {"files": {"x.py": "a"}, "feedback": "failed baseline"},
            {"text": "plan"}, {"text": "bad JSON"},
            reply(dict(line=1, replace="b")), {"passed": False, "feedback": "test failed"},
            reply(dict(find="b", replace="c")), {"passed": True, "feedback": "ok"},
            {"text": "APPROVE"},
        ]
        output = io.StringIO()
        with patch.object(agent, "receive", side_effect=responses), redirect_stdout(output):
            agent.run()
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([e["event"] for e in events],
                         ["plan", "edit", "edit", "test", "edit", "test", "review", "finish"])
        self.assertEqual(events[4]["feedback"], "test failed")
        self.assertEqual(events[6]["files"], {"x.py": "c"})


if __name__ == "__main__":
    unittest.main()
