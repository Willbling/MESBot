"""Synchronous calls and generator delegation share the same task and cancellation scope."""
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Generic, Literal, TypeVar

from .registry import ToolRegistry

T = TypeVar("T")


@dataclass(frozen=True)
class ToolResult(Generic[T]):
    data: T
    status: Literal["success", "empty", "degraded"] = "success"
    error_code: str | None = None


@dataclass(frozen=True)
class ToolContext:
    # Trusted request-scoped adapters only. The model cannot provide any of these values.
    service: object
    session: object
    mode: str = "preset"
    delivery: object = None

    @property
    def scope(self):
        from apps.datasource.models.datasource import CoreDatasource
        ds = self.service.ds
        return (ds.oid, ds.id) if isinstance(ds, CoreDatasource) else (1, None)


class ToolExecutor:
    def __init__(self, registry: ToolRegistry, context: ToolContext):
        self.registry = registry
        self.context = context

    @contextmanager
    def _invoke(self, name, streaming, arguments):
        ctx = self.context
        service = ctx.service
        service.check_stop()
        spec = self.registry.resolve(name)
        if ctx.mode not in spec.modes or streaming != spec.streaming:
            raise PermissionError(name)
        if spec.requires_source:
            ds = getattr(service, "ds", None)
            if ds is None or (not service.current_assistant and
                              getattr(ds, "oid", service.current_user.oid) != service.current_user.oid):
                raise PermissionError(name)
        # Keep the original step lifecycle, including usage on partial streams and recovery.
        # Do not turn exceptions into ordinary results: the caller distinguishes stop,
        # timeouts, candidate validation failures and database errors by exception type.
        trace = service.execution_trace
        previous = trace.active_tool if trace else None
        if trace and spec.operation:
            trace.active_tool = spec
        try:
            yield spec.handler(ctx, **arguments)
            service.check_stop()
        finally:
            if trace:
                trace.active_tool = previous

    def call(self, name, **arguments) -> ToolResult:
        with self._invoke(name, False, arguments) as value:
            if isinstance(value, ToolResult):
                return value
            return ToolResult(value)

    def stream(self, name, **arguments):
        # Keep the scope open during iteration and preserve the generator's return value.
        with self._invoke(name, True, arguments) as chunks:
            return (yield from chunks)
