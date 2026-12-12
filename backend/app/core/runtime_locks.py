"""Process-wide reentrant lifecycle lock coordinating job start, settings, tools, and reset."""

from __future__ import annotations

import threading

# Lock ordering invariant: acquire LIFECYCLE_LOCK outermost before
# QueueService._state_lock, dependency_service._DOWNLOAD_LOCK, or _STATUS_LOCK.
# Never acquire LIFECYCLE_LOCK from background worker threads.
LIFECYCLE_LOCK = threading.RLock()


def get_lifecycle_lock() -> threading.RLock:
    """Return the shared process-wide lifecycle lock."""
    return LIFECYCLE_LOCK
