"""Static per-process definitions. A registry never holds a session or a user."""
from dataclasses import dataclass
from inspect import isgeneratorfunction
from typing import Callable

from pydantic import ConfigDict, validate_call


@dataclass(frozen=True)
class ToolSpec:
    name: str
    handler: Callable
    operation: str | None
    streaming: bool
    requires_source: bool
    version: str = "1"
    modes: tuple[str, ...] = ("preset",)


class ToolRegistry:
    def __init__(self):
        self._tools: dict[str, ToolSpec] = {}

    def register(self, name, *, operation=None, source=False):
        def install(handler):
            if name in self._tools:
                raise ValueError(name)
            # Strict argument binding rejects extra parameters, including attempts to set identity.
            checked = validate_call(config=ConfigDict(strict=True, arbitrary_types_allowed=True),
                                    validate_return=True)(handler)
            self._tools[name] = ToolSpec(name, checked, operation, isgeneratorfunction(handler), source)
            return handler
        return install

    def resolve(self, name: str) -> ToolSpec:
        return self._tools[name]
