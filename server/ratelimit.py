"""Process-local sliding-window limits for the authentication endpoints.

The API runs as a single uvicorn process, so in-memory state is sufficient for
this deployment.  The lock makes each limiter safe if requests are handled by
more than one thread; no external rate-limiting dependency is required.
"""

import math
import threading
import time
from collections import deque

# Failed password attempts for one username: 5 in a five-minute window.
LOGIN_MAX_PER_USERNAME = 5
LOGIN_USERNAME_WINDOW_SECONDS = 5 * 60
# Failed password attempts for one client IP: 20 in a one-minute window.
LOGIN_MAX_PER_IP = 20
LOGIN_IP_WINDOW_SECONDS = 60
# Every registration request counts, regardless of whether it succeeds.
REGISTER_MAX_PER_IP = 5
REGISTER_IP_WINDOW_SECONDS = 60

LOGIN_RATE_LIMIT_DETAIL = "Too many login attempts. Please try again later."
REGISTER_RATE_LIMIT_DETAIL = "Too many registration attempts. Please try again later."


class SlidingWindowLimiter:
    """A thread-safe sliding window of timestamps keyed by username or IP."""

    def __init__(self, max_attempts: int, window_seconds: int):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._attempts = {}
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> None:
        attempts = self._attempts.get(key)
        if attempts is None:
            return
        cutoff = now - self.window_seconds
        while attempts and attempts[0] <= cutoff:
            attempts.popleft()

    def retry_after(self, key: str):
        """Return seconds until the oldest attempt expires, or None if allowed."""
        with self._lock:
            now = time.monotonic()
            self._prune(key, now)
            attempts = self._attempts.get(key)
            if not attempts or len(attempts) < self.max_attempts:
                return None
            return max(1, math.ceil(attempts[0] + self.window_seconds - now))

    def record(self, key: str) -> None:
        """Record one attempt at the current monotonic time."""
        with self._lock:
            now = time.monotonic()
            self._prune(key, now)
            self._attempts.setdefault(key, deque()).append(now)


login_by_username = SlidingWindowLimiter(
    LOGIN_MAX_PER_USERNAME, LOGIN_USERNAME_WINDOW_SECONDS
)
login_by_ip = SlidingWindowLimiter(LOGIN_MAX_PER_IP, LOGIN_IP_WINDOW_SECONDS)
register_by_ip = SlidingWindowLimiter(
    REGISTER_MAX_PER_IP, REGISTER_IP_WINDOW_SECONDS
)


def get_client_ip(request) -> str:
    """Extract the client IP from the proxy headers, with a direct fallback."""
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        first = forwarded.split(",", 1)[0].strip()
        if first:
            return first
    real_ip = request.headers.get("X-Real-IP")
    if real_ip and real_ip.strip():
        return real_ip.strip()
    if request.client is not None:
        return request.client.host
    return "unknown"


def login_retry_after(username: str, ip: str):
    """Return the longest wait when either login failure window is full."""
    retries = [
        retry
        for retry in (
            login_by_username.retry_after(username),
            login_by_ip.retry_after(ip),
        )
        if retry is not None
    ]
    return max(retries) if retries else None


def record_login_failure(username: str, ip: str) -> None:
    login_by_username.record(username)
    login_by_ip.record(ip)
