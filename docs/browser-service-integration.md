# Browser integration against the local service

`npm run test:service-browser` launches the real `somaris` binary on an isolated
loopback port, opens its served UI in Chromium and WebKit, and exercises the
real HTTP API. It does not intercept browser requests or replace API responses.
The test process uses a fresh temporary data directory for each browser engine,
with hardware disabled and the built-in synthetic simulator enabled. It removes
that directory when the browser closes.

The suite covers discovery and enrollment, position commands, reversal, Stop,
motor progress while telemetry is paused, telemetry reconciliation, stalled
movement, battery observations, browser offline/reconnect behavior, confirmed
pre-write retry, and a possibly-sent command that is never replayed. It also
checks the desktop, mobile, and 480 by 480 panel layouts against the running UI.

The simulator's time based motor and stateful BLE test adapter exercise the
application's command, observation, and reconciliation paths. They are
synthetic test behavior. Their travel rates, signal strength, battery readings,
and failure scenarios do not calibrate or establish the behavior of physical
blinds. The suite never enables the hardware adapter or contacts BLE devices,
LAN addresses, or hosted services. Physical validation and calibration remain
separate work.

To run locally, install the Rust 1.99.1 toolchain, install the operating
system's `pkg-config` and `libdbus-1-dev` packages, install the locked npm
dependencies, and install the browsers required by Playwright:

```sh
cargo build --locked --bin somaris
npm ci
npx playwright install --with-deps --only-shell chromium webkit
npm run test:service-browser
```
