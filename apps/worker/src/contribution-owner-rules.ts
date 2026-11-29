import { open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { contributionTransferReference } from "./contribution-inference.js";

const planKinds = { REER: "rrsp", REEE: "resp", CELI: "tfsa" } as const;
const requiredRules = ["REER:exact", "CELI:exact", "REER:suffix", "REEE:suffix"];
type Destination = typeof planKinds[keyof typeof planKinds];
type OwnerRule = { plan: keyof typeof planKinds; source: "owner-confirmed" } &
    ({ labelEquals: string } | { labelSuffix: string });

export type OwnerTransferRules = { version: 1; institution: string; rules: OwnerRule[] };
const fileLimit = 65_536;
const invalid = () => new Error("Private contribution rules are unavailable or invalid.");

function normalizeLabel(value: unknown): string | null {
    if (typeof value !== "string" || value.length > 512) return null;
    return value.trim().replace(/\s+/gu, " ").toUpperCase() || null;
}

export function normalizeInstitutionName(value: unknown): string | null {
    return normalizeLabel(value);
}

function hasKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseOwnerRule(rule: unknown): OwnerRule {
    if (rule === null || typeof rule !== "object") throw invalid();
    const exact = Object.hasOwn(rule, "labelEquals");
    if (!hasKeys(rule, ["source", "plan", exact ? "labelEquals" : "labelSuffix"])) throw invalid();
    if (rule.source !== "owner-confirmed" || typeof rule.plan !== "string" || !Object.hasOwn(planKinds, rule.plan)) {
        throw invalid();
    }
    const plan = rule.plan as keyof typeof planKinds;
    if (exact) {
        const labelEquals = normalizeLabel(rule.labelEquals);
        if (!labelEquals || labelEquals !== rule.labelEquals) throw invalid();
        return { source: "owner-confirmed", plan, labelEquals };
    }
    if (typeof rule.labelSuffix !== "string" || !/^[A-Z0-9]{4,32}$/.test(rule.labelSuffix)) throw invalid();
    return { source: "owner-confirmed", plan, labelSuffix: rule.labelSuffix };
}

/** Owner-reviewed local configuration. A malformed file must never be used as an empty policy. */
export async function readOwnerTransferRules(directory: string): Promise<OwnerTransferRules | null> {
    let file;
    try {
        const root = await realpath(directory);
        const path = join(root, "finance", "plaid-td-transfer-rules.json");
        if (await realpath(path) !== path) throw invalid();
        file = await open(path, "r");
        const stat = await file.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > fileLimit) throw invalid();
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
            const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
            if (!bytesRead) break;
            size += bytesRead;
        }
        if (size !== stat.size) throw invalid();
        const value: unknown = JSON.parse(bytes.toString("utf8", 0, size));
        if (!hasKeys(value, ["version", "institution", "rules"]) || value.version !== 1 ||
            !Array.isArray(value.rules) || value.rules.length !== requiredRules.length) throw invalid();
        const institution = normalizeInstitutionName(value.institution);
        if (!institution) throw invalid();
        const rules = value.rules.map(parseOwnerRule);
        const remaining = new Set(requiredRules);
        const selectors = new Set<string>();
        for (const rule of rules) {
            const exact = "labelEquals" in rule;
            const selector = exact ? rule.labelEquals : rule.labelSuffix;
            if (!remaining.delete(rule.plan + (exact ? ":exact" : ":suffix")) || selectors.has(selector)) throw invalid();
            selectors.add(selector);
        }
        return { version: 1, institution, rules };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw invalid();
    } finally {
        await file?.close();
    }
}

export function ownerRuleDestination(rules: OwnerTransferRules, label: unknown): Destination | "ambiguous" | null {
    const normalized = normalizeLabel(label);
    if (!normalized) return null;
    const destinationReference = contributionTransferReference(normalized);
    let destination: Destination | null = null;
    for (const rule of rules.rules) {
        const matches = "labelEquals" in rule ? normalized === rule.labelEquals :
            destinationReference?.endsWith(rule.labelSuffix);
        if (matches) {
            if (destination !== null) return "ambiguous";
            destination = planKinds[rule.plan];
        }
    }
    return destination;
}
