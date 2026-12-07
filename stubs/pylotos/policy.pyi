"""IDE type stubs for the PylotOS runtime capability policy gate (`pylotos.policy`)."""

from collections.abc import Iterable

ALLOW: str
ASK: str
DENY: str
HARD_DENIED_KEYS: tuple[str, ...]
ALLOW_ACTIONS: tuple[str, ...]
ASK_ACTIONS: tuple[str, ...]

class PolicyEngine:
    session_allow_all: bool
    bridge_ifaces: tuple[str, ...] | None
    def __init__(self) -> None: ...
    def reset_session(self) -> None: ...
    def set_bridge_ifaces(self, ifaces: Iterable[str] | None) -> None: ...
    def is_interface_allowed(self, iface: str | None, allowed_ifaces: Iterable[str] | None = None) -> bool: ...
    def is_hard_denied(self, action: str, target: str | None = None, source: str = "lan") -> bool: ...
    def evaluate(
        self,
        action: str,
        target: str | None = None,
        source: str = "lan",
        iface: str | None = None,
    ) -> tuple[str, str]: ...

policy: PolicyEngine

def evaluate(
    action: str,
    target: str | None = None,
    source: str = "lan",
    iface: str | None = None,
) -> tuple[str, str]: ...
def is_interface_allowed(iface: str | None, allowed_ifaces: Iterable[str] | None = None) -> bool: ...
