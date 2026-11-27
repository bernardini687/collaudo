import { certificatePage, coverPage, indexPage, judgesPage } from "./pages.ts";
import { verdicts } from "./verdict.ts";

export interface ServeOptions {
  /** The archive of gare: one directory per gara. */
  root: string;
  /** The Collaudo commit the judges page is versioned with. */
  commit: string;
}

const html = (body: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

/** Answers a request from the archive; every page is rendered from it on demand. */
export function pagesHandler(options: ServeOptions) {
  return async (request: Request): Promise<Response> => {
    const parts = new URL(request.url).pathname
      .split("/")
      .filter((p) => p !== "")
      .map((p) => decodeURIComponent(p));
    if (parts.length === 0)
      return html(indexPage(await verdicts(options.root)));
    if (parts.length === 1 && parts[0] === "how-mr-collaudo-judges") {
      return html(judgesPage(options.commit));
    }
    if (parts[0] === "gare" && (parts.length === 2 || parts.length === 3)) {
      const gara = (await verdicts(options.root)).find(
        (g) => g.name === parts[1],
      );
      if (gara === undefined) return html("not found", 404);
      if (parts.length === 2) return html(coverPage(gara));
      const certificate = gara.certificates.find((c) => c.id === parts[2]);
      if (certificate === undefined) return html("not found", 404);
      return html(certificatePage(gara, certificate));
    }
    return html("not found", 404);
  };
}

export function servePages(options: ServeOptions, port: number) {
  return Bun.serve({ port, fetch: pagesHandler(options) });
}
