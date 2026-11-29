import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

export const financeSite = "http://localhost:41378";
const worker = "https://fixture.invalid";
const root = resolve(process.env.FAMILYHUB_BROWSER_DIST || "apps/web/dist");

/** Opens an isolated mobile page. The built app and its read-only fixtures never use the network. */
export async function openOfflineFinancePage(browser, readEndpoint, now = "2030-01-04T18:00:00Z") {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
    const page = await context.newPage(), errors = [], unexpected = [];
    await page.clock.setFixedTime(new Date(now));
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await context.addInitScript(endpoint => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: endpoint, ApiKey: "fixture" })), worker);
    await context.route("**/*", async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === financeSite && req.method() === "GET" && url.pathname.startsWith("/familyhub/")) {
            const file = resolve(root, url.pathname.slice("/familyhub/".length) || "index.html");
            if (!file.startsWith(root + sep)) throw Error("Invalid fixture asset path");
            try {
                const body = await readFile(file);
                const contentType = ({ ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" })[extname(file)] || "application/octet-stream";
                return route.fulfill({ body, contentType });
            } catch { return route.fulfill({ status: 404 }); }
        }
        if (url.origin !== worker || !["GET", "OPTIONS"].includes(req.method())) {
            unexpected.push(req.method() + " " + url.origin);
            return route.abort();
        }
        const headers = { "access-control-allow-origin": financeSite, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "x-familyhub-key" };
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        const json = await readEndpoint(url.pathname, url.searchParams) ?? (url.pathname === "/health" ? { status: "ok", capabilities: [] } :
            { accounts: [], items: [], jobs: [], state: "idle" });
        return route.fulfill({ json, headers });
    });
    return { context, page, errors, unexpected };
}
