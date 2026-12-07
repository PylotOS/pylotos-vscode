"""IDE type stubs for the PylotOS typed OS PubSub event bus (`pylotos.events`)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

TOPIC_WIFI_CHANGED: str
TOPIC_POWER_BATTERY: str
TOPIC_INPUT_HOTKEY: str
TOPIC_SENSOR_IMU: str
TOPIC_OTA_STATE: str
TOPIC_APP_STARTED: str
TOPIC_APP_STOPPED: str
TOPIC_SERVICE_STATE: str

EventHandler = Callable[[str, Any], Any]


class Subscription:
    topic: str
    def __init__(self, bus: EventBus, topic: str, handler: EventHandler) -> None: ...
    def unsubscribe(self) -> None: ...


class EventBus:
    def __init__(self, max_last: int = 32) -> None: ...
    def subscribe(self, topic: str, handler: EventHandler) -> Subscription: ...
    def unsubscribe(self, topic: str, handler: EventHandler) -> bool: ...
    def publish(self, topic: str, payload: Any = None) -> int: ...
    async def wait_for(self, topic: str, timeout_ms: int = 0) -> Any: ...
    def last(self, topic: str, default: Any = None) -> Any: ...
    def topics(self) -> tuple[str, ...]: ...
    def clear(self, topic: str | None = None) -> None: ...
    def stats(self) -> dict[str, int]: ...


events: EventBus
