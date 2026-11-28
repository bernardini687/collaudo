# The hidden suite runs on the worker

The hidden suite used to drive its browser from the main Sprite through each worker's public URL. The Sprites proxy holds about one request in ten for 11–12 seconds before the first byte, while the app answers itself in milliseconds, so a random handful of tests timed out in every collaudo, a different handful each time. The suite therefore runs on the cantiere's own worker, against the app's port on localhost, once the last phase has ended. It is shipped there for the run and deleted afterwards. Story 2, reaching the app from another machine under the host's own name, is still judged through the public URL from the main Sprite. That check gets three tries, so a stall costs one try and never the story.

## Considered Options

- **Longer timeouts, or rerunning failed tests.** Rejected: every test would still pass through the proxy and still sometimes stall, and a rerun would also hide an app whose own behaviour is flaky.
- **A `sprite proxy` tunnel from the main Sprite.** Rejected: in a trial it never answered.

## Consequences

- Every worker is provisioned with Chromium, the build the suite's Playwright pins, with `chromium` on the PATH, so every impresa can use a browser while it builds. That browser is part of the shared toolchain and is recorded with it.
- The browser tests see `localhost`, not the host's own name, so an app that refuses foreign host names is caught only by what goes through the URL.
- The start time is measured on the worker as well, from the moment `./serve` begins until `/` first answers on localhost, so it includes install and build and none of the proxy. Story 4 is that measurement, not a browser test.
