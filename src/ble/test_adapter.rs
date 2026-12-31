//! Stateful, in-process BLE boundary for deterministic API tests. This module
//! is compiled only for tests and never opens a Bluetooth adapter or socket.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use async_trait::async_trait;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use tokio::sync::{Notify, mpsc};

use crate::{
    controller::{ServiceAction, encode_service_action},
    simulator::{
        BatteryState, SimulatorMotor, SimulatorProfile, SimulatorScenario, SimulatorWriteOutcome,
        WirelessProfile, simulator_rssi,
    },
};

use super::{
    BleAdapter, BleAttemptTimings, BleCommandControl, BleFailure, BleFailureCause, BleFailureStage,
    BleObservation, BleScanControl, decode_ba71_voltage, encode_soma_payload,
};

type StateLock = Arc<Mutex<AdapterState>>;

#[derive(Clone)]
pub(crate) struct StatefulTestBleAdapter {
    state: StateLock,
    scan_active: Arc<AtomicBool>,
    gatt_active: Arc<AtomicUsize>,
    scan_gatt_overlap: Arc<AtomicBool>,
    scan_count: Arc<AtomicUsize>,
}

struct AdapterState {
    now: DateTime<Utc>,
    peripherals: HashMap<String, TestPeripheral>,
    write_records: Vec<TestWriteRecord>,
    next_gate: Option<Arc<TestWriteGate>>,
}

struct TestPeripheral {
    advertised_name: String,
    profile: SimulatorProfile,
    motor: SimulatorMotor,
    online: bool,
    prewrite_failures_remaining: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TestWriteOutcome {
    PreWriteFailure,
    Acknowledged,
    GattWriteError,
    PossiblySentDelivered,
    PossiblySentNotDelivered,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TestWriteRecord {
    pub peripheral_id: String,
    pub action: ServiceAction,
    pub encoded_action: Vec<u8>,
    pub attempt: u8,
    pub write_started: bool,
    pub outcome: TestWriteOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TestWriteGatePoint {
    BeforeBeginWrite,
    AfterBeginWrite,
}

pub(crate) struct TestWriteGate {
    point: TestWriteGatePoint,
    entered: AtomicBool,
    released: AtomicBool,
    entered_notify: Notify,
    released_notify: Notify,
}

impl TestWriteGate {
    fn new(point: TestWriteGatePoint) -> Arc<Self> {
        Arc::new(Self {
            point,
            entered: AtomicBool::new(false),
            released: AtomicBool::new(false),
            entered_notify: Notify::new(),
            released_notify: Notify::new(),
        })
    }

    pub(crate) async fn wait_until_entered(&self) {
        loop {
            let notified = self.entered_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.entered.load(Ordering::Acquire) {
                return;
            }
            notified.await;
        }
    }

    pub(crate) fn release(&self) {
        self.released.store(true, Ordering::Release);
        self.released_notify.notify_waiters();
    }

    fn mark_entered(&self) {
        self.entered.store(true, Ordering::Release);
        self.entered_notify.notify_waiters();
    }

    async fn wait_for_release(&self) {
        loop {
            let notified = self.released_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.released.load(Ordering::Acquire) {
                return;
            }
            notified.await;
        }
    }
}

impl StatefulTestBleAdapter {
    pub(crate) fn new(now: DateTime<Utc>) -> Self {
        Self {
            state: Arc::new(Mutex::new(AdapterState {
                now,
                peripherals: HashMap::new(),
                write_records: Vec::new(),
                next_gate: None,
            })),
            scan_active: Arc::new(AtomicBool::new(false)),
            gatt_active: Arc::new(AtomicUsize::new(0)),
            scan_gatt_overlap: Arc::new(AtomicBool::new(false)),
            scan_count: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub(crate) fn add_peripheral(
        &self,
        peripheral_id: &str,
        advertised_name: &str,
        profile: SimulatorProfile,
        current_closed_percent: u8,
        target_closed_percent: u8,
    ) {
        profile
            .validate()
            .expect("test peripheral profile must be valid");
        let mut state = self.lock_state();
        let now = state.now;
        let prewrite_failures_remaining =
            u8::from(profile.scenario == SimulatorScenario::PreWriteFailure);
        state.peripherals.insert(
            peripheral_id.to_owned(),
            TestPeripheral {
                advertised_name: advertised_name.to_owned(),
                motor: SimulatorMotor::new(
                    current_closed_percent,
                    target_closed_percent,
                    profile.travel_rate_percent_per_second,
                    now,
                ),
                profile,
                online: true,
                prewrite_failures_remaining,
            },
        );
    }

    pub(crate) fn advance_clock(&self, elapsed: Duration) {
        let mut state = self.lock_state();
        state.now += ChronoDuration::from_std(elapsed).expect("clock advance must fit chrono");
    }

    pub(crate) fn set_profile(&self, peripheral_id: &str, profile: SimulatorProfile) {
        profile
            .validate()
            .expect("test peripheral profile must be valid");
        let mut state = self.lock_state();
        let now = state.now;
        let peripheral = state
            .peripherals
            .get_mut(peripheral_id)
            .expect("test peripheral must exist");
        peripheral.motor.advance_to(now);
        peripheral
            .motor
            .set_travel_rate_percent_per_second(profile.travel_rate_percent_per_second);
        if peripheral.profile.scenario == SimulatorScenario::AcknowledgedButStalled
            && profile.scenario != SimulatorScenario::AcknowledgedButStalled
        {
            peripheral.motor.set_stalled(false, now);
        }
        peripheral.prewrite_failures_remaining =
            u8::from(profile.scenario == SimulatorScenario::PreWriteFailure);
        peripheral.profile = profile;
    }

    pub(crate) fn set_online(&self, peripheral_id: &str, online: bool) {
        if let Some(peripheral) = self.lock_state().peripherals.get_mut(peripheral_id) {
            peripheral.online = online;
        }
    }

    pub(crate) fn set_advertised_name(&self, peripheral_id: &str, name: &str) {
        if let Some(peripheral) = self.lock_state().peripherals.get_mut(peripheral_id) {
            peripheral.advertised_name = name.to_owned();
        }
    }

    pub(crate) fn set_battery_percent_estimate(&self, peripheral_id: &str, percent: u8) {
        if percent > 100 {
            return;
        }
        if let Some(peripheral) = self.lock_state().peripherals.get_mut(peripheral_id) {
            peripheral.profile.battery_percent_estimate = percent;
        }
    }

    /// Changes the host peripheral identifier while preserving motor and profile
    /// state, matching a reconnect without inventing a stable Bluetooth address.
    pub(crate) fn reconnect(&self, old_id: &str, new_id: &str) -> bool {
        let mut state = self.lock_state();
        let Some(peripheral) = state.peripherals.remove(old_id) else {
            return false;
        };
        state.peripherals.insert(new_id.to_owned(), peripheral);
        true
    }

    pub(crate) fn motor_snapshot(&self, peripheral_id: &str) -> Option<SimulatorMotor> {
        let mut state = self.lock_state();
        let now = state.now;
        let peripheral = state.peripherals.get_mut(peripheral_id)?;
        peripheral.motor.advance_to(now);
        Some(peripheral.motor)
    }

    pub(crate) fn write_records(&self) -> Vec<TestWriteRecord> {
        self.lock_state().write_records.clone()
    }

    pub(crate) fn observations_now(&self) -> Vec<BleObservation> {
        self.observations()
    }

    pub(crate) fn pause_next_write(&self, point: TestWriteGatePoint) -> Arc<TestWriteGate> {
        let gate = TestWriteGate::new(point);
        self.lock_state().next_gate = Some(gate.clone());
        gate
    }

    pub(crate) fn scan_count(&self) -> usize {
        self.scan_count.load(Ordering::Acquire)
    }

    pub(crate) fn scan_gatt_overlap(&self) -> bool {
        self.scan_gatt_overlap.load(Ordering::Acquire)
    }

    pub(crate) fn gatt_active_count(&self) -> usize {
        self.gatt_active.load(Ordering::Acquire)
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, AdapterState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn observations(&self) -> Vec<BleObservation> {
        let mut state = self.lock_state();
        let now = state.now;
        state
            .peripherals
            .iter_mut()
            .filter_map(|(peripheral_id, peripheral)| {
                if !peripheral.online
                    || peripheral.profile.scenario == SimulatorScenario::TelemetryPaused
                {
                    return None;
                }
                peripheral.motor.advance_to(now);
                Some(BleObservation {
                    peripheral_id: peripheral_id.clone(),
                    observed_address: None,
                    device_name: Some(peripheral.advertised_name.clone()),
                    rssi_dbm: simulator_rssi(peripheral.profile.wireless_profile, now),
                    manufacturer_payload: encode_soma_payload(
                        &peripheral.advertised_name,
                        peripheral.motor.current_closed_percent(),
                        peripheral.motor.target_closed_percent(),
                    ),
                })
            })
            .collect()
    }

    fn record_gatt_start(&self) -> GattOperationGuard {
        if self.scan_active.load(Ordering::Acquire) {
            self.scan_gatt_overlap.store(true, Ordering::Release);
        }
        self.gatt_active.fetch_add(1, Ordering::AcqRel);
        GattOperationGuard {
            active: self.gatt_active.clone(),
        }
    }

    async fn wait_at_gate(
        &self,
        gate: Arc<TestWriteGate>,
        control: &BleCommandControl,
    ) -> Result<(), BleFailure> {
        gate.mark_entered();
        if gate.point == TestWriteGatePoint::BeforeBeginWrite {
            tokio::select! {
                biased;
                _ = control.cancelled() => Err(control.cancellation_failure()),
                _ = gate.wait_for_release() => Ok(()),
            }
        } else {
            gate.wait_for_release().await;
            Ok(())
        }
    }
}

struct GattOperationGuard {
    active: Arc<AtomicUsize>,
}

impl Drop for GattOperationGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::AcqRel);
    }
}

struct ScanActiveGuard {
    active: Arc<AtomicBool>,
}

impl Drop for ScanActiveGuard {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

#[async_trait]
impl BleAdapter for StatefulTestBleAdapter {
    async fn scan(
        &self,
        observations: mpsc::Sender<BleObservation>,
        window: Duration,
    ) -> Result<(), BleFailure> {
        self.scan_with_control(observations, window, BleScanControl::new())
            .await
    }

    async fn scan_with_control(
        &self,
        observations: mpsc::Sender<BleObservation>,
        window: Duration,
        control: BleScanControl,
    ) -> Result<(), BleFailure> {
        self.scan_active.store(true, Ordering::Release);
        let _scan_active = ScanActiveGuard {
            active: self.scan_active.clone(),
        };
        self.scan_count.fetch_add(1, Ordering::AcqRel);
        for observation in self.observations() {
            if observations.send(observation).await.is_err() {
                break;
            }
        }
        tokio::select! {
            biased;
            _ = control.cancelled() => {},
            _ = tokio::time::sleep(window) => {},
        }
        Ok(())
    }

    async fn write_action(
        &self,
        peripheral_id: &str,
        expected_name: &str,
        action: ServiceAction,
        control: &BleCommandControl,
    ) -> Result<(), BleFailure> {
        self.write_action_with_attempt(peripheral_id, expected_name, action, 1, control)
            .await
    }

    async fn write_action_with_attempt(
        &self,
        peripheral_id: &str,
        expected_name: &str,
        action: ServiceAction,
        attempt: u8,
        control: &BleCommandControl,
    ) -> Result<(), BleFailure> {
        let _gatt = self.record_gatt_start();
        let (scenario, profile, gate, prewrite_failure) = {
            let mut state = self.lock_state();
            let gate = state.next_gate.take();
            let Some(peripheral) = state.peripherals.get_mut(peripheral_id) else {
                return Err(failure(
                    BleFailureStage::DeviceConnection,
                    Some(BleFailureCause::PeripheralNotFound),
                    true,
                    false,
                    false,
                ));
            };
            if !peripheral.online {
                return Err(failure(
                    BleFailureStage::DeviceConnection,
                    Some(BleFailureCause::PeripheralNotFound),
                    true,
                    false,
                    false,
                ));
            }
            if peripheral.advertised_name != expected_name {
                return Err(failure(
                    BleFailureStage::IdentityVerification,
                    None,
                    false,
                    false,
                    false,
                ));
            }
            if action != ServiceAction::Stop && target_for(action).is_none() {
                return Err(failure(
                    BleFailureStage::GattDiscovery,
                    None,
                    false,
                    false,
                    false,
                ));
            }
            let prewrite_failure = peripheral.prewrite_failures_remaining > 0
                && peripheral.profile.scenario == SimulatorScenario::PreWriteFailure;
            if prewrite_failure {
                peripheral.prewrite_failures_remaining -= 1;
                if peripheral.prewrite_failures_remaining == 0 {
                    peripheral.profile.scenario = SimulatorScenario::Normal;
                }
            }
            (
                peripheral.profile.scenario,
                peripheral.profile,
                gate,
                prewrite_failure,
            )
        };

        let encoded_action = encode_service_action(action);
        if let Some(gate) = gate.as_ref()
            && gate.point == TestWriteGatePoint::BeforeBeginWrite
        {
            self.wait_at_gate(gate.clone(), control).await?;
        }
        if prewrite_failure {
            self.lock_state().write_records.push(TestWriteRecord {
                peripheral_id: peripheral_id.to_owned(),
                action,
                encoded_action,
                attempt,
                write_started: false,
                outcome: TestWriteOutcome::PreWriteFailure,
            });
            return Err(failure(
                BleFailureStage::DeviceConnection,
                Some(BleFailureCause::ConnectionAbortedByLocal),
                true,
                false,
                false,
            ));
        }
        if !control.begin_write() {
            return Err(control.cancellation_failure());
        }
        if let Some(gate) = gate.as_ref()
            && gate.point == TestWriteGatePoint::AfterBeginWrite
        {
            self.wait_at_gate(gate.clone(), control).await?;
        }

        let mut state = self.lock_state();
        let now = state.now;
        let Some(peripheral) = state.peripherals.get_mut(peripheral_id) else {
            return Err(failure(BleFailureStage::GattWrite, None, false, true, true));
        };
        peripheral.motor.advance_to(now);
        let (outcome, motor_outcome) = match scenario {
            SimulatorScenario::OutcomeUnknown => (
                TestWriteOutcome::PossiblySentDelivered,
                SimulatorWriteOutcome::PossiblySentDelivered,
            ),
            SimulatorScenario::OutcomeUnknownNotDelivered => (
                TestWriteOutcome::PossiblySentNotDelivered,
                SimulatorWriteOutcome::PossiblySentNotDelivered,
            ),
            SimulatorScenario::GattWriteError => (
                TestWriteOutcome::GattWriteError,
                SimulatorWriteOutcome::PossiblySentNotDelivered,
            ),
            _ => (
                TestWriteOutcome::Acknowledged,
                SimulatorWriteOutcome::Acknowledged,
            ),
        };
        if let Some(target) = target_for(action) {
            peripheral.motor.apply_write(target, motor_outcome, now);
        } else if action == ServiceAction::Stop {
            peripheral.motor.stop_at(now);
        }
        if scenario == SimulatorScenario::AcknowledgedButStalled {
            peripheral.motor.set_stalled(true, now);
        }
        let (connect_ms, gatt_write_ms) = illustrative_timings(profile.wireless_profile);
        control.record_timings(BleAttemptTimings {
            connect_ms: Some(connect_ms),
            gatt_write_ms: Some(gatt_write_ms),
            ..BleAttemptTimings::default()
        });
        state.write_records.push(TestWriteRecord {
            peripheral_id: peripheral_id.to_owned(),
            action,
            encoded_action,
            attempt,
            write_started: true,
            outcome,
        });
        match outcome {
            TestWriteOutcome::PossiblySentDelivered
            | TestWriteOutcome::PossiblySentNotDelivered => {
                Err(failure(BleFailureStage::GattWrite, None, false, true, true))
            }
            TestWriteOutcome::GattWriteError => Err(failure(
                BleFailureStage::GattWrite,
                None,
                false,
                true,
                false,
            )),
            TestWriteOutcome::Acknowledged => Ok(()),
            TestWriteOutcome::PreWriteFailure => unreachable!("pre-write returned above"),
        }
    }

    async fn read_battery(
        &self,
        peripheral_id: &str,
        expected_name: &str,
    ) -> Result<Vec<u8>, BleFailure> {
        let _gatt = self.record_gatt_start();
        let (battery_state, battery_percent_estimate) = {
            let state = self.lock_state();
            let Some(peripheral) = state.peripherals.get(peripheral_id) else {
                return Err(failure(
                    BleFailureStage::DeviceConnection,
                    Some(BleFailureCause::PeripheralNotFound),
                    true,
                    false,
                    false,
                ));
            };
            if !peripheral.online {
                return Err(failure(
                    BleFailureStage::DeviceConnection,
                    Some(BleFailureCause::PeripheralNotFound),
                    true,
                    false,
                    false,
                ));
            }
            if peripheral.advertised_name != expected_name {
                return Err(failure(
                    BleFailureStage::IdentityVerification,
                    None,
                    false,
                    false,
                    false,
                ));
            }
            (
                peripheral.profile.battery_state,
                peripheral.profile.battery_percent_estimate,
            )
        };
        match battery_state {
            BatteryState::Unsupported => Err(failure(
                BleFailureStage::BatteryDiscovery,
                None,
                false,
                false,
                false,
            )),
            BatteryState::Unavailable => Err(failure(
                BleFailureStage::BatteryRead,
                None,
                true,
                false,
                false,
            )),
            BatteryState::ObservedSample => {
                let voltage_mv = 3_600 + u16::from(battery_percent_estimate) * 5;
                let encoded = (voltage_mv / 10).to_le_bytes();
                if decode_ba71_voltage(&encoded).is_err() {
                    return Err(failure(
                        BleFailureStage::BatteryRead,
                        None,
                        false,
                        false,
                        false,
                    ));
                }
                Ok(encoded.to_vec())
            }
        }
    }
}

fn target_for(action: ServiceAction) -> Option<u8> {
    match action {
        ServiceAction::Open => Some(0),
        ServiceAction::Close => Some(100),
        ServiceAction::SetTargetClosedPercent(percent) => Some(percent.min(100)),
        _ => None,
    }
}

fn illustrative_timings(profile: WirelessProfile) -> (u64, u64) {
    match profile {
        WirelessProfile::Standard => (0, 0),
        WirelessProfile::HallwayObserved => (80, 72),
        WirelessProfile::HallwaySlowLink => (702, 72),
        // Lower endpoints of the documented observed ranges; the fixture does
        // not sleep for these values or claim a physical timing distribution.
        WirelessProfile::AgentlabRealistic => (1_440, 109),
    }
}

fn failure(
    stage: BleFailureStage,
    cause: Option<BleFailureCause>,
    retryable_before_write: bool,
    write_may_have_been_sent: bool,
    outcome_unknown: bool,
) -> BleFailure {
    BleFailure {
        stage,
        cause,
        retryable_before_write,
        write_may_have_been_sent,
        outcome_unknown,
    }
}
