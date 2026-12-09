import json
import logging
import os
import re
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from evidence import http_status

logger = logging.getLogger(__name__)


def local_diagnosis(evidence):
    by_tool = {item["tool"]: item["facts"] for item in evidence}
    attempt = by_tool.get("attempts", [])
    comparison = by_tool.get("similar", [])
    last_error = attempt[1] if len(attempt) > 1 else ""
    code = http_status(last_error)
    if "The queue is paused." in by_tool.get("queue", []):
        recommendation = "Review the failure, then resume the queue when ready and investigate again before replay."
    elif code and (code == "429" or code.startswith("5")):
        recommendation = "Check whether the destination has recovered, then approve one replay to verify the outcome."
    else:
        recommendation = "Check the failure evidence and correct the underlying issue before approving a replay."
    diagnosis = " ".join([*attempt[:2], *comparison[1:2]])
    return {
        "diagnosis": diagnosis or "The available evidence does not establish a cause.",
        "recommendation": recommendation,
        "source": "local",
    }


FINISH = "finish_investigation"
TOOL_DESCRIPTIONS = {
    "attempts": "Read the job's failure history: attempt count, last error and recent error/warn logs.",
    "queue": "Read the queue configuration: paused state, active jobs, concurrency and rate limit.",
    "similar": "Compare with recent terminal jobs of the same type in the same queue.",
}
SYSTEM_PROMPT = (
    "You investigate a failed background job in a job queue. Call one evidence tool at a time to gather "
    "facts, then call finish_investigation once the evidence explains the failure or no tools remain. "
    "Base the diagnosis only on supplied evidence and label uncertainty. Never claim a replay ran or "
    "suggest replaying more than one job in this investigation."
)
# Groq rejects a generation it cannot parse as a tool call (HTTP 400 tool_use_failed /
# json_validate_failed). Those, rate limits and server errors are worth one more try.
RETRYABLE = {400, 408, 429, 500, 502, 503, 504}
MAX_TRIES = 2


def tool_specs(available):
    specs = [
        {"type": "function", "function": {
            "name": name, "description": TOOL_DESCRIPTIONS[name],
            "parameters": {"type": "object", "properties": {}},
        }}
        for name in available if name in TOOL_DESCRIPTIONS
    ]
    specs.append({"type": "function", "function": {
        "name": FINISH,
        "description": "Report the diagnosis and a recommendation for the operator.",
        "parameters": {
            "type": "object",
            "properties": {
                "diagnosis": {"type": "string", "description": "Likely cause, at most 1000 characters."},
                "recommendation": {"type": "string", "description": "Next step for the operator, at most 650 characters."},
            },
            "required": ["diagnosis", "recommendation"],
        },
    }})
    return specs


def parse_tool_call(data, available):
    call = data["choices"][0]["message"]["tool_calls"][0]["function"]
    name = call["name"]
    if name in available:
        return {"tool": name}
    if name != FINISH:
        return None
    result = json.loads(call.get("arguments") or "{}")
    if not isinstance(result, dict):
        return None
    for key, limit in (("diagnosis", 1000), ("recommendation", 650)):
        value = result.get(key)
        if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
            return None
    return {"diagnosis": result["diagnosis"].strip(), "recommendation": result["recommendation"].strip(), "source": "groq"}


def choose_step(question, evidence, available, *, send=urlopen):
    # Dashboards often keep a trailing newline or space when a key is pasted; a header containing one
    # makes urllib raise ValueError before any request is sent.
    secret = (os.environ.get("GROQ_API_KEY") or "").strip()
    if not secret:
        return None
    model = (os.environ.get("GROQ_MODEL") or "").strip() or "openai/gpt-oss-20b"
    redacted = re.sub(
        r"https?://\S+|\b[^\s@]+@[^\s@]+\.[^\s@]+\b|\b[A-Za-z\d_-]{20,}\b",
        "[redacted]", question, flags=re.IGNORECASE,
    )
    user_input = {
        "question": redacted,
        "evidence": [{key: item[key] for key in ("title", "facts")} for item in evidence],
    }
    body = {
        "model": model,
        "max_completion_tokens": 1024,
        "tools": tool_specs(available),
        "tool_choice": "required",
        "parallel_tool_calls": False,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_input)},
        ],
    }
    if model.startswith("openai/gpt-oss-"):
        body["reasoning_effort"] = "low"
    request = Request(
        "https://api.groq.com/openai/v1/chat/completions",
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {secret}", "Content-Type": "application/json",
            "User-Agent": "QueueForge/1.0",
        },
    )
    for attempt in range(MAX_TRIES):
        try:
            with send(request, timeout=7) as response:
                data = json.load(response)
            decision = parse_tool_call(data, available)
        except HTTPError as error:
            logger.warning("Groq request failed with HTTP %s", error.code)
            if error.code not in RETRYABLE:
                return None
            continue
        except (URLError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("Groq response unusable (%s)", type(error).__name__)
            continue
        if decision:
            return decision
    return None
