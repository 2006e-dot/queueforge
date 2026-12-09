import re

TOOLS = ("attempts", "queue", "similar")


def http_status(message):
    match = re.search(r"\bHTTP\s+([45]\d\d)\b", message or "", re.IGNORECASE)
    return match.group(1) if match else None


def read_evidence(db, tool, scope):
    if tool == "queue":
        queue = db.queues.find_one(
            {"_id": scope["queue"], "projectId": scope["project"]},
            {"paused": 1, "concurrency": 1, "activeCount": 1, "ratePerMin": 1},
        )
        facts = ["The queue is unavailable."] if queue is None else [
            "The queue is paused." if queue["paused"] else "The queue accepts new claims.",
            f'{queue["activeCount"]} active jobs with a concurrency limit of {queue["concurrency"]}.',
            f'Rate limit is {queue["ratePerMin"]} per minute.' if queue["ratePerMin"]
            else "No claim rate limit is configured.",
        ]
        return {"tool": tool, "title": "Queue configuration", "facts": facts, "refs": []}

    job = db.jobs.find_one(
        {"_id": scope["job"], "queueId": scope["queue"]},
        {"type": 1, "attempts": 1, "status": 1, "lastError.message": 1},
    )
    if job is None:
        return {"tool": tool, "title": "Job availability", "facts": ["The selected job is unavailable."], "refs": []}

    message = (job.get("lastError") or {}).get("message")
    code = http_status(message)
    if tool == "attempts":
        logs = db.jobLogs.find(
            {"jobId": job["_id"], "level": {"$in": ["error", "warn"]}},
            {"attempt": 1, "level": 1, "message": 1},
        ).sort("ts", -1).limit(8)
        known_errors = {
            "Worker lease expired": "The worker lease expired.",
            "Email mock requires a recipient address": "The email job needs a valid recipient address.",
            "Webhook destination is not an allowed HTTPS host": "The worker rejected the webhook destination.",
        }
        facts = [
            f'{job["type"]} is {job["status"]} after {job["attempts"]} attempts.',
            f"Last recorded error was HTTP {code}." if code else known_errors.get(
                message, "The logs do not establish a specific cause."
            ),
        ]
        job_id = str(job["_id"])
        refs = [{"jobId": job_id}]
        for log in logs:
            status = http_status(log["message"])
            observed = f"HTTP {status}" if status else f'a {log["level"]}'
            facts.append(f'Attempt {log["attempt"]} logged {observed}.')
            refs.append({"jobId": job_id, "logId": str(log["_id"]), "attempt": log["attempt"]})
        return {"tool": tool, "title": "Attempts and errors", "facts": facts, "refs": refs}

    recent = list(db.jobs.find(
        {"queueId": scope["queue"], "_id": {"$ne": job["_id"]}, "type": job["type"],
         "status": {"$in": ["dead", "completed"]}},
        {"status": 1, "lastError.message": 1},
    ).sort("finishedAt", -1).limit(20))
    dead = [item for item in recent if item["status"] == "dead"]
    completed = [item for item in recent if item["status"] == "completed"]
    matching = [item for item in dead if http_status((item.get("lastError") or {}).get("message")) == code] if code else []
    facts = [
        f"Among the latest {len(recent)} other terminal jobs of this type in the queue, "
        f"{len(completed)} completed and {len(dead)} went to dead letter."
    ]
    if code:
        facts.append(f"{len(matching)} other jobs recorded HTTP {code} as their last error.")
    refs = [{"jobId": str(item["_id"])} for item in (matching + completed[:2])[:6]]
    return {"tool": tool, "title": "Recent comparable jobs", "facts": facts, "refs": refs}
