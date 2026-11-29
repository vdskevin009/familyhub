/** Finishes the existing owner's staged collection. Never opens a connector or reads an operational default. */
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { handoffFinanceTransactions } from "../apps/worker/dist/finance-transaction-owner.js";

class CommandError extends Error {}
async function main(argv) {
    const flags = new Map();
    for (let i = 0; i < argv.length; i += 2) {
        if (!["--cycle", "--runtime", "--expected-revision", "--review"].includes(argv[i])
            || flags.has(argv[i]) || !argv[i+1] || argv[i+1].startsWith("--")) throw new CommandError("Invalid staged refresh arguments.");
        flags.set(argv[i], argv[i+1]);
    }
    const dir = flags.get("--cycle"), configPath=flags.get("--runtime");
    if (!dir || !isAbsolute(dir) || !configPath || !isAbsolute(configPath))
        throw new CommandError("Supply the absolute cycle directory and trusted runtime configuration.");
    const incoming=await realpath(dir), runtimePath=await realpath(configPath);
    const inside = (parent,file) => {
        const rel=relative(parent,file);
        return !isAbsolute(rel) && rel!==".." && !rel.startsWith(".."+sep);
    };
    if (inside(incoming,runtimePath)) throw new CommandError("Use the trusted worker runtime outside the received cycle.");
    const config=JSON.parse(await readFile(runtimePath,"utf8"));
    if (typeof config.DataDirectory!=="string" || !isAbsolute(config.DataDirectory)
        || typeof config.WorkerEntry!=="string" || !isAbsolute(config.WorkerEntry)
        || typeof config.NodePath!=="string" || !isAbsolute(config.NodePath))
        throw new CommandError("Incomplete worker runtime configuration.");
    const workerData=await realpath(config.DataDirectory), port=config.Port??4713;
    if (!Number.isSafeInteger(port) || port<1 || port>65535) throw new CommandError("Invalid worker runtime port.");
    if (port!==4713) {
        // An isolated runtime can choose another listener only with its own private pairing directory.
        if (!inside(dirname(runtimePath),workerData))
            throw new CommandError("An alternate port requires a pairing directory within the isolated runtime.");
    }
    const url = new URL("http://127.0.0.1:"+port);
    const path = join(incoming, "transaction-collection.json");
    if ((await stat(path)).size > 20_000_000) throw new CommandError("The staged collection exceeds the worker limit.");
    const bytes=await readFile(path);
    const sha256=createHash("sha256").update(bytes).digest("hex");
    const selection=JSON.parse(await readFile(join(incoming,"selected-attempt.json"),"utf8"));
    const collection=JSON.parse(bytes);
    if (![1,2].includes(selection?.attempt) || !Array.isArray(collection?.pages) || !collection.pages.length
        || selection.pages!==collection.pages.length || selection.sha256!==sha256)
        throw new CommandError("The selected attempt and staged collection do not match.");
    const reviewFor = revision => createHash("sha256").update(JSON.stringify([sha256,revision])).digest("hex");
    const revision=flags.get("--expected-revision");
    if ((revision===undefined && flags.has("--review")) || (revision!==undefined && flags.get("--review")!==reviewFor(revision)))
        throw new CommandError("Use the review token from the preview for this exact collection and revision.");
    const key = (await readFile(join(workerData,"pairing-key.txt"),"utf8")).trim();
    if (!key) throw new CommandError("Worker pairing unavailable.");
    async function request(path, body) {
        const response = await fetch(new URL(path, url),{
            method: body ? "POST" : "GET", redirect:"error", signal:AbortSignal.timeout(60000),
            headers:{"x-familyhub-key":key,...(body?{"content-type":"application/json"}:{})},
            ...(body ? {body:JSON.stringify(body)} : {}),
        });
        if (!response.ok) throw new CommandError("Paired worker request rejected (HTTP "+response.status+").");
        return response.json();
    }
    const result = await handoffFinanceTransactions(collection,{
        health:()=>request("/health"), read:()=>request("/finances"), post:body=>request("/finances/import",body),
    },revision);
    process.stdout.write(JSON.stringify({...result,...(result.stage==="preview"?{review:reviewFor(result.revision)}:{})})+"\n");
}
main(process.argv.slice(2)).catch(error=>{
    const messages = new Set(["Transaction preview could not be verified.",
        "Transaction persistence could not be verified. Read the register before retrying.",
        "The reviewed revision has changed. Preview the current register.",
        "The paired worker does not support native transaction refresh."]);
    const message=error instanceof CommandError || messages.has(error?.message) ? error.message : "Staged finance refresh failed. Inspect the private cycle and paired worker.";
    process.stderr.write(message+"\n");
    process.exitCode=1;
});
