const PORT = Number(process.env["PORT"] ?? 8080);
const VARIANT = process.env["COLLAUDO_VARIANT"] ?? "";

const built = await Bun.build({
  entrypoints: [new URL("client.ts", import.meta.url).pathname],
  minify: true,
});
if (!built.success || built.outputs[0] === undefined) {
  throw new Error("client build failed");
}
const script = await built.outputs[0].text();

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Kanban</title>
    <script>window.VARIANT = ${JSON.stringify(VARIANT)};</script>
    <script type="module" src="/app.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;

const html = (): Response =>
  new Response(page, { headers: { "content-type": "text/html" } });

Bun.serve({
  hostname: "0.0.0.0",
  port: PORT,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/app.js") {
      return new Response(script, {
        headers: { "content-type": "text/javascript" },
      });
    }
    if (pathname === "/") return html();
    if (pathname.startsWith("/boards/")) {
      return VARIANT === "deep-link-fails"
        ? new Response("not found", { status: 404 })
        : html();
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`kanban listening on ${PORT}`);
