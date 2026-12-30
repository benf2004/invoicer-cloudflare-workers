import type { Invoice } from "../shared/model";
import { businessHeaders } from "./api";
import { invoicePath } from "./paths";

export function canDownloadReceipt(invoice: Invoice) {
  return (
    invoice.status === "paid" &&
    invoice.totals.amountPaid > 0 &&
    (!invoice.adsOnBread || !!invoice.adsOnBread.receiptNumber)
  );
}

export async function downloadReceipt(invoice: Invoice) {
  const response = await fetch(
    invoicePath(`/api/v1/invoices/${encodeURIComponent(invoice.id)}/receipt`),
    { credentials: "same-origin", headers: businessHeaders() },
  );
  if (response.status === 401) {
    window.dispatchEvent(new Event("session-expired"));
    return;
  }
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/pdf")
  ) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(
      payload?.error?.message || "The receipt could not be downloaded.",
    );
  }
  const number = (invoice.adsOnBread?.receiptNumber || invoice.number)
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 80);
  downloadBytes(
    new Uint8Array(await response.arrayBuffer()),
    `receipt-${number || invoice.id}.pdf`,
  );
}

export function downloadBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(bytes).buffer], { type: "application/pdf" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function prepareLogo(file: File): Promise<Blob> {
  if (!["image/png", "image/jpeg"].includes(file.type))
    throw new Error("Choose a PNG or JPEG logo");
  if (file.size > 10000000)
    throw new Error("Choose an image smaller than 10 MB");
  const image = await createImageBitmap(file);
  try {
    let scale = Math.min(1, 1000 / image.width, 1000 / image.height);
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas
        .getContext("2d")!
        .drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, file.type, 0.85),
      );
      if (blob && blob.size <= 262144) return blob;
      scale *= 0.65;
    }
    throw new Error("This image could not be resized below 256 KiB");
  } finally {
    image.close();
  }
}
