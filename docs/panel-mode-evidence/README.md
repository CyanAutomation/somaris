# Panel mode browser evidence

These screenshots use the repository's local four-blind demo fixture at a 480×480 viewport. No hardware commands were sent.

The unavailable-blind comparison captures the error after a mocked refresh: the old global banner pushes the lower cards down, while the new persistent inline message keeps the blind controls in their reserved card positions.

| View | Before (`origin/main`) | After |
| --- | --- | --- |
| Dark, menu closed | [before-dark-closed.png](before-dark-closed.png) | [after-dark-closed.png](after-dark-closed.png) |
| Dark, menu open | [before-dark-open.png](before-dark-open.png) | [after-dark-open.png](after-dark-open.png) |
| Light, menu closed | [before-light-closed.png](before-light-closed.png) | [after-light-closed.png](after-light-closed.png) |
| Light, menu open | [before-light-open.png](before-light-open.png) | [after-light-open.png](after-light-open.png) |
| Unavailable blind refresh error | [before-refresh-error.png](before-refresh-error.png) | [after-refresh-error.png](after-refresh-error.png) |
| Desktop regression | [before-desktop.png](before-desktop.png) | [after-desktop.png](after-desktop.png) |
| Mobile regression | [before-mobile.png](before-mobile.png) | [after-mobile.png](after-mobile.png) |
