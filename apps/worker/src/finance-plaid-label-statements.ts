import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FinanceTransaction } from "./finance-model.js";

type Candidate = { ledgerId: string; hash: string; record: number; date: string; amount: number; original: string };
type Row = Record<string, any>;
export function statementCandidate(raw: Row, saved: FinanceTransaction | undefined): Candidate | undefined {
    const ref = raw.source;
    if (!saved || raw.status !== "posted" || saved.status !== "posted" || raw.accountId !== saved.accountId ||
        raw.transactionDate !== saved.date || raw.currency !== saved.currency || raw.signedOutflowCents !== saved.outflowCents ||
        typeof raw.descriptionOriginal !== "string" || !raw.descriptionOriginal.trim() || raw.descriptionOriginal.length > 2000 ||
        typeof ref?.file !== "string" || !/\.csv$/i.test(ref.file) || typeof ref.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(ref.sha256) ||
        !Number.isSafeInteger(ref.record) || ref.record < 1 ||
        !saved.sources.some(s => s.sha256 === ref.sha256 && s.record === ref.record)) return;
    return { ledgerId: saved.id, hash: ref.sha256, record: ref.record, date: saved.date, amount: saved.outflowCents, original: raw.descriptionOriginal };
}

// This optional source is addressed by an already committed SHA, never by the path in a preparation.
// Only the TD five-column debit/credit export can corroborate a description here.
function readTdLine(line: string) {
    if (line.length > 12000) return;
    const field = /(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))(?=,|$)/gy;
    const cells: string[] = [];
    let next = 0;
    while (next < line.length) {
        const match = field.exec(line);
        if (!match || match.index !== next || !match[0].length || cells.length >= 5) return;
        cells.push(match[1] === undefined ? match[2] : match[1].replace(/""/g,'"'));
        next = field.lastIndex;
    }
    if (cells.length !== 5) return;
    const [rawDate, description, debit, credit] = cells;
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(rawDate);
    const date = us ? [us[3],us[1].padStart(2,"0"),us[2].padStart(2,"0")].join("-") : rawDate;
    function cents(value: string) {
        if (!value) return 0;
        if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(value)) return NaN;
        const [whole, fraction = ""] = value.split(".");
        return Number(whole)*100 + Number(fraction.padEnd(2,"0"));
    }
    const dr=cents(debit), cr=cents(credit);
    if (!Number.isSafeInteger(dr) || !Number.isSafeInteger(cr) || (dr > 0 && cr > 0)) return;
    return { date, description, amount: dr-cr };
}

export async function readVerifiedStatementOriginals(directory: string, observations: Candidate[]) {
    const originals = new Map<string,string>(), conflicts = new Set<string>();
    if (!observations.length) return originals;
    const parent = await realpath(directory), expected = join(parent, "plaid-label-statement-sources");
    let store: string;
    try { store = await realpath(expected); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return originals; throw e; }
    if (resolve(store) !== resolve(expected)) throw new Error("The statement evidence directory is invalid.");
    const groups = new Map<string,Candidate[]>();
    for (const row of observations) {
        const rows = groups.get(row.hash) ?? []; rows.push(row); groups.set(row.hash,rows);
    }
    let total = 0;
    for (const [hash,rows] of groups) {
        const file = join(store, hash + ".csv");
        let actual: string;
        try { actual = await realpath(file); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
        if (dirname(actual) !== store || resolve(actual) !== resolve(file)) throw new Error("Invalid statement evidence.");
        const opened = await open(actual,"r");
        let bytes: Buffer;
        try {
            const stat = await opened.stat();
            if (!stat.isFile() || stat.size > 20_000_000 || (total += stat.size) > 128_000_000) throw new Error("Statement evidence exceeds limits.");
            bytes = await opened.readFile();
            if (bytes.length !== stat.size || createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Statement integrity could not be verified.");
        } finally { await opened.close(); }
        const lines = bytes.toString("utf8").replace(/^\uFEFF/,"").split(/\r?\n/);
        // A multiline quoted record would make the physical row offset uncertain.
        if (lines.some(line=>(line.match(/"/g)?.length ?? 0)%2!==0)) continue;
        for (const row of rows) {
            const proof = readTdLine(lines[row.record-1] ?? "");
            if (!proof || proof.date !== row.date || proof.amount !== row.amount || proof.description !== row.original) continue;
            if (originals.has(row.ledgerId) && originals.get(row.ledgerId) !== row.original) conflicts.add(row.ledgerId);
            originals.set(row.ledgerId,row.original);
        }
    }
    for (const id of conflicts) originals.delete(id);
    return originals;
}
