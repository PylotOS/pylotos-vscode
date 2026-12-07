"""IDE type stubs for Secondary BLE DFU Field OTA (`pylotos.ble_dfu`)."""

DFU_SERVICE_UUID: str
DFU_CTRL_UUID: str
DFU_DATA_UUID: str

OP_BEGIN: int
OP_DATA: int
OP_COMMIT: int
OP_ABORT: int

STATUS_OK: int
STATUS_BAD_STATE: int
STATUS_BAD_HEADER: int
STATUS_SHA_MISMATCH: int
STATUS_SIG_INVALID: int
STATUS_ERR: int

class BleDfuSession:
    target: str
    active: bool
    expected_size: int
    expected_sha: str
    expected_sig: str
    written: int
    def __init__(self, target: str = "recovery") -> None: ...
    def handle_packet(self, pkt: bytes | bytearray | memoryview) -> tuple[int, str]: ...
    def abort(self) -> None: ...
