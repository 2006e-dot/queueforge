from datetime import datetime, timezone
from typing import Literal, TypedDict

from bson import ObjectId
from langgraph.checkpoint.mongodb import MongoDBSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pymongo.errors import DuplicateKeyError

from evidence import TOOLS, read_evidence
from model import choose_step, local_diagnosis

REQUIRED_FIRST = ("queue", "attempts")
AUDIT = {
    "replayed": "Single replay approved by operator",
    "declined": "Investigation replay declined by operator",
    "blocked": "Investigation replay blocked because the queue or job changed",
}


class InvestigationError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Investigation(TypedDict, total=False):
    investigationId: str
    projectId: str
    jobId: str
    queueId: str
    attempts: int
    question: str
    evidence: list[dict]
    nextTool: str
    useGroq: bool
    summary: dict
    outcome: str


def scope(state):
    return {key: ObjectId(state[key + "Id"]) for key in ("project", "queue", "job")}


def outcome_from_log(log):
    if log["message"] == AUDIT["replayed"]:
        return "replayed"
    if log["message"] == AUDIT["declined"]:
        return "declined"
    return "blocked"


class Investigator:
    def __init__(self, mongo):
        self.mongo = mongo
        self.db = mongo.get_default_database(default="test")
        saver = MongoDBSaver(
            client=mongo,
            db_name=self.db.name,
            checkpoint_collection_name="agentCheckpoints",
            writes_collection_name="agentCheckpointWrites",
            ttl=7 * 86400,
        )
        self.graph = (
            StateGraph(Investigation)
            .add_node("inspect", self.inspect)
            .add_node("decide", self.decide)
            .add_node("approval", self.approval)
            .add_edge(START, "inspect")
            .add_edge("inspect", "decide")
            .add_edge("approval", END)
            .compile(checkpointer=saver)
        )

    def inspect(self, state: Investigation):
        evidence = read_evidence(self.db, state["nextTool"], scope(state))
        return {"evidence": [*state["evidence"], evidence]}

    def decide(self, state: Investigation) -> Command[Literal["inspect", "approval"]]:
        evidence = state["evidence"]
        examined = {item["tool"] for item in evidence}
        # Queue state (paused? at capacity?) and the failure history are always gathered before the
        # model may diagnose, so a replay is never recommended without knowing whether it can run.
        for tool in REQUIRED_FIRST:
            if tool not in examined:
                return Command(goto="inspect", update={"nextTool": tool})
        available = [tool for tool in TOOLS if tool not in examined]
        decision = choose_step(state["question"], evidence, available) if state["useGroq"] else None
        if decision and "diagnosis" in decision:
            return Command(goto="approval", update={"summary": decision})
        if available:
            # A failed model call only falls back for this step; the next decision asks the model again.
            tool = decision.get("tool") if decision else None
            return Command(goto="inspect", update={"nextTool": tool if tool in available else available[0]})
        return Command(goto="approval", update={"summary": local_diagnosis(evidence)})

    def approval(self, state: Investigation):
        approved = interrupt({"jobId": state["jobId"], "action": "replay-one"}) is True
        return {"outcome": self.record_decision(state, approved)}

    def record_decision(self, state, approved):
        ids = scope(state)
        attempts = state["attempts"]
        audit = {"_id": ObjectId(state["investigationId"]), "jobId": ids["job"]}

        def save(session):
            previous = self.db.jobLogs.find_one(audit, session=session)
            if previous:
                return outcome_from_log(previous)
            outcome = "declined"
            now = datetime.now(timezone.utc)
            if approved:
                outcome = "blocked"
                queue = self.db.queues.find_one(
                    {"_id": ids["queue"], "projectId": ids["project"], "paused": False},
                    {"_id": 1}, session=session,
                )
                if queue:
                    result = self.db.jobs.update_one(
                        {"_id": ids["job"], "queueId": ids["queue"], "status": "dead", "attempts": attempts},
                        {"$set": {
                            "status": "queued", "runAt": now, "finishedAt": None, "lastError": None,
                            "attemptLimit": attempts + 1,
                        }},
                        session=session,
                    )
                    if result.modified_count == 1:
                        outcome = "replayed"
            self.db.jobLogs.insert_one(
                {**audit, "attempt": attempts, "level": "info", "message": AUDIT[outcome], "ts": now},
                session=session,
            )
            return outcome

        try:
            with self.mongo.start_session() as session:
                return session.with_transaction(save)
        except DuplicateKeyError:
            winner = self.db.jobLogs.find_one(audit)
            if not winner:
                raise
            return outcome_from_log(winner)

    @staticmethod
    def config(project_id, investigation_id):
        return {"configurable": {"thread_id": f"{project_id}:{investigation_id}"}, "recursion_limit": 12}

    def start(self, project_id, job_id, question):
        job = self.db.jobs.find_one(
            {"_id": ObjectId(job_id), "status": "dead"}, {"queueId": 1, "attempts": 1}
        )
        if not job or not self.db.queues.find_one({"_id": job["queueId"], "projectId": ObjectId(project_id)}, {"_id": 1}):
            raise InvestigationError(404, "Dead-letter job not found in this project")
        investigation_id = str(ObjectId())
        value = self.graph.invoke(
            {
                "investigationId": investigation_id, "projectId": project_id, "jobId": job_id,
                "queueId": str(job["queueId"]), "attempts": job["attempts"], "question": question,
                "evidence": [], "nextTool": REQUIRED_FIRST[0], "useGroq": True,
            },
            self.config(project_id, investigation_id),
            durability="sync",
        )
        return self.present(value)

    def read(self, project_id, investigation_id):
        return self.present(self.snapshot(self.config(project_id, investigation_id)).values)

    def decide_replay(self, project_id, investigation_id, approved):
        config = self.config(project_id, investigation_id)
        snapshot = self.snapshot(config)
        if snapshot.values.get("outcome"):
            return self.present(snapshot.values)
        pending = [item.id for task in snapshot.tasks if task.name == "approval" for item in task.interrupts]
        if not pending:
            raise InvestigationError(409, "Investigation is not awaiting approval")
        value = self.graph.invoke(Command(resume={pending[0]: approved}), config, durability="sync")
        return self.present(value)

    def snapshot(self, config):
        state = self.graph.get_state(config)
        if not state.values.get("investigationId"):
            raise InvestigationError(404, "Investigation not found or expired")
        return state

    def present(self, state):
        result = {
            "id": state["investigationId"], "jobId": state["jobId"],
            "summary": state["summary"], "evidence": state["evidence"],
        }
        outcome = state.get("outcome")
        if outcome:
            result["outcome"] = outcome
        if outcome == "replayed":
            result["replayStatus"] = self.replay_status(state)
        return result

    def replay_status(self, state):
        ids = scope(state)
        job = self.db.jobs.find_one(
            {"_id": ids["job"], "queueId": ids["queue"]}, {"status": 1, "attempts": 1}
        )
        if not job:
            return "removed"
        expected = state["attempts"] + 1
        if job["attempts"] > expected or (job["attempts"] == expected and job["status"] == "queued"):
            previous = self.db.jobLogs.find_one(
                {"jobId": ids["job"], "attempt": expected, "$or": [
                    {"level": "error"}, {"message": "Job completed"},
                    {"level": "warn", "message": {"$regex": "^Worker lease expired"}},
                ]},
                {"message": 1}, sort=[("ts", -1)],
            )
            if not previous:
                return "superseded"
            return "completed" if previous["message"] == "Job completed" else "dead"
        return job["status"]
