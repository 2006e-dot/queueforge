"""Private JSON-lines bridge between Express and the Python agent."""

import json
import logging
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

from pymongo import MongoClient

from workflow import InvestigationError, Investigator

logger = logging.getLogger(__name__)


def serve(investigator):
    methods = {"start": investigator.start, "read": investigator.read, "decision": investigator.decide_replay}
    output_lock = Lock()

    def respond(request):
        request_id = request["id"]
        try:
            result = methods[request["operation"]](**request["args"])
            response = {"id": request_id, "result": result}
        except InvestigationError as error:
            response = {"id": request_id, "error": str(error), "status": error.status}
        except Exception as error:
            logger.error("Agent request failed (%s)", type(error).__name__)
            response = {"id": request_id, "error": "The investigation could not be completed", "status": 500}
        with output_lock:
            print(json.dumps(response), flush=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        for line in sys.stdin:
            pool.submit(respond, json.loads(line))


def main():
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    with MongoClient(os.environ["MONGODB_URI"], serverSelectionTimeoutMS=5000) as mongo:
        serve(Investigator(mongo))


if __name__ == "__main__":
    main()
