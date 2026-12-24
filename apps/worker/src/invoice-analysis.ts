import { selectClaimsModel } from "./gmail-plugin-runner.js";
import { privateCodex, privateCodexBinary } from "./private-codex.js";

/** Only invoice classification and reconciliation share the invoice reader's
 * model selection. The analysis itself has no Gmail, plugin or tool access. */
export async function privateInvoiceAnalysis(prompt: string, schema: unknown, work: string): Promise<string> {
  const configured = process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL;
  if (configured === undefined) return privateCodex(prompt, schema, work);
  const model = await selectClaimsModel(privateCodexBinary(), configured, AbortSignal.timeout(60_000));
  return privateCodex(prompt, schema, work, [], model);
}
