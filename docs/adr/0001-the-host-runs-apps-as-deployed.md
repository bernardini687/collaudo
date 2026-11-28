# The host runs apps as deployed

A cantiere's app is judged on a Sprite, reached from another machine under the Sprite's own hostname: a deployment, not a localhost session. Dev servers refuse that hostname by default (Bun's answers 403 to any Host that isn't localhost or an IP, and Vite and webpack-dev-server do the same), so an app left in development mode would come out as "did not start" for a reason that says nothing about its quality. The collaudo therefore starts `./serve` with `NODE_ENV=production`, as Node hosts such as Heroku and Render do by default. The start convention says only that the app is reached under the host's own name, the way a deployed app is: it never names `NODE_ENV`, since that would hint at a stack. Each impresa is told it is deployed and is left to know what that means for its stack.

## Considered Options

- **Rewriting the Host header in a proxy on the Sprite**, so the app runs exactly as the agent ran it. Rejected: more machinery on every Sprite, and the collaudo would no longer match the deployment the contract describes.
- **Saying nothing in the contract and setting `NODE_ENV` silently.** Rejected: the app would be judged in an environment it was never told about.

## Consequences

Under `NODE_ENV=production`, npm, pnpm and yarn classic skip dev dependencies. A `./serve` that builds with a dev tool must install it explicitly, as it would on any Node host. Missing that is a deployment bug, and it counts against the cantiere.
