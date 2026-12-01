import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

function syntheticPdf() {
  const rows = ["ANA PRUEBA", "MATEO PRUEBA", "LUCIA PRUEBA", "SOFIA PRUEBA", "HECTOR PRUEBA", "INES PRUEBA"];
  const lines = [
    [36, 459, "CLAVE ESCUELA: FICT123 NOMBRE ESCUELA: Escuela Ficticia Alba"],
    [180, 435, "NOMBRE DEL DIRECTOR: TOMAS EJEMPLO"], [121, 377, "CURP"], [211, 376, "NOMBRE ALUMNO"],
    ...rows.flatMap((name, index) => {
      const y = 363 - index * 13;
      return [[44, y, String(index + 1)], [121, y, `FICT01010${index + 1}`], [211, y - 1, name], [435, y, "21/08/2025"]];
    })
  ].map(([x, y, text]) => `BT /F 10 Tf ${x} ${y} Td (${text}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1008 612] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${lines.length} >>\nstream\n${lines}\nendstream`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const xref = pdf.length;
  pdf += "xref\n0 6\n0000000000 65535 f \n" + offsets.slice(1).map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("");
  return Buffer.from(pdf + `trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF\n`);
}

const mime = { html: "text/html", js: "text/javascript", mjs: "text/javascript", css: "text/css" };
const root = new URL("../", import.meta.url);
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const type = mime[path.split(".").at(-1)];
  if (!type || !/^\/[\w./-]+$/.test(path) || path.includes("..")) { res.writeHead(404).end(); return; }
  try {
    const data = await readFile(new URL("." + path, root));
    res.writeHead(200, { "Content-Type": type }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const page = await browser.newPage();
  const outgoing = [], tables = [], external = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "document-export.canva.com") {
      return route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="280"><rect width="400" height="280" fill="#fff"/></svg>' });
    }
    if (url.hostname === "cdn.jsdelivr.net" && url.pathname.includes("supabase")) {
      return route.fulfill({ contentType: "text/javascript", body: `export const createClient = () => ({
        auth: { getSession: async () => ({data:{session:{access_token:"fictitious",user:{id:"fake"}}}}) },
        from: (table) => {
          window.__tables.push(table);
          const filters = {};
          const q = {select:()=>q, eq:(field,value)=>(filters[field]=value,q), or:(expression)=>(filters.kinderOr=expression.includes("school_level.eq.KINDER"),q), order:()=>q, maybeSingle:()=>q,
            then:(resolve)=>resolve({data:table==="staff_roles"?{role:window.__role}:
              table==="school_profiles"?[{client_id:"school",school_name:"Escuela Ficticia Alba",clients:{is_active:true}}]:
              table==="jobs"?[{title:"Graduación de prueba",school_groups:[{id:"A",group_name:"3 A",teacher_name:"Luz Ficticia"},{id:"B",group_name:"3 B",teacher_name:null}]}]:
              table==="diploma_templates"?[
                {id:"fictitious",name:"Diseño ficticio",school_level:"KINDER",is_active:true,file_name:"sample.pdf",canva_url:"https://www.canva.com/design/DAHcaEGs-Bs/edit"},
                {id:"fictitious-2",name:"Diseño ficticio 2",school_level:"KINDER",is_active:true,file_name:"sample-2.pdf",canva_url:"https://www.canva.com/design/DAAlternative/edit"}
              ].filter((row)=> (!filters.is_active || row.is_active) && (!filters.school_level || row.school_level === filters.school_level) && (!filters.kinderOr || row.school_level === "KINDER" || row.school_level === null)):[]})};
          return q;
        }
      });`, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
    if (url.pathname === "/diploma-canva.php") {
      const data = route.request().postDataJSON();
      outgoing.push(data);
      if (data.action === "export_pdf") return route.fulfill({ contentType: "application/pdf", body: syntheticPdf() });
      const result = data.action === "status" ? { connected: true }
        : data.action === "connect" ? { url: "https://www.canva.com/api/oauth/authorize?state=fictitious" }
        : data.action === "autofill_catalog" ? { designs: (data.design_ids || []).map((id) => ({ requested_id: id, design_id: id })) }
        : data.action === "designs" ? { items: [
          { id: "DAHcaEGs-Bs", title: "Diseño ficticio", thumbnail_url: "https://document-export.canva.com/fake.png" },
          { id: "DAAlternative", title: "Diseño alternativo", thumbnail_url: "https://document-export.canva.com/alternate.png" }
        ], continuation: null }
          : data.action === "poll" ? { state: "done", url: "https://www.canva.com/design/DAFictitious/edit", filed: true }
            : data.action === "export_poll" ? { state: "done", files: 1 }
            : { ready: true };
      return route.fulfill({ json: result });
    }
    return route.continue();
  });
  await page.addInitScript(() => { window.__tables = []; window.__role = localStorage.getItem("testRole") || "owner"; });
  await page.goto(origin + "/diplomas.html");
  await page.locator("#rosterDrop").waitFor();
  const file = { name: "ficticio.pdf", mimeType: "application/pdf", buffer: syntheticPdf() };
  await page.locator("#rosterFile").setInputFiles(file);
  await page.locator("#rosterRows tr").nth(5).waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("Alumno de la fila 1").inputValue(), "Ana Prueba");
  assert.equal(await page.locator("#rosterSchool").inputValue(), "Escuela Ficticia Alba");
  assert.equal(await page.locator("#rosterRows tr:visible").count(), 5);
  assert.deepEqual(await page.locator("#rosterRows tr:visible input.input").evaluateAll((inputs) => inputs.map((input) => input.value)),
    ["Héctor Prueba", "Mateo Prueba", "Lucía Prueba", "Sofía Prueba", "Inés Prueba"]);
  assert.match(await page.locator("#rosterVisibleStatus").innerText(), /Se muestran 5 de 6; 5 incluidos/);
  assert.equal(outgoing.some(({ action }) => ["prepare", "create"].includes(action)), false, "PDF selection must not send student data");
  assert.ok(outgoing.some(({ action, school_level }) => action === "autofill_catalog" && school_level === "KINDER"));
  assert.deepEqual(external, [], "PDF.js uses only the self-hosted files");
  await page.locator(".roster-design-card").first().waitFor();
  const cards = await page.locator(".roster-design-card").count();
  assert.equal(cards, 2);
  await page.locator("#rosterSchoolLevel").selectOption("PRIMARY");
  await page.getByText("No hay plantillas Autofill aprobadas registradas para Primaria. Agrégalas al catálogo con el nivel correcto.").waitFor();
  assert.equal(await page.locator(".roster-design-card").count(), 0);
  await page.locator("#rosterSchoolLevel").selectOption("KINDER");
  await page.locator(".roster-design-card").first().waitFor();
  assert.equal(await page.locator(".roster-design-card").count(), 2);
  const connectButton = page.locator(".roster-design-header #rosterConnect");
  assert.equal(await connectButton.isVisible(), true);
  if (await connectButton.isEnabled()) {
    await connectButton.click();
    await page.getByRole("link", { name: "Autorizar en Canva" }).waitFor();
    assert.equal(outgoing.some(({ action }) => action === "connect"), true);
  } else {
    assert.equal(await connectButton.innerText(), "Canva conectado");
  }
  await page.locator(".roster-design-card").first().click();
  assert.equal(await page.locator("#rosterDesign").inputValue(), "DAHcaEGs-Bs");
  const editTemplate = page.getByRole("link", { name: "Editar plantilla en Canva" });
  assert.equal(await editTemplate.getAttribute("href"), "https://www.canva.com/design/DAHcaEGs-Bs/edit");
  assert.equal(await page.locator(".roster-design-card:visible").count(), 1);
  assert.equal(await page.locator("#rosterDesignSearch").isVisible(), false);
  await page.getByRole("button", { name: "Cambiar diseño" }).click();
  assert.equal(await page.locator(".roster-design-card:visible").count(), 2);
  await page.locator(".roster-design-card").last().click();
  assert.equal(await page.locator("#rosterDesign").inputValue(), "DAAlternative");
  assert.equal(await editTemplate.getAttribute("href"), "https://www.canva.com/design/DAAlternative/edit");
  const selectAll = page.locator("#rosterSelectAll");
  await selectAll.click();
  assert.equal(await page.locator("#rosterRows input:checked").count(), 0);
  await selectAll.click();
  assert.equal(await page.locator("#rosterRows input:checked").count(), 6);
  assert.equal(await page.locator("#rosterRows tr:visible").count(), 5);
  await selectAll.click();
  await page.locator("#rosterVisibleCount").selectOption("all");
  assert.equal(await page.locator("#rosterRows tr:visible").count(), 6);
  await page.getByLabel("Incluir fila 1").check();
  await page.getByLabel("Incluir fila 2").check();
  const ana = page.getByLabel("Alumno de la fila 1");
  await ana.fill("Ana Prueba Nombre Más Largo");
  await ana.press("Tab");
  assert.equal(await page.locator("#rosterRows tr").first().locator("input.input").inputValue(), "Ana Prueba Nombre Más Largo");
  assert.equal(await page.getByLabel("Incluir fila 1").isChecked(), true);
  await page.getByRole("button", { name: "Buscar en grupos registrados" }).click();
  await page.locator("#rosterGroup").selectOption("A");
  assert.equal(await page.locator("#rosterTeacher").inputValue(), "Luz Ficticia");
  await page.locator("#rosterGroup").selectOption("B");
  assert.equal(await page.locator("#rosterTeacher").inputValue(), "");
  await page.locator("#rosterTeacher").fill("Elena Prueba");
  await page.getByRole("button", { name: "ANA PRUEBA", exact: true }).click();
  await page.locator("#rosterConfirmed").check();
  await page.locator("#rosterGenerate").click();
  await page.waitForFunction(() => document.querySelectorAll("#rosterRows a").length === 2);
  assert.deepEqual(outgoing.filter(({ action }) => ["prepare", "create", "poll"].includes(action)).map(({ action }) => action), ["prepare", "create", "poll", "create", "poll"]);
  assert.ok(outgoing.filter(({ action }) => ["prepare", "create"].includes(action)).every(({ design }) => design === "DAAlternative"));
  assert.ok(outgoing.filter(({ action }) => ["prepare", "create"].includes(action)).every(({ school_level }) => school_level === "KINDER"));
  assert.deepEqual(outgoing.filter(({ action }) => action === "create").map(({ fields }) => fields), [
    { alumno: "Mateo Prueba", escuela: "Escuela Ficticia Alba", director: "Tomás Ejemplo", maestro: "Elena Prueba" },
    { alumno: "ANA PRUEBA", escuela: "Escuela Ficticia Alba", director: "Tomás Ejemplo", maestro: "Elena Prueba" }
  ]);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar PDF para imprimir" }).click();
  const pdf = await downloaded;
  assert.equal(pdf.suggestedFilename(), "diplomas.pdf");
  const bytes = [...await readFile(await pdf.path())];
  assert.equal(await page.evaluate(async (bytes) => {
    const { getDocument, GlobalWorkerOptions } = await import("/js/vendor/pdfjs/pdf.min.mjs");
    GlobalWorkerOptions.workerSrc = "/js/vendor/pdfjs/pdf.worker.min.mjs";
    const task = getDocument({ data: new Uint8Array(bytes), useWasm: false });
    try { return (await task.promise).numPages; } finally { await task.destroy(); }
  }, bytes), 2);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  tables.push(...await page.evaluate(() => window.__tables));
  assert.ok(tables.includes("staff_roles") && tables.includes("diploma_templates") && tables.includes("school_profiles") && tables.includes("jobs"));
  await page.evaluate(() => localStorage.setItem("testRole", "assistant"));
  await page.goto(origin + "/diplomas.html");
  await page.locator("#rosterDrop").waitFor();
  await page.locator("#rosterFile").setInputFiles(file);
  await page.locator("#rosterRows tr").nth(5).waitFor({ state: "attached" });
  assert.equal(await page.locator("#rosterGenerate").isVisible(), false);
  assert.equal(await page.locator("#newDiplomaBtn").isVisible(), false);
  assert.deepEqual(errors, []);
  console.log("OK: PDF local, revisión, dos diplomas simulados, PDF combinado y permisos.");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
