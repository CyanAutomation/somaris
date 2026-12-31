mod hardware;
mod protocol;

#[cfg(test)]
pub(crate) mod test_adapter;

pub use hardware::{
    BleAdapter, BleAttemptTimings, BleCommandControl, BleFailure, BleFailureCause, BleFailureStage,
    BleObservation, BlePhase, BleScanControl, BtleplugAdapter, MotorSettingsReadback,
    MotorSpeedReadbackStatus,
};
pub use protocol::{
    BA71_CHARACTERISTIC_UUID, BatteryReading, BleDecodeError, ParsedSomaAdvertisement,
    SOMA_MANUFACTURER_ID, SOMA_PAYLOAD_VERSION, decode_ba71_voltage, encode_soma_payload,
    parse_soma_payload,
};
