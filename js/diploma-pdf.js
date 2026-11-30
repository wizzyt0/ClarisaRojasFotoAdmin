import { extractRoster, MAX_PDF_BYTES } from "./diploma-roster.js";

export async function readDiplomaRoster(file) {
  if (!file || !/\.pdf$/i.test(file.name) || !file.size || file.size > MAX_PDF_BYTES) {
    throw new Error("Selecciona un PDF de hasta 20 MB.");
  }
  const { getDocument, GlobalWorkerOptions } = await import("./vendor/pdfjs/pdf.min.mjs");
  GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  const data = new Uint8Array(await file.arrayBuffer());
  const task = getDocument({ data, useWasm: false, isEvalSupported: false, stopAtErrors: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > 30) throw new Error("El PDF tiene más de 30 páginas.");
    const pages = [];
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      pages.push((await page.getTextContent({ disableNormalization: true })).items);
    }
    return extractRoster(pages);
  } finally {
    await task.destroy().catch(() => {});
  }
}
