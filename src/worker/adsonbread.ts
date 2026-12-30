import { z } from 'zod';
import { AppError, calculate, documentSchema, type InvoiceDocument } from '../shared/model';
import { canonical } from './http';
import { validateBranding } from './store';

const method = z.union([
  z.strictObject({ kind: z.enum(['card', 'bank_account']), last4: z.string().regex(/^\d{4}$/) }),
  z.strictObject({ kind: z.literal('other'), label: z.enum(['Link', 'PayPal', 'Cash App Pay', 'Amazon Pay', 'Klarna', 'Affirm', 'Afterpay / Clearpay', 'Alipay', 'WeChat Pay', 'Revolut Pay', 'Customer balance', 'Pay by Bank']) }),
]);
const metadata = z.strictObject({
  sourceId: z.string().regex(/^[\w-]{1,200}$/),
  paymentReference: z.string().regex(/^[\w-]{1,200}$/),
  version: z.number().int().positive(),
  receipt: method.nullable(),
});
export const syncSchema = metadata.extend({ invoice: documentSchema });
type Link = z.infer<typeof metadata>;
type LinkedRow = { id: string; revision: number; document: string; adsonbread: string };
const conflict = () => new AppError(409, 'sync_conflict', 'The payment, number or published version conflicts with an existing invoice.');

export function receiptDocument(invoice: InvoiceDocument, encoded: string): InvoiceDocument {
  const { receipt, paymentReference } = metadata.parse(JSON.parse(encoded));
  if (!receipt) throw new AppError(409, 'receipt_pending', 'The AdsOnBread receipt is still pending.');
  const label = receipt.kind === 'other' ? receipt.label
    : (receipt.kind === 'card' ? 'Card' : 'Bank account') + ' ending in ' + receipt.last4;
  return {
    ...invoice, invoiceNumber: 'R-' + invoice.invoiceNumber,
    notes: ['Payment method: ' + label, 'Invoice number: ' + invoice.invoiceNumber, 'Payment reference: ' + paymentReference].join('\n'),
    branding: { ...invoice.branding, showNotes: true, labels: {
      ...invoice.branding.labels, title: 'RECEIPT', billTo: 'PAID BY', invoiceNumber: 'Receipt number', date: 'Payment Date', notes: 'Payment Details',
    } },
  };
}

// The sender supplies a complete publication, without inheriting mutable UI defaults
// or invoking the number allocator. Every write is one atomic, conditional statement.
export async function syncAdsOnBread(db: D1Database, value: unknown) {
  const { invoice, ...link } = syncSchema.parse(value);
  const number = invoice.invoiceNumber;
  if (!number.trim() || !invoice.billTo.name || !invoice.business.name || invoice.currency !== 'USD' || invoice.branding.logoAssetId) {
    throw new AppError(422, 'invalid_publication', 'Provide a complete AdsOnBread invoice with an explicit number.');
  }
  await validateBranding(db, invoice.branding);
  let totals;
  try { totals = calculate(invoice); }
  catch { throw new AppError(422, 'invalid_amount', 'Invalid invoice totals.'); }
  if (!totals.amountPaid || totals.balanceDue) throw new AppError(422, 'payment_required', 'The invoice must be fully paid.');

  // Retry after concurrent inserts or a correction that landed after our read.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await db.prepare(`SELECT id, revision, document, adsonbread FROM invoices
      WHERE business_id='default' AND adsonbread IS NOT NULL AND json_extract(adsonbread,'$.sourceId')=?`)
      .bind(link.sourceId).first<LinkedRow>();
    const id = row?.id ?? crypto.randomUUID();
    const current: Link | undefined = row && JSON.parse(row.adsonbread);
    const result = (changed: boolean) => ({ id, number, version: link.version, receiptNumber: link.receipt ? 'R-' + number : null, changed });
    if (row && current) {
      const before = documentSchema.parse(JSON.parse(row.document));
      if (link.version < current.version || current.paymentReference !== link.paymentReference ||
          before.invoiceNumber !== number || before.date !== invoice.date || before.currency !== invoice.currency ||
          calculate(before).total !== totals.total ||
          (current.receipt && link.receipt && canonical(current.receipt) !== canonical(link.receipt))) throw conflict();
      // A delayed invoice-only delivery must never clear a verified payment method.
      link.receipt ??= current.receipt;
      if (current.version === link.version) {
        if (canonical(invoice) !== canonical(before)) throw conflict();
        if (current.receipt || !link.receipt) return result(false);
      }
    }
    const paymentMethod = link.receipt && link.receipt.kind !== 'other'
      ? { type: link.receipt.kind === 'card' ? 'card' : 'bank', last4: link.receipt.last4 } : undefined;
    const data = [JSON.stringify(invoice), JSON.stringify({ ...totals, paymentMethod }), totals.amountPaid, JSON.stringify(link)] as const;
    try {
      if (row) {
        const update = await db.prepare(`UPDATE invoices SET document=?, totals=?, amount_paid=?, adsonbread=?,
          revision=revision+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id=? AND business_id='default' AND revision=? AND state='issued' AND archived_at IS NULL`)
          .bind(...data, id, row.revision).run();
        if (!update.meta.changes) continue;
      } else {
        // Also protect historical manual imports, including archived records and unnumbered drafts.
        const insert = await db.prepare(`INSERT INTO invoices
          (id,business_id,state,number,document,totals,amount_paid,adsonbread)
          SELECT ?, 'default', 'issued', ?, ?, ?, ?, ? WHERE NOT EXISTS (
            SELECT 1 FROM invoices WHERE business_id='default' AND adsonbread IS NULL AND
            (number=? OR json_extract(document,'$.invoiceNumber')=? OR
             instr(char(10)||json_extract(document,'$.notes')||char(10),char(10)||'Payment reference: '||?||char(10))>0)
          )`).bind(id, number, ...data, number, number, link.paymentReference).run();
        if (!insert.meta.changes) throw conflict();
      }
      return result(true);
    } catch (error) {
      if (!String(error).includes('UNIQUE')) throw error;
      // Another request won the race. Re-read by source ID before acknowledging.
    }
  }
  throw conflict();
}
