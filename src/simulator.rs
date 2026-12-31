//! Shared, typed configuration for synthetic blind behavior.

use serde::{Deserialize, Serialize};

pub const MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND: u8 = 1;
pub const MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND: u8 = 10;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SimulatorScenario {
    #[default]
    Normal,
    PreWriteFailure,
    OutcomeUnknown,
    GattWriteError,
    TelemetryPaused,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WirelessProfile {
    Standard,
    #[default]
    HallwayObserved,
    HallwaySlowLink,
    AgentlabRealistic,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatteryState {
    Unsupported,
    #[default]
    Unavailable,
    ObservedSample,
}

/// Per-blind synthetic behavior. These values describe simulator output and do
/// not represent measurements from a physical motor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SimulatorProfile {
    pub scenario: SimulatorScenario,
    pub wireless_profile: WirelessProfile,
    pub battery_state: BatteryState,
    pub battery_percent_estimate: u8,
    pub travel_rate_percent_per_second: u8,
}

impl Default for SimulatorProfile {
    fn default() -> Self {
        Self {
            scenario: SimulatorScenario::Normal,
            wireless_profile: WirelessProfile::HallwayObserved,
            battery_state: BatteryState::Unavailable,
            battery_percent_estimate: 100,
            travel_rate_percent_per_second: 1,
        }
    }
}

impl SimulatorProfile {
    pub fn validate(&self) -> Result<(), String> {
        if !(MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND
            ..=MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND)
            .contains(&self.travel_rate_percent_per_second)
        {
            return Err(format!(
                "travel_rate_percent_per_second must be from {MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND} to {MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND}"
            ));
        }
        if self.battery_percent_estimate > 100 {
            return Err("battery_percent_estimate must be from 0 to 100".into());
        }
        Ok(())
    }
}
