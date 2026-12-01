import { requireAuth } from "./auth.js?v=20261130-or-filter-fix";
import { supabase } from "./supabase.js?v=20261130-or-filter-fix";
import { deleteDiplomaTemplate, getCatalogFileUrl, getDiplomaTemplates, getFolderTemplates, updateDiplomaTemplate, uploadDiplomaTemplate, uploadFolderTemplate } from "./catalog.js?v=20261201-catalog-filter";
import { getAuthorizedR2ObjectUrl } from "./r2-files.js?v=20261130-or-filter-fix";
import { bindFileDropzone, escapeHtml, showToast } from "./utils.js";
import { formatDateTime } from "./formatters.js";

const currentUser = await requireAuth(["owner", "assistant"]);
const canManage = currentUser?.staffRole === "owner";
const isFolders = document.body.dataset.catalog === "folders";
const catalogTable = isFolders ? "folder_templates" : "diploma_templates";
document.querySelector("#newDiplomaBtn").classList.toggle("hidden", !canManage || !isFolders);
document.querySelector("#newDiplomaBtn").hidden = !canManage || !isFolders;
if (currentUser && !isFolders) {
  const { initDiplomaWorkflow } = await import("./diploma-workflow.js?v=20261201-canva-gallery");
  initDiplomaWorkflow({ canGenerate: canManage });
}

let templates = [];
let autofillTemplates = [];
let catalogFilterMessage = "";
let autofillRefreshSequence = 0;
let editingCanvaId = null;
const modal = document.querySelector("#diplomaModal");
const form = document.querySelector("#diplomaForm");
let droppedDesignFile = null;
const schoolLevelLabel = (value) => ({ KINDER: "Preescolar / Kinder", PRIMARY: "Primaria", SECONDARY: "Secundaria" }[value] || "Sin nivel");
const templateLevel = (template, table = catalogTable) => template.school_level || (table === "diploma_templates" ? "KINDER" : "");
const safeCanvaUrl = (value) => {
  try {
    const rawUrl = String(value || "").trim();
    if (!rawUrl) return "";
    const url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
};
const canvaDesignId = (value) => safeCanvaUrl(value).match(/\/design\/(DA[A-Za-z0-9_-]{6,50})(?:\/|$)/)?.[1] || "";

if (canManage) bindFileDropzone(document.querySelector("#catalogDesignDropzone"), form.file, async (files) => {
  droppedDesignFile = files[0] || null;
  if (!droppedDesignFile) return;
  try {
    const transfer = new DataTransfer();
    transfer.items.add(droppedDesignFile);
    form.file.files = transfer.files;
  } catch {
    // Keep the dropped File in memory for browsers without writable FileList support.
  }
  document.querySelector("#catalogDesignFileName").textContent = droppedDesignFile.name;
});

function render() {
  const rows = isFolders ? templates : autofillTemplates;
  document.querySelector("#diplomaTemplates").innerHTML = `
    <section class="catalog-section">${!isFolders && !rows.length ? `<div class="empty-state">${escapeHtml(catalogFilterMessage || "No hay diseños de diploma con Autofill disponibles.")}</div>` : renderCatalogGroup(rows, catalogTable)}</section>
  `;
  hydrateThumbs();
}

async function refreshAutofillTemplates() {
  if (isFolders) return;
  const sequence = ++autofillRefreshSequence;
  const linked = templates.filter((template) => template.is_active).map((template) => ({ template, schoolLevel: templateLevel(template), id: canvaDesignId(template.canva_url) })).filter(({ id }) => id);
  autofillTemplates = [];
  catalogFilterMessage = "Verificando plantillas compatibles con Autofill…";
  render();
  if (!linked.length) {
    catalogFilterMessage = "Agrega el diseño a Plantillas de diplomas en Canva con los cuatro campos y vincúlalo al subirlo al catálogo.";
    render();
    return;
  }
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) throw new Error("Vuelve a iniciar sesión en Clarisa Rojas.");
    const results = await Promise.all([...new Set(linked.map(({ schoolLevel }) => schoolLevel))].map(async (schoolLevel) => {
      if (!["KINDER", "PRIMARY"].includes(schoolLevel)) return [];
      const response = await fetch("./diploma-canva.php", {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "autofill_catalog", school_level: schoolLevel, design_ids: [...new Set(linked.filter((entry) => entry.schoolLevel === schoolLevel).map(({ id }) => id))] })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message || "No se pudieron validar las plantillas de Autofill.");
      return result.designs || [];
    }));
    if (sequence !== autofillRefreshSequence) return;
    const canonicalByRequested = new Map(results.flat().map((entry) => [entry.requested_id, entry.design_id]));
    const seen = new Set();
    autofillTemplates = linked.flatMap(({ template, schoolLevel, id }) => {
      const canonicalId = canonicalByRequested.get(id);
      if (!canonicalId) return [];
      const uniqueKey = `${canonicalId}:${schoolLevel}`;
      if (seen.has(uniqueKey)) return [];
      seen.add(uniqueKey);
      return [{ ...template, school_level: schoolLevel, autofill_canva_url: `https://www.canva.com/design/${canonicalId}/edit` }];
    });
    if (!autofillTemplates.length) catalogFilterMessage = "No hay diseños aprobados en Canva con los cuatro campos de Autofill: Alumno, Escuela, Director y Maestro.";
  } catch (error) {
    if (sequence !== autofillRefreshSequence) return;
    catalogFilterMessage = error.message || "No se pudieron validar las plantillas de Autofill.";
  }
  render();
}

document.addEventListener("diploma-autofill-scan", refreshAutofillTemplates);

function renderCatalogGroup(rows, table) {
  return `
    ${renderSection("Preescolar / Kinder", "KINDER", rows, table)}
    ${renderSection("Primaria", "PRIMARY", rows, table)}
    ${renderSection("Secundaria", "SECONDARY", rows, table)}
    ${renderSection("Sin nivel asignado", "", rows, table)}
  `;
}

function renderSection(title, schoolLevel, sourceRows, table) {
  const rows = schoolLevel ? sourceRows.filter((template) => templateLevel(template, table) === schoolLevel) : sourceRows.filter((template) => !["KINDER", "PRIMARY", "SECONDARY"].includes(templateLevel(template, table)));
  return `<section class="catalog-subsection"><div class="page-header"><h3>${title}</h3><span class="badge">${rows.length}</span></div>${rows.length ? `<div class="catalog-grid">${rows.map((template) => renderTemplateCard(template, table)).join("")}</div>` : `<div class="empty-state">No hay diseños en esta sección.</div>`}</section>`;
}

function renderTemplateCard(template, table) {
  const isPdf = template.content_type === "application/pdf" || /\.pdf$/i.test(template.file_name || "");
  const preview = `<button class="catalog-preview-large design-catalog-preview" data-open-catalog-file="${table}:${template.id}" type="button" aria-label="Ver ${escapeHtml(template.name)}"><span role="status"${isPdf ? "" : ` data-catalog-thumb="${table}:${template.id}"`}>${isPdf ? "PDF" : "Cargando…"}</span></button>`;
  if (!canManage) {
    return `<article class="catalog-card diploma-catalog-card"><h3>${escapeHtml(template.name)}</h3><p class="muted">${schoolLevelLabel(templateLevel(template, table))}</p>${preview}</article>`;
  }
  const canvaUrl = safeCanvaUrl(template.autofill_canva_url || template.canva_url);
  if (table === "diploma_templates") {
    const isEditingCanva = editingCanvaId === template.id;
    const canvaAction = isEditingCanva
      ? `<input class="input" type="url" data-canva-url="${template.id}" value="${escapeHtml(template.canva_url || "")}" placeholder="https://www.canva.com/design/..." required><button class="btn" type="button" data-save-canva="${template.id}">Guardar link</button><button class="btn" type="button" data-cancel-canva="${template.id}">Cancelar</button>`
      : canvaUrl
        ? `<a class="btn btn-secondary" href="${escapeHtml(canvaUrl)}" target="_blank" rel="noopener">Abrir Canva</a><button class="btn" type="button" data-edit-canva="${template.id}">Editar link</button>`
        : `<input class="input" type="url" data-canva-url="${template.id}" placeholder="https://www.canva.com/design/..." required><button class="btn" type="button" data-save-canva="${template.id}">Guardar link</button>`;
    return `<article class="catalog-card diploma-catalog-card"><h3>${escapeHtml(template.name)}</h3>${preview}<div class="actions">${canvaAction}<button class="btn btn-danger" data-delete-template="${template.id}" data-table="${table}">Eliminar</button></div></article>`;
  }
  const deleteButton = `<button class="btn btn-danger" data-delete-template="${template.id}" data-table="${table}">Eliminar</button>`;
    return `<article class="catalog-card"><div class="catalog-card-header"><div><h3>${escapeHtml(template.name)}</h3><p class="muted">${schoolLevelLabel(templateLevel(template, table))} · ${escapeHtml(template.file_name)} · ${formatDateTime(template.created_at)}</p></div><span class="badge">${template.is_active ? "Activo" : "Inactivo"}</span></div>${preview}<div class="actions"><button class="btn" data-open-catalog-file="${table}:${template.id}">Abrir</button><button class="btn" data-set-level="${template.id}" data-table="${table}" data-level="KINDER">Mover a preescolar</button><button class="btn" data-set-level="${template.id}" data-table="${table}" data-level="PRIMARY">Mover a primaria</button><button class="btn ${template.is_active ? "btn-danger" : ""}" data-toggle-template="${template.id}" data-table="${table}" data-active="${template.is_active ? "false" : "true"}">${template.is_active ? "Desactivar" : "Activar"}</button>${deleteButton}</div></article>`;
}

const pendingThumbs = new Map();
const thumbObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries, observer) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    if (target.isConnected) loadThumb(target);
  }
}, { rootMargin: "160px" }) : null;

function hydrateThumbs() {
  thumbObserver?.disconnect();
  document.querySelectorAll("[data-catalog-thumb]").forEach((thumb) => {
    if (thumbObserver) thumbObserver.observe(thumb);
    else loadThumb(thumb);
  });
}

async function loadThumb(thumb) {
  const key = thumb.dataset.catalogThumb;
  const [table, fileId] = key.split(":");
  if (!pendingThumbs.has(key)) {
    pendingThumbs.set(key, getAuthorizedR2ObjectUrl(`/admin/catalog-thumbnail/${table}/${encodeURIComponent(fileId)}`)
      .finally(() => pendingThumbs.delete(key)));
  }
  try {
    const image = new Image();
    image.alt = "";
    image.src = await pendingThumbs.get(key);
    await image.decode();
    thumb.parentElement.style.setProperty("--design-preview-ratio", `${image.naturalWidth} / ${image.naturalHeight}`);
    thumb.replaceChildren(image);
  } catch {
    thumb.textContent = "No cargó";
    thumb.dataset.failed = "";
  }
}

let previewRequest = 0;
async function openDesign(table, fileId) {
  const dialog = document.querySelector("#designPreviewDialog");
  const body = document.querySelector("#designPreviewBody");
  const request = ++previewRequest;
  const template = templates.find((item) => item.id === fileId);
  const isPdf = template?.content_type === "application/pdf" || /\.pdf$/i.test(template?.file_name || "");
  body.textContent = "Cargando original…";
  dialog.showModal();
  try {
    const url = await getCatalogFileUrl(table, fileId);
    const content = isPdf ? document.createElement("a") : new Image();
    if (isPdf) {
      content.textContent = "Ver PDF original";
      content.className = "btn";
      content.href = url;
      content.target = "_blank";
      content.rel = "noopener";
    } else {
      content.alt = template?.name || "Diseño";
      content.src = url;
      await content.decode();
    }
    if (dialog.open && request === previewRequest) body.replaceChildren(content);
  } catch {
    if (dialog.open && request === previewRequest) body.textContent = "No se pudo cargar el original.";
  }
}

async function load() {
  templates = await (isFolders ? getFolderTemplates() : getDiplomaTemplates());
  if (isFolders) render();
  else {
    await refreshAutofillTemplates();
    document.dispatchEvent(new CustomEvent("diploma-designs", { detail: autofillTemplates }));
  }
}

document.addEventListener("click", async (event) => {
  if (!canManage && !event.target.closest("[data-open-catalog-file]")) return;
  const openButton = event.target.closest("[data-open-catalog-file]");
  if (event.target.dataset.editCanva) {
    editingCanvaId = event.target.dataset.editCanva;
    render();
    document.querySelector(`[data-canva-url="${editingCanvaId}"]`)?.focus();
    return;
  }
  if (event.target.dataset.cancelCanva) {
    editingCanvaId = null;
    render();
    return;
  }
  if (event.target.matches("#newDiplomaBtn")) modal.classList.remove("hidden");
  if (event.target.matches("[data-close-modal]")) modal.classList.add("hidden");
  if (openButton) {
    const [table, fileId] = openButton.dataset.openCatalogFile.split(":");
    openDesign(table, fileId);
  }
  if (event.target.dataset.toggleTemplate) {
    await updateDiplomaTemplate(event.target.dataset.toggleTemplate, { is_active: event.target.dataset.active === "true" }, event.target.dataset.table);
    showToast("Diseño actualizado.");
    await load();
  }
  if (event.target.dataset.setLevel) {
    await updateDiplomaTemplate(event.target.dataset.setLevel, { school_level: event.target.dataset.level }, event.target.dataset.table);
    showToast("Diseño movido de sección.");
    await load();
  }
  if (event.target.dataset.saveCanva) {
    const templateId = event.target.dataset.saveCanva;
    const input = document.querySelector(`[data-canva-url="${templateId}"]`);
    const canvaUrl = safeCanvaUrl(input?.value);
    if (!canvaUrl) return showToast("Pegue un link válido de Canva.", "error");
    try {
      const { error } = await supabase.from("diploma_templates").update({ canva_url: canvaUrl || null }).eq("id", templateId);
      if (error) throw error;
      editingCanvaId = null;
      showToast("Link de Canva guardado.");
      await load();
    } catch (error) {
      console.error(error);
      showToast(error.message || "No se pudo guardar el link de Canva.", "error");
    }
  }
  if (event.target.dataset.deleteTemplate) {
    const name = templates.find((item) => item.id === event.target.dataset.deleteTemplate)?.name || "este diseño";
    if (!confirm(`¿Eliminar ${name}? También se borrará su archivo de Cloudflare R2. Esta acción no se puede deshacer.`)) return;
    try {
      await deleteDiplomaTemplate(event.target.dataset.deleteTemplate, event.target.dataset.table);
      showToast("Diseño eliminado.");
      await load();
    } catch (error) {
      console.error(error);
      showToast(error.message || "No se pudo eliminar el diseño.", "error");
    }
  }
});

if (canManage) form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = form.file.files?.[0];
  const uploadFile = file || droppedDesignFile;
  if (!uploadFile) return showToast("Seleccione o arrastre un archivo.", "error");
  try {
    if (isFolders) await uploadFolderTemplate(form.name.value.trim(), form.school_level.value, uploadFile);
    else await uploadDiplomaTemplate(form.name.value.trim(), form.school_level.value, uploadFile, form.canva_url.value);
    showToast("Diseño subido al catálogo.");
    form.reset();
    droppedDesignFile = null;
    document.querySelector("#catalogDesignFileName").textContent = "";
    modal.classList.add("hidden");
    await load();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo subir el diseño.", "error");
  }
});

if (currentUser && isFolders) load().catch((error) => {
  console.error(error);
  showToast("No se pudo cargar el catálogo de diseños.", "error");
});
