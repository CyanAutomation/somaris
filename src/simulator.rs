//! Shared, typed configuration for synthetic blind behavior.

use chrono::{DateTime, Utc};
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
    OutcomeUnknownNotDelivered,
    GattWriteError,
    AcknowledgedButStalled,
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

/// Returns the deterministic synthetic RSSI used by simulator observations.
/// The hallway sequence is illustrative simulator output, not a physical
/// measurement guarantee.
pub fn simulator_rssi(profile: WirelessProfile, now: DateTime<Utc>) -> i16 {
    const HALLWAY_RSSI_SAMPLES: [i16; 26] = [
        -82, -85, -87, -71, -83, -67, -67, -90, -85, -85, -86, -85, -88, -85, -87, -86, -83, -83,
        -83, -82, -84, -84, -84, -85, -84, -82,
    ];
    match profile {
        WirelessProfile::Standard => -60,
        WirelessProfile::HallwayObserved
        | WirelessProfile::HallwaySlowLink
        | WirelessProfile::AgentlabRealistic => {
            let index = now
                .timestamp()
                .rem_euclid(HALLWAY_RSSI_SAMPLES.len() as i64) as usize;
            HALLWAY_RSSI_SAMPLES[index]
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatteryState {
    Unsupported,
    #[default]
    Unavailable,
    ObservedSample,
}

/// The synthetic result of a command write. Only a failure known to have
/// happened before the write is safe to submit again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SimulatorWriteOutcome {
    PreWriteFailure,
    Acknowledged,
    PossiblySentDelivered,
    PossiblySentNotDelivered,
}

impl SimulatorWriteOutcome {
    pub fn retry_safe(self) -> bool {
        matches!(self, Self::PreWriteFailure)
    }

    fn may_have_reached_motor(self) -> bool {
        matches!(self, Self::Acknowledged | Self::PossiblySentDelivered)
    }
}

/// Deterministic synthetic motor state, distinct from advertisement telemetry.
/// The model is part of durable service state. Its clock is rebased at startup
/// and enable transitions, so disabled or offline time never becomes travel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SimulatorMotor {
    current_closed_percent: u8,
    target_closed_percent: u8,
    travel_rate_percent_per_second: u8,
    stalled: bool,
    fractional_milliseconds: u16,
    last_advanced_at: DateTime<Utc>,
    clock_initialized: bool,
}

impl Default for SimulatorMotor {
    fn default() -> Self {
        Self {
            current_closed_percent: 100,
            target_closed_percent: 100,
            travel_rate_percent_per_second: MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
            stalled: false,
            fractional_milliseconds: 0,
            last_advanced_at: DateTime::<Utc>::default(),
            clock_initialized: false,
        }
    }
}

impl SimulatorMotor {
    pub fn new(
        current_closed_percent: u8,
        target_closed_percent: u8,
        travel_rate_percent_per_second: u8,
        now: DateTime<Utc>,
    ) -> Self {
        Self {
            current_closed_percent: current_closed_percent.min(100),
            target_closed_percent: target_closed_percent.min(100),
            travel_rate_percent_per_second: travel_rate_percent_per_second.clamp(
                MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
                MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
            ),
            stalled: false,
            fractional_milliseconds: 0,
            last_advanced_at: now,
            clock_initialized: true,
        }
    }

    pub fn uninitialized_with_travel_rate(travel_rate_percent_per_second: u8) -> Self {
        let mut motor = Self::default();
        motor.set_travel_rate_percent_per_second(travel_rate_percent_per_second);
        motor
    }

    pub fn current_closed_percent(self) -> u8 {
        self.current_closed_percent
    }

    pub fn target_closed_percent(self) -> u8 {
        self.target_closed_percent
    }

    pub fn travel_rate_percent_per_second(self) -> u8 {
        self.travel_rate_percent_per_second
    }

    pub fn is_stalled(self) -> bool {
        self.stalled
    }

    pub fn output_state_changed_from(self, previous: Self) -> bool {
        self.current_closed_percent != previous.current_closed_percent
            || self.target_closed_percent != previous.target_closed_percent
            || self.stalled != previous.stalled
    }

    pub fn is_uninitialized(self) -> bool {
        !self.clock_initialized && self.last_advanced_at == DateTime::<Utc>::default()
    }

    pub fn set_travel_rate_percent_per_second(&mut self, rate: u8) {
        self.travel_rate_percent_per_second = rate.clamp(
            MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
            MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
        );
    }

    pub fn resume_at(&mut self, now: DateTime<Utc>) {
        self.last_advanced_at = now;
        self.fractional_milliseconds = 0;
        self.clock_initialized = true;
    }

    pub fn reset(
        &mut self,
        current_closed_percent: u8,
        target_closed_percent: u8,
        now: DateTime<Utc>,
    ) {
        self.current_closed_percent = current_closed_percent.min(100);
        self.target_closed_percent = target_closed_percent.min(100);
        self.stalled = false;
        self.fractional_milliseconds = 0;
        self.last_advanced_at = now;
        self.clock_initialized = true;
    }

    pub fn advance_to(&mut self, now: DateTime<Utc>) {
        if !self.clock_initialized {
            self.resume_at(now);
            return;
        }
        let elapsed_ms = now
            .signed_duration_since(self.last_advanced_at)
            .num_milliseconds()
            .max(0) as u64;
        if now > self.last_advanced_at {
            self.last_advanced_at = now;
        }
        if elapsed_ms == 0
            || self.stalled
            || self.current_closed_percent == self.target_closed_percent
        {
            if self.current_closed_percent == self.target_closed_percent {
                self.fractional_milliseconds = 0;
            }
            return;
        }

        let accumulated = u128::from(self.fractional_milliseconds)
            + u128::from(elapsed_ms) * u128::from(self.travel_rate_percent_per_second);
        let steps = (accumulated / 1_000).min(100) as u8;
        self.fractional_milliseconds = (accumulated % 1_000) as u16;
        if self.current_closed_percent < self.target_closed_percent {
            self.current_closed_percent = self
                .current_closed_percent
                .saturating_add(steps)
                .min(self.target_closed_percent);
        } else {
            self.current_closed_percent = self
                .current_closed_percent
                .saturating_sub(steps)
                .max(self.target_closed_percent);
        }
        if self.current_closed_percent == self.target_closed_percent {
            self.fractional_milliseconds = 0;
        }
    }

    pub fn apply_write(
        &mut self,
        target_closed_percent: u8,
        outcome: SimulatorWriteOutcome,
        now: DateTime<Utc>,
    ) {
        self.advance_to(now);
        if outcome.may_have_reached_motor() {
            self.target_closed_percent = target_closed_percent.min(100);
            if self.current_closed_percent == self.target_closed_percent {
                self.fractional_milliseconds = 0;
            }
        }
    }

    pub fn stop_at(&mut self, now: DateTime<Utc>) {
        self.advance_to(now);
        self.target_closed_percent = self.current_closed_percent;
        self.fractional_milliseconds = 0;
    }

    pub fn set_stalled(&mut self, stalled: bool, now: DateTime<Utc>) {
        self.advance_to(now);
        self.stalled = stalled;
        self.fractional_milliseconds = 0;
    }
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

#[cfg(test)]
mod tests {
    use super::{SimulatorMotor, SimulatorWriteOutcome};
    use chrono::{TimeZone, Utc};

    fn at(milliseconds: i64) -> chrono::DateTime<Utc> {
        Utc.timestamp_millis_opt(milliseconds).single().unwrap()
    }

    #[test]
    fn motor_uses_elapsed_time_and_clamps_at_its_target() {
        let mut motor = SimulatorMotor::new(100, 0, 2, at(0));

        motor.advance_to(at(450));
        assert_eq!(motor.current_closed_percent(), 100);
        motor.advance_to(at(2_450));
        assert_eq!(motor.current_closed_percent(), 96);
        motor.advance_to(at(80_000));
        assert_eq!(motor.current_closed_percent(), 0);
        assert_eq!(motor.target_closed_percent(), 0);
    }

    #[test]
    fn stop_advances_to_the_stop_time_and_holds_mid_motion() {
        let mut motor = SimulatorMotor::new(100, 0, 10, at(0));

        motor.stop_at(at(2_400));
        assert_eq!(motor.current_closed_percent(), 76);
        assert_eq!(motor.target_closed_percent(), 76);
        motor.advance_to(at(20_000));
        assert_eq!(motor.current_closed_percent(), 76);
    }

    #[test]
    fn direction_changes_continue_from_the_actual_position() {
        let mut motor = SimulatorMotor::new(100, 0, 10, at(0));
        motor.advance_to(at(2_000));
        motor.apply_write(100, SimulatorWriteOutcome::Acknowledged, at(2_000));
        motor.advance_to(at(3_500));

        assert_eq!(motor.current_closed_percent(), 95);
        assert_eq!(motor.target_closed_percent(), 100);
    }

    #[test]
    fn stall_is_deterministic_and_resumes_from_the_current_position() {
        let mut motor = SimulatorMotor::new(100, 0, 10, at(0));
        motor.set_stalled(true, at(2_000));
        motor.advance_to(at(12_000));
        assert_eq!(motor.current_closed_percent(), 80);
        assert!(motor.is_stalled());

        motor.set_stalled(false, at(12_000));
        motor.advance_to(at(14_000));
        assert_eq!(motor.current_closed_percent(), 60);
    }

    #[test]
    fn write_outcomes_apply_only_known_delivery_and_only_prewrite_is_retry_safe() {
        let mut motor = SimulatorMotor::new(50, 50, 3, at(0));

        assert!(SimulatorWriteOutcome::PreWriteFailure.retry_safe());
        assert!(!SimulatorWriteOutcome::PossiblySentDelivered.retry_safe());
        assert!(!SimulatorWriteOutcome::PossiblySentNotDelivered.retry_safe());
        motor.apply_write(20, SimulatorWriteOutcome::PreWriteFailure, at(0));
        assert_eq!(motor.target_closed_percent(), 50);
        motor.apply_write(20, SimulatorWriteOutcome::PossiblySentNotDelivered, at(0));
        assert_eq!(motor.target_closed_percent(), 50);
        motor.apply_write(20, SimulatorWriteOutcome::PossiblySentDelivered, at(0));
        assert_eq!(motor.target_closed_percent(), 20);
        motor.apply_write(255, SimulatorWriteOutcome::Acknowledged, at(0));
        assert_eq!(motor.target_closed_percent(), 100);
    }

    #[test]
    fn simulator_rate_is_bounded_and_backwards_time_does_not_move_the_motor() {
        let mut motor = SimulatorMotor::new(100, 0, u8::MAX, at(1_000));
        assert_eq!(motor.travel_rate_percent_per_second(), 10);
        motor.advance_to(at(0));
        assert_eq!(motor.current_closed_percent(), 100);
        motor.advance_to(at(2_000));
        assert_eq!(motor.current_closed_percent(), 90);
    }

    #[test]
    fn simulator_uninitialized_motor_does_not_treat_epoch_as_travel_time() {
        let mut motor = SimulatorMotor {
            target_closed_percent: 0,
            ..SimulatorMotor::default()
        };

        motor.advance_to(at(1_000_000));

        assert_eq!(motor.current_closed_percent(), 100);
        assert_eq!(motor.target_closed_percent(), 0);
    }

    #[test]
    fn simulator_motor_with_saved_clock_from_previous_schema_migrates_as_initialized() {
        let motor = SimulatorMotor {
            current_closed_percent: 40,
            target_closed_percent: 0,
            last_advanced_at: at(1_000),
            clock_initialized: false,
            ..SimulatorMotor::default()
        };

        assert!(!motor.is_uninitialized());
    }
}
