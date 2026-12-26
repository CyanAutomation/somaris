# Somaris application installation

Serve the dashboard and API from the same trusted HTTPS origin. A plain HTTP LAN address does not provide the secure context required for service workers on standard browsers. Loopback development addresses can be treated as secure by browsers.

## Deployment

1. Choose a stable local hostname and arrange DNS for every client.
2. Terminate TLS at a trusted reverse proxy or the deployment's HTTPS endpoint. Use a certificate trusted by each client device, including wall panels.
3. Proxy the dashboard, manifest, service worker and `/api/` paths to the same Somaris service. Preserve the request path and origin. Restrict access to the control API at the trusted network or authenticated proxy boundary. Somaris administrator sign-in protects settings and does not authenticate physical control requests.
4. Open the HTTPS address on each target device. In Settings → This device, check the installation status. Use the install action when offered, or the browser's installation menu. On iOS, use Safari's Share → Add to Home Screen.

For a reverse proxy on the same host as the default Somaris listener, a Caddy configuration can start with the following.

```caddyfile
somaris.home.arpa {
    tls internal
    reverse_proxy 127.0.0.1:8080
}
```

Configure DNS and install the proxy's local CA certificate in each client's trust store. Restrict access to the hostname to trusted clients or add authentication at the proxy before exposing it. Adjust the upstream if Somaris runs in a container or uses another listener.

The manifest keeps the existing root application identity. The service worker caches the static shell so an unavailable controller can show the connection screen. It never caches API responses or replays control requests. The dashboard unlocks only after a fresh managed-blind response succeeds.

## Verification

Check a first install and home-screen launch on Android and iOS. Check panel and phone layouts in both orientations, safe areas, 200% text scaling, keyboard focus and screen-reader announcements. Disconnect the device and verify that only the connection screen is available. Reconnect and verify that controls return after a fresh response. With two tabs open, deploy a new shell version and verify the update prompt and deferred reload while a command or edit is in progress.

The installation status and browser support vary by platform. Verify the certificate, routing and access boundary on the deployed origin before considering installation complete.
