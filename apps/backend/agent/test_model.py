import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from model import choose_step, local_diagnosis


def tool_call(name, arguments):
    function = {"name": name, "arguments": json.dumps(arguments)}
    return {"choices": [{"message": {"tool_calls": [{"type": "function", "function": function}]}}]}


class ModelTests(unittest.TestCase):
    @patch.dict(os.environ, {"GROQ_API_KEY": "test-provider-key"})
    def test_model_can_select_a_tool_without_receiving_job_links_or_user_identifiers(self):
        recorded = {}

        def send(request, timeout):
            recorded.update(json.loads(request.data))
            self.assertEqual(timeout, 7)
            self.assertEqual(request.get_header("User-agent"), "QueueForge/1.0")
            return io.BytesIO(json.dumps(tool_call("queue", {})).encode())

        evidence = [{
            "tool": "attempts", "title": "Attempts and errors", "facts": ["Last error was HTTP 503."],
            "refs": [{"jobId": "private-job-id", "logId": "private-log-id"}],
        }]
        decision = choose_step("Did https://example.com/private fail for ops@example.com?", evidence, ["queue"], send=send)
        self.assertEqual(decision, {"tool": "queue"})
        self.assertEqual([tool["function"]["name"] for tool in recorded["tools"]], ["queue", "finish_investigation"])
        self.assertEqual(recorded["tool_choice"], "required")
        message = json.loads(recorded["messages"][1]["content"])
        self.assertEqual(message["evidence"], [{"title": "Attempts and errors", "facts": ["Last error was HTTP 503."]}])
        self.assertEqual(message["question"], "Did [redacted] fail for [redacted]?")

    @patch.dict(os.environ, {"GROQ_API_KEY": "test-provider-key"})
    def test_finish_tool_returns_a_diagnosis_and_rejected_generations_are_retried(self):
        replies = [
            HTTPError("https://api.groq.com", 400, "tool_use_failed", {}, io.BytesIO(b"{}")),
            tool_call("finish_investigation", {"diagnosis": " Missing recipient. ", "recommendation": "Fix payload."}),
        ]

        def send(_request, timeout):
            reply = replies.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return io.BytesIO(json.dumps(reply).encode())

        decision = choose_step("Why?", [], ["queue"], send=send)
        self.assertEqual(decision, {"diagnosis": "Missing recipient.", "recommendation": "Fix payload.", "source": "groq"})

    @patch.dict(os.environ, {"GROQ_API_KEY": "test-provider-key"})
    def test_invalid_or_failed_provider_response_falls_back(self):
        self.assertIsNone(choose_step("Why?", [], [], send=lambda *_args, **_kwargs: io.BytesIO(b"{}")))
        examined = tool_call("attempts", {})
        self.assertIsNone(choose_step("Why?", [], ["queue"], send=lambda *_a, **_k: io.BytesIO(json.dumps(examined).encode())))
        paused = {"tool": "queue", "facts": ["The queue is paused."]}
        report = local_diagnosis([paused])
        self.assertEqual(report["source"], "local")
        self.assertIn("resume the queue", report["recommendation"])


if __name__ == "__main__":
    unittest.main()
