"""Bounded frame queue — live drops oldest; playback keeps short lookahead."""

from __future__ import annotations

import threading
from collections import deque
from typing import Deque, Generic, TypeVar

T = TypeVar("T")


class BoundedFrameQueue(Generic[T]):
    def __init__(self, maxsize: int = 8, *, drop_oldest: bool = True) -> None:
        self.maxsize = max(1, int(maxsize))
        self.drop_oldest = drop_oldest
        self._q: Deque[T] = deque()
        self._cv = threading.Condition()
        self._closed = False
        self.dropped = 0

    def put(self, item: T) -> bool:
        with self._cv:
            if self._closed:
                return False
            if len(self._q) >= self.maxsize:
                if self.drop_oldest:
                    self._q.popleft()
                    self.dropped += 1
                else:
                    return False
            self._q.append(item)
            self._cv.notify()
            return True

    def get(self, timeout: float | None = 0.5) -> T | None:
        with self._cv:
            if not self._q and not self._closed:
                self._cv.wait(timeout=timeout)
            if not self._q:
                return None
            return self._q.popleft()

    def clear(self) -> None:
        with self._cv:
            self._q.clear()

    def close(self) -> None:
        with self._cv:
            self._closed = True
            self._cv.notify_all()

    def __len__(self) -> int:
        with self._cv:
            return len(self._q)
