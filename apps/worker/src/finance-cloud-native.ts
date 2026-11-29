/** CSV interpretation is explicit; original bytes remain the authoritative lossless artifact. */
type NativeRow = Record<string, any>;
const requiredColumns = ['item_id', 'account_id', 'transaction_id', 'date', 'amount', 'iso_currency_code', 'pending'];
const fail = (): never => { throw Error('Native finance export is invalid or unsupported.'); };

function records(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const result: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, afterQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; afterQuote = true; }
      } else cell += c;
      continue;
    }
    if (afterQuote && !['\r', '\n', ','].includes(c)) fail();
    if (c === '"') {
      if (cell || afterQuote) fail();
      quoted = true;
    } else if (c === ',') {
      row.push(cell); cell = ''; afterQuote = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); result.push(row); row = []; cell = ''; afterQuote = false;
      if (result.length > 30001) fail();
    } else cell += c;
  }
  if (quoted) fail();
  if (cell || row.length || afterQuote) { row.push(cell); result.push(row); }
  return result;
}

function typedRow(fields: NativeRow): NativeRow {
  if (!requiredColumns.every(k => typeof fields[k] === 'string' && fields[k])) fail();
  const row = { ...fields };
  for (const k of ['amount', 'normalized_amount']) {
    if (row[k] === undefined) continue;
    if (row[k] === '') delete row[k];
    else {
      if (!/^-?\d+(?:\.\d+)?$/.test(row[k])) fail();
      row[k] = Number(row[k]);
      if (!Number.isFinite(row[k])) fail();
    }
  }
  if (!['true', 'false'].includes(row.pending.toLowerCase())) fail();
  row.pending = row.pending.toLowerCase() === 'true';
  if (row.pending_transaction_id === '') row.pending_transaction_id = null;
  const category: NativeRow = {};
  for (const k of ['primary', 'detailed', 'confidence_level']) {
    const column = 'personal_finance_category_' + k;
    if (Object.hasOwn(row, column)) category[k] = row[column] || null;
  }
  if (Object.keys(category).length) row.personal_finance_category = category;
  return row;
}

function readCsv(text: string, isolateRows: boolean) {
  const contents = records(text);
  const header = contents.shift();
  if (!header?.length || header.some(h => !h) || new Set(header).size !== header.length || contents.length > 30000)
    return fail();
  if (isolateRows && !requiredColumns.every(k => header.includes(k))) return fail();
  return contents.map(cells => {
    const fields = Object.fromEntries(header.map((key, i) => [key, cells[i]]));
    try {
      if (cells.length !== header.length) fail();
      return { row: typedRow(fields), valid: true };
    } catch {
      if (!isolateRows) return fail();
      // Retain the identity of a malformed record so its other occurrences can be quarantined.
      return { row: fields, valid: false };
    }
  });
}

export function parseNativeFinanceCsv(text: string): NativeRow[] {
  return readCsv(text, false).map(item => item.row);
}

/** A broken quote/header invalidates the file; a malformed, delimited record is isolated. */
export function readNativeTransactionCsv(text: string): { row: NativeRow; valid: boolean }[] {
  return readCsv(text, true);
}
