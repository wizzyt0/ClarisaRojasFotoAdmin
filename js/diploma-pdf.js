import { extractRoster, MAX_PDF_BYTES } from "./diploma-roster.js";

async function openPdf(data) {
  const { getDocument, GlobalWorkerOptions } = await import("./vendor/pdfjs/pdf.min.mjs");
  GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  return getDocument({ data, useWasm: false, isEvalSupported: false, stopAtErrors: true });
}

export async function mergeDiplomaPdfs(files) {
  if (files.length === 1) return files[0];
  const [first, ...rest] = files;
  const task = await openPdf(first);
  try {
    const doc = await task.promise;
    const merged = await doc.extractPages([{ document: null }, ...rest.map((document) => ({ document }))]);
    if (!merged?.length) throw new Error("No se pudieron unir los diplomas en un solo PDF.");
    return merged;
  } finally {
    await task.destroy().catch(() => {});
  }
}

export async function readDiplomaRoster(file) {
  if (!file || !/\.pdf$/i.test(file.name) || !file.size || file.size > MAX_PDF_BYTES) {
    throw new Error("Selecciona un PDF de hasta 20 MB.");
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const task = await openPdf(data);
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
