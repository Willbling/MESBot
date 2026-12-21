"""Question-scoped cancellation for the single API worker (see start.sh)."""
import asyncio
from contextlib import contextmanager, aclosing
from contextvars import ContextVar
from queue import Empty, SimpleQueue
from time import monotonic
from threading import Event, Lock, Timer


class QuestionStopped(asyncio.CancelledError):
    """Do not let model fallbacks or SQL recovery catch an explicit stop."""


class QuestionRun:
    def __init__(self, loop):
        self.loop = loop
        self.stopping = Event()
        self.lock = Lock()
        self.closed = False
        self.interrupt = None

    def check(self):
        if self.stopping.is_set():
            raise QuestionStopped()

    def stop(self):
        with self.lock:
            if self.closed:
                return False
            self.stopping.set()
            if self.interrupt:
                # Keep the lease until cancel returns, before the connection can re-enter its pool.
                self.interrupt()
            return True

    def seal(self):
        with self.lock:
            self.closed = True
            return self.stopping.is_set()

    @contextmanager
    def lease(self, interrupt):
        with self.lock:
            self.check()
            self.interrupt = interrupt
        try:
            yield
        finally:
            with self.lock:
                self.interrupt = None
            self.check()

    def stream(self, model, *args, **kwargs):
        """Drive one cancellable HTTP stream, without closing the cached model's client."""
        self.check()
        chunks = SimpleQueue()
        timeout = kwargs.get("timeout")
        deadline = monotonic() + timeout if isinstance(timeout, (float, int)) and timeout > 0 else None
        done = object()
        stopped = Event()
        task = None

        async def produce():
            nonlocal task
            task = asyncio.current_task()
            if stopped.is_set():
                return
            async with aclosing(model.astream(*args, **kwargs)) as response:
                async for chunk in response:
                    if stopped.is_set():
                        return
                    chunks.put(chunk)

        def interrupt():
            stopped.set()
            if task is not None:
                self.loop.call_soon_threadsafe(task.cancel)

        with self.lease(interrupt):
            future = asyncio.run_coroutine_threadsafe(produce(), self.loop)
            future.add_done_callback(lambda _: chunks.put(done))
            try:
                while True:
                    self.check()
                    try:
                        chunk = chunks.get(timeout=max(0, deadline - monotonic()) if deadline else None)
                    except Empty as exc:
                        self.check()
                        raise TimeoutError from exc
                    self.check()
                    if chunk is done:
                        break
                    yield chunk
            finally:
                if not future.done():
                    interrupt()
                try:
                    future.result()
                except Exception:
                    if not stopped.is_set():
                        raise


_runs = {}
_registry_lock = Lock()
_query_run = ContextVar("question_sql", default=None)


def register(key, run):
    with _registry_lock:
        _runs[key] = run


def forget(key):
    with _registry_lock:
        _runs.pop(key, None)


def request_stop(key):
    with _registry_lock:
        run = _runs.get(key)
    return run.stop() if run else False


@contextmanager
def query_scope(run):
    token = _query_run.set(run)
    try:
        yield
    finally:
        _query_run.reset(token)


@contextmanager
def query_timeout(seconds):
    token = _timeout.set(seconds)
    try:
        yield
    finally:
        _timeout.reset(token)


_timeout = ContextVar("count_timeout", default=None)


@contextmanager
def cancellable_query(connection, *, sqlalchemy=False):
    run = _query_run.get()
    seconds = _timeout.get()
    if not run and not seconds:
        yield
        return
    if run:
        run.check()
    if sqlalchemy:
        connection = connection.connection().connection.driver_connection
    cancel = getattr(connection, "cancel", None)
    from contextlib import nullcontext
    with run.lease(cancel if callable(cancel) else None) if run else nullcontext():
        if not seconds:
            yield
            return
        if not callable(cancel):
            raise NotImplementedError("count cancellation unavailable")
        expired = Event()

        def abort():
            expired.set()
            cancel()

        timer = Timer(seconds, abort)
        timer.start()
        try:
            yield
        finally:
            timer.cancel()
            timer.join()
            if run:
                run.check()
            if expired.is_set():
                raise TimeoutError("count timeout")
