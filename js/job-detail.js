import { isOwner, requireAuth } from "./auth.js?v=20261130-or-filter-fix";
import { supabase } from "./supabase.js?v=20261130-or-filter-fix";
import { APP_CONFIG } from "./config.js";
import { GALLERY_TYPES, JOB_STATUSES, SCHOOL_EVENT_PACKAGE_TYPES, getGalleryTypeLabel, getJobStatusLabel, getJobTypeLabel } from "./constants.js";
import { getCatalogFileUrl, getFolderTemplates } from "./catalog.js?v=20261201-catalog-filter";
import { createDeposit, deleteDeposit, getDepositsByJob } from "./deposits.js?v=20261130-or-filter-fix";
import { createGallery, deactivateGallery, getGalleriesByJob } from "./galleries.js?v=20261130-or-filter-fix";
import { ensureDefaultPrintItems, getPrintItemsByJob, getPrintItemStatusLabel, getPrintItemTypeLabel, updatePrintItem } from "./print-items.js?v=20261130-or-filter-fix";
import { R2_FILE_TYPES, R2_LINK_TYPES, createR2File, createR2ShareLink, deleteR2File, downloadAdminFile, getAdminFileUrl, getAuthorizedR2ObjectUrl, getR2FilesByJob, getR2ShareLinksByJob, revokeR2ShareLink, uploadR2File } from "./r2-files.js?v=20261130-or-filter-fix";
import { createSchoolGroup, deleteSchoolGroup, getSchoolGroupsByJob, updateSchoolGroup } from "./school-groups.js?v=20261130-or-filter-fix";
import { buildWhatsAppUrl, generateAndLogWhatsAppMessage } from "./whatsapp.js?v=20261130-or-filter-fix";
import { calculateTotals, copyToClipboard, escapeHtml, formToObject, generateToken, getTokenExpirationDate, getQueryParam, openInNewTab, showToast, today } from "./utils.js";
import { formatDate, formatDateTime, formatMoney } from "./formatters.js";
import { ASSIGNMENT_STATUSES, getAssignmentsByPrintItems, getEditors, saveAssignment } from "./work-assignments.js?v=20261130-or-filter-fix";
import { packageMatchesSchool } from "./package-levels.js";
import { mountJobActivity } from "./job-activity.js?v=20261130-or-filter-fix";

const currentUser = await requireAuth();
const canManageAssignments = isOwner(currentUser);
const isReadOnlyAssistant = currentUser?.staffRole === "assistant";

const jobId = getQueryParam("id");
let job;
let galleries = [];
let deposits = [];
let r2Files = [];
let r2ShareLinks = [];
let printItems = [];
let schoolGroups = [];
let packages = [];
let diplomaTemplates = [];
let folderTemplates = [];
let assignments = [];
let editors = [];
let diplomaCanvaLinks = new Map();
let selectedCanvaReferences = new Map();
let diplomaAutofillLinks = new Map();
let diplomaCanvaLoadFailed = false;
let diplomaAutofillStatus = "";
let diplomaCanvaConnected = false;
let diplomaCanvaAuthUrl = "";
let diplomaCanvaWatch = null;
let selectedWhatsappUrl = "";
let currentMessage = "";
const modal = document.querySelector("#detailModal");
const form = document.querySelector("#detailForm");

const isChristmasJob = () => job?.job_type === "SCHOOL_GRADUATION" && job?.event_type === "CHRISTMAS";
const photoFormatLabel = (value) => value === "GROUP" ? "Foto grupal" : value === "INDIVIDUAL" ? "Foto individual" : "Formato pendiente";
const packagePresentationLabel = (value) => value === "BASTIDOR" ? "Foto individual" : value === "GROUP_INDIVIDUAL" ? "Foto grupal" : "";
function safeCanvaUrl(value) {
  try {
    const rawUrl = String(value || "").trim();
    if (!rawUrl) return "";
    const url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

async function callDiplomaCanva(action, data = {}) {
  const { data: auth } = await supabase.auth.getSession();
  if (!auth?.session?.access_token) throw new Error("Vuelve a iniciar sesión en Clarisa Rojas.");
  const response = await fetch("./diploma-canva.php", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.session.access_token}` },
    body: JSON.stringify({ action, ...data }),
    signal: AbortSignal.timeout(25000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.message || "No se pudo consultar Canva."), { status: response.status });
  return result;
}

const canvaReferencePrefix = "canva-reference:";
const autofillLinkKey = (id) => `canva-reference:catalog:${id}`;
const lockedCatalogStatuses = ["APPROVED_FOR_PRINT", "PRINTING", "PRINTED", "DELIVERED"];
const canvaEditorUrl = (id) => `https://www.canva.com/design/${id}/edit`;

function canvaPreviewUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".canva.com") && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function canvaPreview(template) {
  const url = canvaPreviewUrl(template?.thumbnail);
  return url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : "Miniatura no disponible";
}

async function saveCanvaReference(template, schoolLevel, key = `${canvaReferencePrefix}${schoolLevel}:${template.id}`) {
  // Keep the existing UUID-based selection contract without publishing a file or a public catalog option.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  digest[6] = (digest[6] & 15) | 128;
  digest[8] = (digest[8] & 63) | 128;
  const hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const { error } = await supabase.from("diploma_templates").upsert({
    id, name: template.name, school_level: schoolLevel, canva_url: canvaEditorUrl(template.id),
    r2_key: key, file_name: template.name, is_active: false
  }, { onConflict: "id" });
  if (error) throw error;
  return id;
}

async function validatedDiplomaTemplates(schoolLevel) {
  diplomaCanvaConnected = false;
  diplomaAutofillStatus = "";
  try {
    const status = await callDiplomaCanva("status");
    diplomaCanvaConnected = status.connected === true;
    if (!diplomaCanvaConnected) {
      diplomaAutofillStatus = "Conecta Canva para cargar las plantillas Autofill aprobadas.";
      return [];
    }
    if (!["KINDER", "PRIMARY"].includes(schoolLevel)) {
      diplomaAutofillStatus = "Asigna a la escuela el nivel Preescolar / Kinder o Primaria para elegir diplomas.";
      return [];
    }
    const designs = new Map();
    let continuation = "";
    for (let page = 0; page < 10; page++) {
      const result = await callDiplomaCanva("designs", { school_level: schoolLevel, continuation });
      for (const design of result.items || []) {
        if (!/^DA[A-Za-z0-9_-]{6,50}$/.test(design.id) || typeof design.title !== "string") continue;
        designs.set(design.id, { id: design.id, name: design.title, thumbnail: design.thumbnail_url });
      }
      if (!result.continuation || continuation === result.continuation) break;
      continuation = result.continuation;
    }
    if (!designs.size) diplomaAutofillStatus = `No hay plantillas Autofill aprobadas para ${schoolLevel === "KINDER" ? "Preescolar / Kinder" : "Primaria"}.`;
    return [...designs.values()];
  } catch (error) {
    if (error.status === 409) diplomaCanvaConnected = false;
    diplomaAutofillStatus = error.message || "No se pudieron validar las plantillas Autofill.";
    return [];
  }
}

function approvalUrl() {
  return `${APP_CONFIG.appUrl.replace(/\/$/, "")}/approval.html?token=${job.approval_token}`;
}

function printItemApprovalUrl(item) {
  return `${APP_CONFIG.appUrl.replace(/\/$/, "")}/approval.html?item_token=${item.approval_token}`;
}

function r2ShareUrl(link) {
  const baseUrl = (APP_CONFIG.r2WorkerUrl || "").replace(/\/$/, "");
  const path = link.link_type === "PRINT_DOWNLOAD" ? "download" : "preview";
  return `${baseUrl}/${path}?token=${link.token}`;
}

function defaultR2Expiry(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

const DELIVERABLES = [
  { label: "Galería", galleryTypes: ["GENERAL", "STUDENT_GALLERY"], r2Types: ["TEACHER_PREVIEW"] },
  { label: "Foto grupal", galleryTypes: ["GROUP_PHOTO"], r2Types: [] },
  { label: "Carpeta", galleryTypes: ["DOCUMENTATION_FOLDER"], r2Types: [] },
  { label: "Diploma", galleryTypes: ["DIPLOMA"], r2Types: [] },
  { label: "Alta calidad", galleryTypes: [], r2Types: ["PRINT_HIGH_RES"] }
];

function formatFileSize(bytes) {
  const size = Number(bytes || 0);
  if (!size) return "Peso no registrado";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / (1024 ** index);
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

async function loadJob() {
  if (isReadOnlyAssistant) {
    const { data, error } = await supabase.from("assistant_jobs").select("*").eq("id", jobId).single();
    if (error) throw error;
    const [clientResult, packageResult] = await Promise.all([
      supabase.from("clients").select("*,school_profiles(*)").eq("id", data.client_id).single(),
      data.package_id ? supabase.from("packages").select("*").eq("id", data.package_id).maybeSingle() : Promise.resolve({ data: null, error: null })
    ]);
    if (clientResult.error || packageResult.error) throw clientResult.error || packageResult.error;
    job = { ...data, clients: clientResult.data, packages: packageResult.data };
  } else {
    const { data, error } = await supabase
      .from("jobs")
      .select("*, clients(*, school_profiles(*)), packages(*)")
      .eq("id", jobId)
      .single();
    if (error) throw error;
    job = data;
  }
  const packagesRequest = supabase.from("packages").select("*").eq("is_active", true).order("name");
  const [galleryRows, depositRows, fileRows, shareLinkRows, groupRows, packagesResult] = await Promise.all([
    getGalleriesByJob(jobId),
    getDepositsByJob(jobId),
    getR2FilesByJob(jobId, isReadOnlyAssistant),
    getR2ShareLinksByJob(jobId, isReadOnlyAssistant),
    job.job_type === "SCHOOL_GRADUATION" ? ensureSchoolGroups() : Promise.resolve([]),
    packagesRequest
  ]);
  if (packagesResult.error) throw packagesResult.error;
  galleries = galleryRows;
  deposits = depositRows;
  r2Files = isReadOnlyAssistant
    ? fileRows.filter((file) => file.file_type === "TEACHER_PREVIEW")
    : fileRows;
  r2ShareLinks = shareLinkRows;
  schoolGroups = groupRows;
  packages = packagesResult.data || [];
  if (canManageAssignments && job.job_type === "SCHOOL_GRADUATION") {
    const schoolLevel = job.clients.school_profiles?.[0]?.school_level || null;
    [diplomaTemplates, folderTemplates] = await Promise.all([
      validatedDiplomaTemplates(schoolLevel),
      getFolderTemplates(schoolLevel)
    ]);
    folderTemplates = folderTemplates.filter((template) => template.is_active);
  }
  try {
    printItems = job.job_type === "SCHOOL_GRADUATION" && !isChristmasJob()
      ? isReadOnlyAssistant ? await getPrintItemsByJob(jobId, true) : await ensureGroupPrintItems()
      : [];
  } catch (error) {
    throw new Error(`No se pudieron cargar las piezas por grupo: ${error.message || "error desconocido"}`);
  }
  if (canManageAssignments) {
    diplomaCanvaLinks = new Map();
    selectedCanvaReferences = new Map();
    diplomaAutofillLinks = new Map();
    diplomaCanvaLoadFailed = false;
    const diplomaIds = [...new Set(printItems
      .filter((item) => item.item_type === "DIPLOMA" && item.selected_file_id)
      .map((item) => item.selected_file_id))];
    const assignmentRequest = Promise.all([
      getAssignmentsByPrintItems(printItems.map((item) => item.id)),
      getEditors()
    ]).then(([assignmentRows, editorRows]) => {
      assignments = assignmentRows;
      editors = editorRows;
    }).catch((error) => {
      console.warn("No se pudieron cargar las asignaciones de editor.", error);
      assignments = [];
      editors = [];
      showToast(`Las piezas cargaron, pero no las asignaciones de editor: ${error.message || "error desconocido"}`, "error");
    });
    const diplomaRequest = diplomaIds.length
      ? supabase.from("diploma_templates").select("id, canva_url, name, r2_key").in("id", diplomaIds).then(({ data: diplomaRows, error: diplomaError }) => {
        if (diplomaError) throw diplomaError;
        const selectedIds = new Set(diplomaIds);
        diplomaCanvaLinks = new Map((diplomaRows || [])
          .filter((row) => selectedIds.has(row.id))
          .map((row) => [row.id, row.canva_url]));
        selectedCanvaReferences = new Map((diplomaRows || [])
          .filter((row) => selectedIds.has(row.id) && row.r2_key?.startsWith(canvaReferencePrefix))
          .map((row) => [row.id, row]));
      }).catch((error) => {
        diplomaCanvaLoadFailed = true;
        console.warn("No se pudieron cargar los links de Canva de los diplomas.", error);
      })
      : Promise.resolve();
    const linksRequest = diplomaIds.length
      ? supabase.from("diploma_templates").select("r2_key, canva_url, name").in("r2_key", diplomaIds.map(autofillLinkKey)).then(({ data, error }) => {
        if (error) throw error;
        diplomaAutofillLinks = new Map((data || []).map((row) => [row.r2_key, row]));
      }).catch((error) => {
        diplomaCanvaLoadFailed = true;
        console.warn("No se pudieron cargar los vínculos Autofill.", error);
      }) : Promise.resolve();
    await Promise.all([assignmentRequest, diplomaRequest, linksRequest]);
  }
  render();
  if (job.job_type === "PHOTO_SESSION" && canManageAssignments) {
    const galleryOrigin = location.origin === "https://admin.clarisarojasfoto.com"
      ? "https://clarisa-particulares.mudjkdriver.workers.dev"
      : APP_CONFIG.privateGalleryEnabled && location.hostname === "127.0.0.1" ? location.origin : null;
    if (galleryOrigin) {
      const { mountPrivateGallery } = await import("./private-gallery-tab.js?v=particulares-1");
      mountPrivateGallery(jobId, async () => (await supabase.auth.getSession()).data?.session?.access_token, galleryOrigin);
    }
  }
  if (!isReadOnlyAssistant) {
    mountJobActivity(jobId);
    await loadLogs();
  }
}

async function ensureSchoolGroups() {
  return getSchoolGroupsByJob(jobId);
}

async function ensureGroupPrintItems() {
  let items = await getPrintItemsByJob(jobId);
  const groupsNeedingItems = schoolGroups.filter((group) => !items.some((item) => item.group_id === group.id));
  if (groupsNeedingItems.length) {
    const seededGroups = await Promise.all(groupsNeedingItems.map((group) => ensureDefaultPrintItems(jobId, group.id, items)));
    const knownIds = new Set(items.map((item) => item.id));
    for (const groupItems of seededGroups) {
      for (const item of groupItems) {
        if (!knownIds.has(item.id)) {
          knownIds.add(item.id);
          items.push(item);
        }
      }
    }
  }
  return items;
}

function render() {
  const previous = new Map(Array.from(document.querySelectorAll("[data-disclosure]")).map((node) => [node.dataset.disclosure, node.open]));
  const totals = calculateTotals(job.price, deposits);
  const school = job.clients.school_profiles?.[0] || {};
  const schoolJob = job.job_type === "SCHOOL_GRADUATION";
  const packageTotal = schoolGroups.length ? schoolGroups.reduce((sum, group) => sum + Number(group.package_quantity || 0), 0) : Number(job.package_quantity || 0);
  document.querySelector("#jobTitle").textContent = job.title;
  document.querySelector("#summaryCard").innerHTML = `
    <div class="page-header"><span class="muted">${escapeHtml(job.clients.name)} · ${formatDate(job.event_date)} · Entrega: ${formatDate(job.delivery_date)}</span><div class="actions">${canManageAssignments ? `<a class="btn" href="purchasing.html?job_id=${encodeURIComponent(jobId)}">Pedidos y gastos</a>` : ""}${isReadOnlyAssistant ? `<span class="badge badge-status">${escapeHtml(getJobStatusLabel(job.status))}</span>` : `<select id="statusSelect" aria-label="Estado del trabajo" class="select">${Object.entries(JOB_STATUSES).map(([value, label]) => `<option value="${value}" ${value === job.status ? "selected" : ""}>${label}</option>`).join("")}</select><button id="saveStatusBtn" class="btn">Cambiar estado</button>`}</div></div>
    <div class="work-finance"><div><span>Paquetes${schoolJob ? ` · ${schoolGroups.length} grupos` : ""}</span><strong>${packageTotal}</strong></div><div><span>Total · MXN</span><strong>${formatMoney(job.price)}</strong></div><div><span>Abonado</span><strong>${formatMoney(totals.totalDeposited)}</strong></div><div><span>Pendiente</span><strong>${formatMoney(totals.remainingBalance)}</strong></div></div>
    ${job.notes ? `<p class="work-notes">${escapeHtml(job.notes)}</p>` : ""}
    ${schoolJob ? "" : renderDeliverablesSummary()}`;
  document.querySelector("#schoolDetails").classList.toggle("hidden", !schoolJob);
  document.querySelector("#schoolCard").innerHTML = schoolJob ? `<div class="grid">
    <p><strong>Escuela:</strong><br>${escapeHtml(school.school_name || job.clients.name)}</p>
    <p><strong>Nivel:</strong><br>${escapeHtml({ KINDER: "Preescolar", PRIMARY: "Primaria", SECONDARY: "Secundaria" }[school.school_level] || "")}</p>
    <p><strong>WhatsApp contacto:</strong><br>${escapeHtml(school.contact_phone || school.teacher_phone)}<br>${escapeHtml(school.contact_email || "")}</p>
    <p><strong>Contacto principal:</strong><br>${escapeHtml(school.principal_name)}<br>${escapeHtml(school.principal_phone)}</p></div>` : "";
  renderPrintItems();
  renderGalleries();
  renderR2Files();
  renderR2ShareLinks();
  renderDeposits();
  renderApproval();
  renderPhones();
  document.querySelector("#r2Dropzone")?.closest(".card")?.classList.toggle("hidden", isChristmasJob());
  document.querySelector("#whatsappMessage")?.closest(".card")?.classList.toggle("hidden", isChristmasJob());
  document.querySelector("#approvalCard")?.classList.toggle("hidden", isChristmasJob());
  if (isReadOnlyAssistant) {
    document.querySelectorAll(".job-workspace button:not([data-preview-r2-file]):not([data-open-catalog-file])").forEach((button) => { button.hidden = true; });
    document.querySelectorAll(".job-workspace input, .job-workspace select, .job-workspace textarea, .job-workspace .dropzone").forEach((control) => { control.hidden = true; });
    document.querySelectorAll('.job-workspace a[target="_blank"]').forEach((link) => {
      if (!link.matches(".file-preview, [data-open-catalog-file]")) link.hidden = true;
    });
    document.querySelector("#jobActivity")?.remove();
  }
  document.querySelectorAll("[data-disclosure]").forEach((node) => {
    if (previous.has(node.dataset.disclosure)) node.open = previous.get(node.dataset.disclosure);
  });
  document.querySelector("#statusSelect")?.addEventListener("change", async (event) => {
    if (event.target.value !== "GALLERY_READY") return;
    try {
      if (!await requestGalleryLinkIfNeeded("GALLERY_READY")) event.target.value = job.status;
    } catch (error) {
      showToast(error.message || "No se pudo guardar la galería.", "error");
      event.target.value = job.status;
    }
  });
  setupR2Dropzone();
}

function renderSchoolGroupCard(group, index) {
  const items = printItems.filter((item) => item.group_id === group.id)
    .sort((a, b) => printItemStep(a.item_type).number - printItemStep(b.item_type).number);
  const approvalItems = items.filter((item) => item.item_type !== "PHOTO_PACKAGE");
  const approved = approvalItems.filter((item) => printItemClass(item.status) === "approved").length;
  const changes = items.filter((item) => item.status === "CHANGES_REQUESTED").length;
  const groupGalleries = galleries.filter((gallery) => gallery.group_id === group.id);
  const progress = isChristmasJob()
    ? (groupGalleries.some((gallery) => gallery.is_active) ? "Galería registrada" : "Galería pendiente")
    : `${approved} de ${approvalItems.length} piezas aprobadas`;
  return `<details class="workflow-group" data-disclosure="group-${group.id}" ${index === 0 ? "open" : ""}>
    <summary class="workflow-group-heading"><div><strong>${escapeHtml(group.group_name)}</strong><span class="muted"> · ${escapeHtml(group.teacher_name || "Sin maestra")}</span><p>${Number(group.package_quantity || 0)} paquetes · ${escapeHtml(group.packages?.name || "Sin selección")} · ${escapeHtml(packagePresentationLabel(group.packages?.photo_presentation) || photoFormatLabel(group.photo_format))}</p><span class="workflow-progress">${changes ? `<b>${changes} cambio(s) pendiente(s)</b> · ` : ""}${progress}</span></div>${renderGroupFinancialSummary(group)}</summary>
    <div class="workflow-group-content"><div class="workflow-group-actions"><span class="muted">WhatsApp: ${escapeHtml(group.teacher_phone || "Sin registrar")}</span><div class="actions"><button class="btn" data-edit-group="${group.id}">Editar grupo / paquete</button><button class="btn" data-group-deposit="${group.id}">Registrar abono</button><button class="btn btn-danger" data-delete-group="${group.id}">Eliminar grupo</button></div></div>
    ${isChristmasJob() ? `<div class="workflow-christmas-package"><strong>Paquete navideño</strong><span>${escapeHtml(group.packages?.name || "Pendiente")} · ${photoFormatLabel(group.photo_format)} · ${Number(group.package_quantity || 0)} paquetes</span></div><details class="workflow-piece" data-disclosure="gallery-${group.id}"><summary><span class="workflow-step">2</span><strong>Galería del grupo</strong><span class="badge">${groupGalleries.some((gallery) => gallery.is_active) ? "Registrada" : "Pendiente"}</span></summary><div class="workflow-piece-content">${renderGroupGalleries(group.id)}</div></details>` : items.map(renderPrintItemCard).join("")}
    </div></details>`;
}

function renderGroupGalleries(groupId) {
  const entries = galleries.filter((gallery) => gallery.group_id === groupId);
  return `<div class="actions"><button class="btn" data-group-gallery="${groupId}">Agregar galería de Google Photos</button></div>${entries.map((gallery) => `<div class="workflow-file"><div><strong>${escapeHtml(gallery.title)}</strong><p class="muted">${gallery.is_active ? "Activa" : "Inactiva"} · ${gallery.sent_at ? `Enviada: ${formatDateTime(gallery.sent_at)}` : "Sin enviar"}</p></div><div class="actions"><a class="btn" href="${escapeHtml(gallery.google_photos_url)}" target="_blank" rel="noopener">Abrir galería</a>${gallery.is_active ? `<button class="btn" data-send-gallery-whatsapp="${gallery.id}">WhatsApp</button><button class="btn btn-danger" data-deactivate-gallery="${gallery.id}">Desactivar</button>` : ""}</div></div>`).join("")}`;
}

function deliverableState(deliverable) {
  const hasGallery = galleries.some((gallery) => gallery.is_active && deliverable.galleryTypes.includes(gallery.gallery_type));
  const hasFile = r2Files.some((file) => deliverable.r2Types.includes(file.file_type));
  if (!hasGallery && !hasFile) return { label: "Pendiente", className: "missing" };
  if (job.approved_at) return { label: "Aprobado", className: "approved" };
  return { label: "Esperando aprobación", className: "waiting" };
}

function renderDeliverablesSummary() {
  if (isChristmasJob()) {
    return `<div class="deliverables"><h3>Galerías navideñas por grupo</h3><div class="deliverable-grid">${schoolGroups.map((group) => {
      const gallery = galleries.find((item) => item.group_id === group.id && item.is_active);
      return `<div class="deliverable ${gallery ? "waiting" : "missing"}"><strong>${escapeHtml(group.group_name)}</strong><span>${gallery ? "Galería registrada" : "Galería pendiente"}</span></div>`;
    }).join("") || `<div class="deliverable missing"><strong>Grupos</strong><span>Agregue el primer grupo.</span></div>`}</div></div>`;
  }
  if (printItems.length) {
    const groupsToRender = schoolGroups.length ? schoolGroups : [{ id: null, group_name: "Trabajo", teacher_name: "" }];
    return `<div class="deliverables"><h3>Piezas de impresión</h3><div class="deliverable-groups">${groupsToRender.map((group) => {
      const items = printItems
        .filter((item) => (group.id ? item.group_id === group.id : !item.group_id))
        .sort((a, b) => printItemStep(a.item_type).number - printItemStep(b.item_type).number);
      return `<section class="deliverable-group"><div class="deliverable-group-header"><strong>${escapeHtml(group.group_name)}</strong><span>${escapeHtml(group.teacher_name || "Sin maestra")}</span></div><div class="deliverable-grid">${items.map((item) => `<div class="deliverable ${printItemClass(item.status)}"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(statusText(item))}</span></div>`).join("")}</div></section>`;
    }).join("")}</div></div>`;
  }
  return `<div class="deliverables"><h3>Entregables</h3><div class="deliverable-grid">${DELIVERABLES.map((item) => {
    const state = deliverableState(item);
    return `<div class="deliverable ${state.className}"><strong>${item.label}</strong><span>${state.label}</span></div>`;
  }).join("")}</div></div>`;
}

function printItemClass(status) {
  if (["APPROVED_FOR_PRINT", "PRINTING", "PRINTED", "DELIVERED"].includes(status)) return "approved";
  if (["SENT_FOR_APPROVAL", "READY_FOR_REVIEW", "CATALOG_SELECTED"].includes(status)) return "waiting";
  if (status === "CHANGES_REQUESTED") return "changes";
  return "missing";
}

function renderPrintItems() {
  const card = document.querySelector("#printItemsCard");
  const schoolJob = job.job_type === "SCHOOL_GRADUATION";
  card.classList.toggle("hidden", !schoolJob);
  card.innerHTML = schoolJob ? `<div class="page-header"><h2>Grupos y maestras</h2><button id="newSchoolGroupBtn" class="btn btn-primary">Agregar grupo</button></div>${schoolGroups.length ? schoolGroups.map(renderSchoolGroupCard).join("") : '<div class="empty-state">Todavía no hay grupos registrados.</div>'}
    ${printItems.some((item) => !item.group_id) ? `<details class="workflow-disclosure" data-disclosure="ungrouped"><summary>Piezas sin grupo</summary>${printItems.filter((item) => !item.group_id).map(renderPrintItemCard).join("")}</details>` : ""}` : "";
  const select = document.querySelector("#r2PrintItem");
  if (select) select.innerHTML = '<option value="">Sin pieza / trabajo general</option>' + printItems.filter((item) => item.item_type !== "PHOTO_PACKAGE").map((item) => {
    const group = schoolGroups.find((entry) => entry.id === item.group_id);
    return `<option value="${item.id}">${escapeHtml(group ? `${group.group_name} · ${item.title}` : item.title)}</option>`;
  }).join("");
  hydrateCatalogThumbs();
  hydrateR2Thumbnails();
  setupItemDropzones();
}

function renderGroupFinancialSummary(group) {
  const price = Number(group.price || 0);
  const paid = deposits.filter((deposit) => deposit.group_id === group.id).reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0);
  return `<div class="workflow-group-finance"><div><span>Total</span><strong>${formatMoney(price)}</strong></div><div><span>Abonado</span><strong>${formatMoney(paid)}</strong></div><div><span>Pendiente</span><strong class="${paid >= price && price > 0 ? "balance-paid" : ""}">${formatMoney(Math.max(price - paid, 0))}</strong>${paid > price ? `<small>A favor: ${formatMoney(paid - price)}</small>` : ""}</div></div>`;
}

function itemUpload(item, type, label) {
  return `<div class="mini-dropzone" tabindex="0" role="button" aria-label="${label}" data-item-dropzone="${item.id}" data-file-type="${type}"><strong>${label}</strong><span>Arrastrar o seleccionar archivo</span><input type="file" multiple hidden data-item-file-input="${item.id}" data-file-type="${type}"></div>`;
}

function renderPieceFiles(item, files) {
  if (item.item_type === "PHOTO_PACKAGE") return "";
  return `<details class="workflow-files" data-disclosure="files-${item.id}"><summary>Archivos · ${files.length}</summary>${files.map((file) => `<div class="workflow-file"><div><strong>${escapeHtml(file.file_name)}</strong><p class="muted">${R2_FILE_TYPES[file.file_type] || escapeHtml(file.file_type)} · ${formatFileSize(file.size_bytes)} · ${formatDateTime(file.created_at)}</p></div><div class="actions"><button class="btn" data-preview-r2-file="${file.id}">Ver</button><button class="btn" data-open-r2-file="${file.id}">Descargar</button><button class="btn btn-danger" data-delete-r2-file="${file.id}">Eliminar</button></div></div>`).join("")}${itemUpload(item, "PRINT_HIGH_RES", "Subir original para imprenta")}</details>`;
}

function renderPrintItemCard(item) {
  const files = r2Files.filter((file) => file.print_item_id === item.id);
  const step = printItemStep(item.item_type);
  const packagePiece = item.item_type === "PHOTO_PACKAGE";
  const schoolDesignPiece = ["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type);
  const selection = packagePiece ? groupPackageSelection(item) : null;
  const catalogPending = packagePiece ? !selection.complete : ["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type) && !item.selected_file_id;
  const groupDesignItems = schoolDesignPiece
    ? printItems.filter((entry) => entry.group_id === item.group_id && ["DIPLOMA", "FOLDER_OPTION"].includes(entry.item_type))
    : [];
  const pendingDesignItem = groupDesignItems.find((entry) => !entry.selected_file_id);
  const showCombinedCatalogButton = schoolDesignPiece
    && pendingDesignItem
    && (item.item_type === "DIPLOMA" || !groupDesignItems.some((entry) => entry.item_type === "DIPLOMA"));
  const canAuthorizeStandardFolder = canManageAssignments
    && item.item_type === "FOLDER_OPTION"
    && item.selected_file_id
    && item.status === "CATALOG_SELECTED"
    && !item.approved_at;
  const canUpload = !catalogPending && !packagePiece;
  return `<details class="workflow-piece ${packagePiece ? (selection.complete ? "approved" : "missing") : printItemClass(item.status)}" data-disclosure="piece-${item.id}">
    <summary><span class="workflow-step">${step.number}</span><strong>${escapeHtml(step.title)}</strong><span class="badge">${escapeHtml(statusText(item))}</span></summary>
    <div class="workflow-piece-content"><div class="workflow-piece-main">${renderSelectedVisual(item, files)}<div>
    ${canManageAssignments && schoolDesignPiece && !item.approved_at && !lockedCatalogStatuses.includes(item.status) ? renderAdminCatalogPicker(item) : ""}
    ${item.client_notes ? `<div class="review-note"><strong>${item.status === "CHANGES_REQUESTED" ? "Cambio solicitado" : "Observaciones de la maestra"}</strong><p>${escapeHtml(item.client_notes)}</p></div>` : ""}
    ${canUpload ? itemUpload(item, "TEACHER_PREVIEW", item.status === "CHANGES_REQUESTED" ? "Subir corrección" : "Subir preview") : ""}
    </div></div><div class="workflow-piece-toolbar">${renderAssignmentSummary(item)}
    <div class="actions">${packagePiece && item.group_id ? `<button class="btn" data-edit-group="${item.group_id}">Editar paquete / cantidad</button>` : ""}${showCombinedCatalogButton ? `<button class="btn btn-primary" data-send-school-design-catalog="${pendingDesignItem.id}">Enviar catálogo de diploma y carpeta por WhatsApp</button>` : ""}${canAuthorizeStandardFolder ? `<button class="btn btn-primary" data-authorize-standard-folder="${item.id}" title="Úsalo solo si la carpeta elegida es estándar y no requiere modificaciones">Autorizar carpeta estándar para impresión</button>` : ""}${schoolDesignPiece && catalogPending ? "" : `<button class="btn btn-primary" data-send-print-item="${item.id}">${packagePiece || catalogPending ? "Enviar catálogo por WhatsApp" : "Enviar revisión por WhatsApp"}</button>`}</div>
    </div>${renderPieceFiles(item, files)}${item.item_type === "STUDENT_GALLERY" && item.group_id ? renderGroupGalleries(item.group_id) : ""}</div></details>`;
}

function renderAdminCatalogPicker(item) {
  const isDiploma = item.item_type === "DIPLOMA";
  const templates = isDiploma ? diplomaTemplates : folderTemplates;
  const kind = isDiploma ? "diploma" : "folder";
  const canLink = isDiploma && item.selected_file_id && diplomaCanvaLinks.has(item.selected_file_id) && !selectedCanvaReferences.has(item.selected_file_id) && !diplomaCanvaLoadFailed;
  const linked = canLink ? diplomaAutofillLinks.get(autofillLinkKey(item.selected_file_id)) : null;
  const currentId = isDiploma
    ? templates.find((template) => canvaEditorUrl(template.id) === (linked?.canva_url || diplomaCanvaLinks.get(item.selected_file_id)))?.id || ""
    : item.selected_file_id || "";
  const canvaControls = isDiploma && !diplomaCanvaConnected ? `<div class="actions"><button class="btn" type="button" data-connect-diploma-canva>Conectar Canva</button>${diplomaCanvaAuthUrl ? `<a class="btn" data-authorize-diploma-canva href="${escapeHtml(diplomaCanvaAuthUrl)}" target="_blank" rel="noopener noreferrer">Autorizar en Canva</a>` : ""}</div>` : "";
  const emptyMessage = isDiploma
    ? diplomaAutofillStatus || "No hay plantillas Autofill aprobadas para este nivel."
    : "No hay diseños activos para el nivel escolar de este trabajo.";
  const options = templates.map((template) => `<button class="admin-template-option ${template.id === currentId ? "is-selected" : ""}" type="button" data-admin-template-select="${item.id}" data-template-id="${template.id}" aria-pressed="${template.id === currentId}"><span class="admin-template-thumb" ${isDiploma ? "" : `data-admin-template-thumb="folder_templates:${template.id}"`} role="img" aria-label="Miniatura de ${escapeHtml(template.name)}">${isDiploma ? canvaPreview(template) : "Cargando miniatura"}</span><strong>${escapeHtml(template.name)}</strong></button>`).join("");
  const linkedDesign = linked && templates.find((template) => canvaEditorUrl(template.id) === linked.canva_url);
  const level = job.clients.school_profiles?.[0]?.school_level;
  const generationUrl = linkedDesign ? `diplomas.html?${new URLSearchParams({ autofill: linkedDesign.id, level })}` : "";
  const linkStatus = !diplomaCanvaConnected ? "Conecta Canva para verificar la plantilla Autofill."
    : linked ? (linkedDesign ? `Autofill vinculado: ${linked.name}` : "La plantilla vinculada ya no está disponible para este nivel.")
      : "Sin plantilla Autofill vinculada. Si no ves el diseño equivalente, créalo en Canva con los cuatro campos de Autofill.";
  const linkControls = canLink ? `<p class="muted" role="status">${escapeHtml(linkStatus)}</p>${generationUrl ? `<a class="btn" href="${escapeHtml(generationUrl)}">Generar con la plantilla vinculada</a>` : ""}` : "";
  const disabled = currentId ? "" : "disabled";
  return `<div class="admin-catalog-picker"><span class="admin-catalog-label">${canLink ? "Plantilla Autofill para el diseño elegido" : `Elegir diseño de ${isDiploma ? "diploma" : "carpeta"}`}</span><input type="hidden" value="${currentId}" data-admin-catalog-choice="${item.id}">${canvaControls}${linkControls}<div class="admin-template-grid" role="group" aria-label="Diseños disponibles">${options}</div>${templates.length ? "" : `<p class="muted admin-catalog-empty" role="status">${escapeHtml(emptyMessage)}</p>`}<div class="actions">${canLink ? `<button class="btn btn-primary" type="button" data-link-autofill="${item.id}" ${disabled}>${linked ? "Actualizar vínculo Autofill" : "Vincular a Autofill"}</button>` : ""}<button class="btn ${canLink ? "btn-secondary" : "btn-primary"}" type="button" data-admin-save-catalog="${item.id}" data-catalog-kind="${kind}" ${disabled}>${canLink ? "Cambiar elección del grupo" : "Guardar elección"}</button></div></div>`;
}

function renderAssignmentSummary(item) {
  if (!canManageAssignments) return "";
  const assignment = assignments.find((entry) => entry.print_item_id === item.id);
  const editor = editors.find((entry) => entry.user_id === assignment?.assigned_to);
  if (!assignment) return `<div class="assignment-summary"><span>Editor:</span><strong>Sin asignar</strong><button class="btn" data-assign-editor="${item.id}">Asignar editor</button></div>`;
  return `<div class="assignment-summary"><span>Editor:</span><strong>${escapeHtml(editor?.display_name || "Editor asignado")}</strong><span>${escapeHtml(ASSIGNMENT_STATUSES[assignment.status] || assignment.status)}</span><button class="btn" data-assign-editor="${item.id}">Editar asignación</button></div>`;
}

function printItemStep(itemType) {
  const steps = {
    PHOTO_PACKAGE: { number: 1, title: "Paquete de fotos", description: "Enviar catálogo para que la maestra elija paquete y cantidad." },
    DIPLOMA: { number: 2, title: "Diploma", description: "Enviar catálogo filtrado por nivel escolar." },
    FOLDER_OPTION: { number: 3, title: "Carpeta", description: "Enviar catálogo para que la maestra elija carpeta." },
    GROUP_PHOTO: { number: 4, title: "Foto grupal", description: "Subir preview personalizado cuando esté listo." },
    STUDENT_GALLERY: { number: 5, title: "Galería de niños", description: "Subir preview o galería para revisión." }
  };
  return steps[itemType] || { number: 9, title: getPrintItemTypeLabel(itemType), description: "Seguimiento de pieza." };
}

function groupPackageSelection(item) {
  const group = schoolGroups.find((entry) => entry.id === item.group_id);
  // The saved group is authoritative, including an explicitly cleared selection.
  const packageId = group ? group.selected_package_id : job.package_id || item.selected_package_id;
  const quantity = Number(group ? group.package_quantity : job.package_quantity) || 0;
  const photoFormat = group?.photo_format || null;
  const selectedPackage = group?.packages || packages.find((entry) => entry.id === packageId);
  const name = selectedPackage?.name || "Paquete seleccionado";
  const presentation = selectedPackage?.photo_presentation || null;
  return { packageId, quantity, name, photoFormat, presentation, complete: Boolean(packageId && (presentation || photoFormat) && quantity > 0) };
}

function statusText(item) {
  if (item.item_type === "PHOTO_PACKAGE") {
    const selection = groupPackageSelection(item);
    return selection.complete ? "Paquete, formato y cantidad seleccionados" : !selection.packageId ? "Maestra no ha seleccionado paquete" : !selection.photoFormat ? "Falta elegir grupal o individual" : "Falta indicar la cantidad";
  }
  if (item.item_type === "DIPLOMA" && !item.selected_file_id) return canManageAssignments ? "Pendiente de elegir diseño" : "Maestra no ha seleccionado diploma";
  if (item.item_type === "FOLDER_OPTION" && !item.selected_file_id) return canManageAssignments ? "Pendiente de elegir diseño" : "Maestra no ha seleccionado carpeta";
  return getPrintItemStatusLabel(item.status);
}

function renderSelectedVisual(item, files) {
  if (item.item_type === "PHOTO_PACKAGE") {
    const selection = groupPackageSelection(item);
    if (!selection.packageId) return '<div class="empty-state compact-empty">Paquete y cantidad pendientes.</div>';
    const imageId = item.selected_package_id === selection.packageId ? item.selected_file_id : null;
    return `<div class="selected-visual"><span class="selection-label">${selection.complete ? "Paquete seleccionado" : "Selección pendiente"}</span>${imageId ? `<button class="catalog-preview-large" data-open-catalog-file="package_images:${imageId}" type="button"><span data-catalog-thumb="package_images:${imageId}">PAQUETE</span></button>` : ""}<p>${escapeHtml(selection.name)} · ${escapeHtml(packagePresentationLabel(selection.presentation) || photoFormatLabel(selection.photoFormat))} · ${selection.quantity} paquetes</p></div>`;
  }
  const latestPreview = [...files].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).find((file) => file.file_type === "TEACHER_PREVIEW" && String(file.content_type || "").startsWith("image/"));
  if (latestPreview) {
    return `<div class="selected-visual"><span class="selection-label">Preview personalizado</span><button class="catalog-preview-large" data-preview-r2-file="${latestPreview.id}" type="button"><span data-r2-thumb="${latestPreview.id}">PREVIEW</span></button><p>${escapeHtml(latestPreview.file_name)}</p></div>`;
  }
  if (item.selected_file_id && item.item_type === "DIPLOMA") {
    const canvaUrl = safeCanvaUrl(diplomaCanvaLinks.get(item.selected_file_id));
    const canvaMessage = canvaUrl
      ? `<a class="btn btn-secondary" href="${escapeHtml(canvaUrl)}" target="_blank" rel="noopener noreferrer">Abrir diseño en Canva</a>`
      : `<p class="muted">${diplomaCanvaLoadFailed ? "No se pudo consultar el link de Canva. Verifique los permisos de lectura en Supabase." : "Este diseño todavía no tiene link de Canva."}</p>`;
    const reference = selectedCanvaReferences.get(item.selected_file_id);
    if (reference) {
      const template = diplomaTemplates.find(({ id }) => canvaEditorUrl(id) === canvaUrl);
      return `<div class="selected-visual"><span class="selection-label">Diploma seleccionado</span><span class="admin-template-thumb">${canvaPreview(template)}</span><p>${escapeHtml(template?.name || reference.name)}</p>${canvaMessage}</div>`;
    }
    return `<div class="selected-visual"><span class="selection-label">Diploma seleccionado</span><button class="catalog-preview-large" data-open-catalog-file="diploma_templates:${item.selected_file_id}" type="button"><span data-catalog-thumb="diploma_templates:${item.selected_file_id}">DIPLOMA</span></button><p>${escapeHtml(item.notes || "")}</p>${canvaMessage}</div>`;
  }
  if (item.selected_file_id && item.item_type === "FOLDER_OPTION") {
    return `<div class="selected-visual"><span class="selection-label">Carpeta seleccionada</span><button class="catalog-preview-large" data-open-catalog-file="folder_templates:${item.selected_file_id}" type="button"><span data-catalog-thumb="folder_templates:${item.selected_file_id}">CARPETA</span></button><p>${escapeHtml(item.notes || "")}</p></div>`;
  }
  if (item.item_type === "DIPLOMA") return `<div class="empty-state compact-empty">${canManageAssignments ? "Elige un diseño o envía el catálogo a la maestra." : "Maestra no ha seleccionado diploma."}</div>`;
  if (item.item_type === "FOLDER_OPTION") return `<div class="empty-state compact-empty">${canManageAssignments ? "Elige un diseño o envía el catálogo a la maestra." : "Maestra no ha seleccionado carpeta."}</div>`;
  return `<div class="empty-state compact-empty">Sin selección o preview</div>`;
}

function setupR2Dropzone() {
  const dropzone = document.querySelector("#r2Dropzone");
  const input = document.querySelector("#r2FileInput");
  if (!dropzone || !input || dropzone.dataset.ready) return;
  dropzone.dataset.ready = "true";
  dropzone.addEventListener("click", (event) => { if (event.target !== input) input.click(); });
  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); input.click(); }
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", async (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
    await uploadSelectedR2Files(Array.from(event.dataTransfer.files || []));
  });
  input.addEventListener("change", async () => {
    await uploadSelectedR2Files(Array.from(input.files || []));
    input.value = "";
  });
}

async function uploadSelectedR2Files(files) {
  if (!files.length) return;
  const fileType = document.querySelector("#r2UploadType")?.value || "TEACHER_PREVIEW";
  const printItemId = document.querySelector("#r2PrintItem")?.value || null;
  const status = document.querySelector("#r2UploadStatus");
  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (status) status.textContent = `Subiendo ${index + 1} de ${files.length}: ${file.name}`;
      await uploadR2File(jobId, fileType, file, printItemId);
    }
    if (status) status.textContent = "";
    showToast(files.length === 1 ? "Archivo subido a R2." : "Archivos subidos a R2.");
    await loadJob();
  } catch (error) {
    console.error(error);
    if (status) status.textContent = "";
    showToast(error.message || "No se pudo subir el archivo.", "error");
  }
}

function setupItemDropzones() {
  document.querySelectorAll("[data-item-dropzone]").forEach((dropzone) => {
    if (dropzone.dataset.ready) return;
    dropzone.dataset.ready = "true";
    const itemId = dropzone.dataset.itemDropzone;
    const fileType = dropzone.dataset.fileType || "TEACHER_PREVIEW";
    const input = document.querySelector(`[data-item-file-input="${itemId}"][data-file-type="${fileType}"]`);
    dropzone.addEventListener("click", (event) => { if (event.target !== input) input?.click(); });
    dropzone.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); input?.click(); }
    });
    dropzone.addEventListener("dragover", (event) => {
      event.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", async (event) => {
      event.preventDefault();
      dropzone.classList.remove("dragover");
      await uploadPrintItemFiles(itemId, fileType, Array.from(event.dataTransfer.files || []));
    });
    input?.addEventListener("change", async () => {
      await uploadPrintItemFiles(itemId, fileType, Array.from(input.files || []));
      input.value = "";
    });
  });
}

async function uploadPrintItemFiles(itemId, fileType, files) {
  if (!files.length) return;
  try {
    for (const file of files) await uploadR2File(jobId, fileType, file, itemId);
    const item = printItems.find((entry) => entry.id === itemId);
    if (fileType === "TEACHER_PREVIEW" && item && ["PENDING", "CATALOG_SELECTED", "CHANGES_REQUESTED"].includes(item.status)) {
      await updatePrintItem(itemId, { status: "READY_FOR_REVIEW" });
    }
    showToast(files.length === 1 ? "Archivo subido a la pieza." : "Archivos subidos a la pieza.");
    await loadJob();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo subir el archivo.", "error");
  }
}

function renderPhones() {
    const school = job.clients.school_profiles?.[0] || {};
  const phones = [
    ["Teléfono principal", job.clients.phone],
    ["Contacto escuela", school.contact_phone || school.teacher_phone],
    ["Contacto principal", school.principal_phone]
  ].filter(([, phone]) => phone);
  document.querySelector("#phoneChoice").innerHTML = `<div class="form-group"><label>Número para WhatsApp</label><select id="whatsappPhone" class="select">${phones.map(([label, phone]) => `<option value="${escapeHtml(phone)}">${label}: ${escapeHtml(phone)}</option>`).join("")}</select></div>`;
}

function renderGalleries() {
  const visibleGalleries = galleries.filter((gallery) => !schoolGroups.some((group) => group.id === gallery.group_id));
  const groupName = (groupId) => schoolGroups.find((group) => group.id === groupId)?.group_name || "Trabajo general";
  const teacherPreviewFiles = r2Files.filter((file) => !printItems.some((item) => item.id === file.print_item_id) && file.file_type === "TEACHER_PREVIEW");
  const googlePhotosHtml = visibleGalleries.length ? `<h3>Google Photos</h3><div class="table-wrap"><table class="table"><thead><tr><th>Título</th>${isChristmasJob() ? "<th>Grupo</th>" : ""}<th>Tipo</th><th>Link</th><th>Enviada</th><th>Acciones</th></tr></thead><tbody>${visibleGalleries.map((gallery) => `<tr><td>${escapeHtml(gallery.title)}<br><span class="muted">${gallery.is_active ? "Activa" : "Inactiva"}</span></td>${isChristmasJob() ? `<td>${escapeHtml(groupName(gallery.group_id))}</td>` : ""}<td>${getGalleryTypeLabel(gallery.gallery_type)}</td><td><a href="${escapeHtml(gallery.google_photos_url)}" target="_blank" rel="noopener">Abrir galería</a></td><td>${formatDateTime(gallery.sent_at)}</td><td class="actions">${isChristmasJob() ? `<button class="btn btn-secondary" data-send-gallery-whatsapp="${gallery.id}">WhatsApp</button>` : ""}<button class="btn btn-danger" data-deactivate-gallery="${gallery.id}">Desactivar</button></td></tr>`).join("")}</tbody></table></div>` : "";
  const r2GalleryHtml = teacherPreviewFiles.length ? `<h3>Preview maestra en R2</h3><div class="file-gallery">${teacherPreviewFiles.map((file) => {
    const isImage = String(file.content_type || "").startsWith("image/");
    return `<article class="file-tile"><button class="file-preview" data-preview-r2-file="${file.id}" type="button">${isImage ? `<span class="file-thumb" data-r2-thumb="${file.id}"></span>` : `<span class="file-icon">${escapeHtml((file.file_name || "").split(".").pop() || "FILE")}</span>`}</button><div class="file-meta"><strong>${escapeHtml(file.file_name)}</strong><span>${formatFileSize(file.size_bytes)}</span><span>${formatDateTime(file.created_at)}</span></div><div class="actions"><button class="btn" data-open-r2-file="${file.id}">Abrir</button></div></article>`;
  }).join("")}</div>` : "";
  const emptyMessage = isChristmasJob()
    ? "No hay galerías navideñas registradas. Agregue una galería y asígnela al grupo correspondiente."
    : "No hay galerías registradas. Puede subir previews en Archivos R2 o agregar un link de Google Photos.";
  document.querySelector("#galleriesList").innerHTML = googlePhotosHtml || r2GalleryHtml ? `${r2GalleryHtml}${googlePhotosHtml}` : `<div class="empty-state">${emptyMessage}</div>`;
  hydrateR2Thumbnails();
}

function renderR2Files() {
  const unassigned = r2Files.filter((file) => !printItems.some((item) => item.id === file.print_item_id));
  const previewCount = unassigned.filter((file) => file.file_type === "TEACHER_PREVIEW").length;
  const printCount = unassigned.filter((file) => file.file_type === "PRINT_HIGH_RES").length;
  document.querySelector("#r2FilesList").innerHTML = unassigned.length ? `<div class="r2-counts"><span class="badge">Preview maestra: ${previewCount}</span><span class="badge">Alta calidad imprenta: ${printCount}</span></div><div class="file-gallery">${unassigned.map((file) => {
    const isImage = String(file.content_type || "").startsWith("image/");
    return `<article class="file-tile"><button class="file-preview" data-preview-r2-file="${file.id}" type="button">${isImage ? `<span class="file-thumb" data-r2-thumb="${file.id}"></span>` : `<span class="file-icon">${escapeHtml((file.file_name || "").split(".").pop() || "FILE")}</span>`}</button><div class="file-meta"><strong>${escapeHtml(file.file_name)}</strong><span>${R2_FILE_TYPES[file.file_type] || file.file_type}</span><span>${formatFileSize(file.size_bytes)}</span><span>${formatDateTime(file.created_at)}</span></div><div class="actions"><button class="btn" data-open-r2-file="${file.id}">Abrir</button><button class="btn btn-danger" data-delete-r2-file="${file.id}">Eliminar</button></div></article>`;
  }).join("")}</div>` : `<div class="empty-state">No hay archivos de R2 registrados.</div>`;
  hydrateR2Thumbnails();
}

async function hydrateR2Thumbnails() {
  const thumbs = Array.from(document.querySelectorAll("[data-r2-thumb]"));
  await Promise.all(thumbs.map(async (thumb) => {
    try {
      const url = await getAdminFileUrl(thumb.dataset.r2Thumb);
      thumb.innerHTML = `<img src="${escapeHtml(url)}" alt="">`;
    } catch {
      thumb.textContent = "IMG";
    }
  }));
}

async function hydrateCatalogThumbs() {
  const thumbs = Array.from(document.querySelectorAll("[data-catalog-thumb]"));
  await Promise.all(thumbs.map(async (thumb) => {
    const [table, fileId] = thumb.dataset.catalogThumb.split(":");
    try {
      const url = await getCatalogFileUrl(table, fileId);
      thumb.innerHTML = `<img src="${escapeHtml(url)}" alt="">`;
    } catch {
      thumb.textContent = "IMG";
    }
  }));
  const templateThumbs = Array.from(document.querySelectorAll("[data-admin-template-thumb]"));
  await Promise.all(templateThumbs.map(async (thumb) => {
    const [table, fileId] = thumb.dataset.adminTemplateThumb.split(":");
    try {
      const url = await getAuthorizedR2ObjectUrl(`/admin/catalog-thumbnail/${table}/${encodeURIComponent(fileId)}`);
      const image = new Image();
      image.alt = "";
      image.src = url;
      await image.decode();
      thumb.replaceChildren(image);
    } catch {
      thumb.textContent = "Miniatura no disponible";
      thumb.dataset.failed = "";
    }
  }));
}

function renderR2ShareLinks() {
  document.querySelector("#r2ShareLinksList").innerHTML = r2ShareLinks.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Tipo</th>${isReadOnlyAssistant ? "" : "<th>Link</th>"}<th>Expira</th><th>Estado</th>${isReadOnlyAssistant ? "" : "<th>Acciones</th>"}</tr></thead><tbody>${r2ShareLinks.map((link) => {
    const url = isReadOnlyAssistant ? "" : r2ShareUrl(link);
    const expired = new Date(link.expires_at).getTime() <= Date.now();
    const inactive = link.revoked_at || expired;
    return `<tr><td>${R2_LINK_TYPES[link.link_type] || link.link_type}</td>${isReadOnlyAssistant ? "" : `<td><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a></td>`}<td>${formatDateTime(link.expires_at)}</td><td>${link.revoked_at ? "Revocado" : expired ? "Expirado" : "Activo"}</td>${isReadOnlyAssistant ? "" : `<td class="actions"><button class="btn" data-copy-r2-link="${escapeHtml(url)}">Copiar</button>${inactive ? "" : `<button class="btn btn-danger" data-revoke-r2-link="${link.id}">Revocar</button>`}</td>`}</tr>`;
  }).join("")}</tbody></table></div>` : `<div class="empty-state">No hay links de R2 generados.</div>`;
}

async function sendTeacherPreviewWhatsapp() {
  const hasPreviewFiles = r2Files.some((file) => file.file_type === "TEACHER_PREVIEW");
  if (!hasPreviewFiles) {
    showToast("Primero suba fotos como Preview maestra en Archivos R2.", "error");
    return;
  }
  const phone = document.querySelector("#whatsappPhone")?.value || job.clients.phone;
  if (!phone) {
    showToast("No hay teléfono disponible para WhatsApp.", "error");
    return;
  }
  const school = job.clients.school_profiles?.[0] || {};
  const contactName = school.teacher_name || school.principal_name || job.clients.name;
  const schoolName = school.school_name || job.clients.name;
  const expiresAt = new Date(defaultR2Expiry(7)).toISOString();
  const link = await createR2ShareLink(jobId, "TEACHER_PREVIEW", expiresAt);
  const previewUrl = r2ShareUrl(link);
  const message = `Hola ${contactName} 👋

Su galería de graduación ya está lista para revisión.

Escuela: ${schoolName}
Trabajo: ${job.title}

Puede revisar las fotos aquí:
${previewUrl}

Cuando todo esté correcto, por favor autorice el trabajo para impresión en este link:
${approvalUrl()}

IMPORTANTE:
Una vez autorizado para impresión, cualquier cambio adicional solicitado después de la aprobación tendrá costo extra.

Muchas gracias.
Clarisa Rojas Fotografia`;
  const waMeUrl = buildWhatsAppUrl(phone, message);
  currentMessage = message;
  selectedWhatsappUrl = waMeUrl;
  document.querySelector("#whatsappMessage").value = message;
  await supabase.from("message_logs").insert({
    job_id: job.id,
    client_id: job.client_id,
    message_type: "R2_TEACHER_PREVIEW",
    message_text: message,
    wa_me_url: waMeUrl
  });
  await supabase.from("jobs").update({ status: "WAITING_APPROVAL" }).eq("id", job.id);
  await loadJob();
  showToast("WhatsApp de galería generado.");
  openInNewTab(waMeUrl);
}

async function sendChristmasGalleryWhatsapp(galleryId) {
  const gallery = galleries.find((item) => item.id === galleryId);
  const group = schoolGroups.find((item) => item.id === gallery?.group_id);
  if (!gallery || !group) throw new Error("La galería debe estar asignada a un grupo.");
  if (!group.teacher_phone) throw new Error("Registre el WhatsApp de la maestra de este grupo antes de enviar la galería.");
  const school = job.clients.school_profiles?.[0] || {};
  const message = `Hola ${group.teacher_name || "maestra"} 👋

Ya está lista la galería ${isChristmasJob() ? "navideña" : "del grupo"} para revisión.

Escuela: ${school.school_name || job.clients.name}
Grupo: ${group.group_name}

Puede verla aquí:
${gallery.google_photos_url}

Muchas gracias.
Clarisa Rojas Fotografia`;
  const waMeUrl = buildWhatsAppUrl(group.teacher_phone, message);
  await supabase.from("galleries").update({ sent_at: new Date().toISOString() }).eq("id", gallery.id);
  await supabase.from("message_logs").insert({
    job_id: job.id,
    client_id: job.client_id,
    message_type: "GALLERY_LINK",
    message_text: message,
    wa_me_url: waMeUrl
  });
  showToast("WhatsApp de galería generado.");
  await loadJob();
  openInNewTab(waMeUrl);
}

async function sendPrintItemWhatsapp(itemId) {
  const item = printItems.find((entry) => entry.id === itemId);
  if (!item) return;
  const isCatalogSelection = item.item_type === "PHOTO_PACKAGE" || (["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type) && !item.selected_file_id);
  if (item.item_type === "PHOTO_PACKAGE") {
    const schoolLevel = job.clients.school_profiles?.[0]?.school_level;
    const packageType = SCHOOL_EVENT_PACKAGE_TYPES[job.event_type] || "SCHOOL_GRADUATION";
    const eligiblePackages = packages.filter((pkg) => packageMatchesSchool(pkg, packageType, schoolLevel));
    if (!eligiblePackages.length) {
      showToast("No hay paquetes activos para el tipo de trabajo y nivel de esta escuela.", "error");
      return;
    }
    if (["SCHOOL_GRADUATION", "SCHOOL_MEMORY"].includes(packageType)) {
      const variants = new Map(eligiblePackages.map((pkg) => [`${pkg.package_tier}:${pkg.photo_presentation}`, pkg]));
      const expected = ["SMALL:BASTIDOR", "SMALL:GROUP_INDIVIDUAL", "LARGE:BASTIDOR", "LARGE:GROUP_INDIVIDUAL"];
      if (variants.size !== 4 || expected.some((key) => !variants.has(key))) {
        showToast("Complete en Paquetes las cuatro combinaciones: Paquete 1 y Paquete 2, cada uno con foto individual y grupal.", "error");
        return;
      }
      for (const tier of ["SMALL", "LARGE"]) {
        const pair = eligiblePackages.filter((pkg) => pkg.package_tier === tier);
        if (pair.length !== 2 || Number(pair[0].price) !== Number(pair[1].price)) {
          showToast("Las dos presentaciones de cada tamaño deben tener el mismo precio.", "error");
          return;
        }
      }
    }
    const { data: packageImageRows, error: imageError } = await supabase
      .from("package_images")
      .select("package_id")
      .in("package_id", eligiblePackages.map((pkg) => pkg.id));
    if (imageError) {
      showToast("No se pudieron validar las imágenes del catálogo.", "error");
      return;
    }
    const packagesWithImages = new Set((packageImageRows || []).map((row) => row.package_id));
    const missingImages = eligiblePackages.filter((pkg) => !packagesWithImages.has(pkg.id));
    if (missingImages.length) {
      showToast(`Suba una foto para cada paquete antes de enviar el catálogo: ${missingImages.map((pkg) => pkg.name).join(", ")}.`, "error");
      return;
    }
  }
  const hasPreviewFiles = r2Files.some((file) => file.print_item_id === item.id && file.file_type === "TEACHER_PREVIEW");
  if (!hasPreviewFiles && !isCatalogSelection) {
    showToast("Primero suba previews para esta pieza.", "error");
    return;
  }
  const school = job.clients.school_profiles?.[0] || {};
  const group = schoolGroups.find((entry) => entry.id === item.group_id);
  const phone = group?.teacher_phone || document.querySelector("#whatsappPhone")?.value || job.clients.phone;
  const contactName = group?.teacher_name || school.teacher_name || school.principal_name || job.clients.name;
  const groupLine = group?.group_name ? `Grupo: ${group.group_name}\n` : "";
  let message = "";
  if (isCatalogSelection) {
    const isSchoolDesignCatalog = ["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type);
    const catalogItem = isSchoolDesignCatalog
      ? printItems.find((entry) => entry.group_id === item.group_id && entry.item_type === "DIPLOMA") || item
      : item;
    await ensurePrintItemToken(catalogItem);
    const catalogName = isSchoolDesignCatalog ? "diplomas y carpetas" : "paquetes de fotos";
    const followUpText = item.item_type === "PHOTO_PACKAGE"
      ? "Primero elegirá Paquete 1 o Paquete 2 y después foto individual o grupal. Al final indicará la cantidad. El formato no genera costo adicional."
      : isSchoolDesignCatalog
        ? "En el mismo enlace podrá elegir un diploma y una carpeta. Solo verá diseños correspondientes al nivel escolar de su grupo."
        : "Cuando elija una opción, quedará registrada su selección para este grupo.";
    message = `Hola ${contactName} 👋

Ya está listo el catálogo de ${catalogName} para que pueda elegir la opción que más le guste.

Escuela: ${school.school_name || job.clients.name}
${groupLine}Trabajo: ${job.title}

Puede revisar y seleccionar aquí:
${printItemApprovalUrl(catalogItem)}

${followUpText}

Muchas gracias.
Clarisa Rojas Fotografia`;
  } else {
    await ensurePrintItemToken(item);
    message = `Hola ${contactName} 👋

Ya está lista la revisión de: ${item.title}

En este mismo enlace puede revisar el preview, solicitar correcciones o autorizar la pieza para impresión:
${printItemApprovalUrl(item)}

IMPORTANTE:
Una vez autorizada esta pieza para impresión, cualquier cambio adicional solicitado después de la aprobación tendrá costo extra.

Muchas gracias.
Clarisa Rojas Fotografia`;
  }
  const waMeUrl = buildWhatsAppUrl(phone, message);
  currentMessage = message;
  selectedWhatsappUrl = waMeUrl;
  document.querySelector("#whatsappMessage").value = message;
  const nextStatus = item.item_type === "PHOTO_PACKAGE" && groupPackageSelection(item).complete ? "CATALOG_SELECTED" : "SENT_FOR_APPROVAL";
  if (["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type)) {
    const now = new Date().toISOString();
    await Promise.all(printItems
      .filter((entry) => entry.group_id === item.group_id && ["DIPLOMA", "FOLDER_OPTION"].includes(entry.item_type))
      .map((entry) => updatePrintItem(entry.id, { status: entry.status === "CATALOG_SELECTED" ? entry.status : "SENT_FOR_APPROVAL", sent_at: now })));
  } else {
    await updatePrintItem(item.id, { status: nextStatus, sent_at: new Date().toISOString() });
  }
  await supabase.from("message_logs").insert({
    job_id: job.id,
    client_id: job.client_id,
    message_type: "PRINT_ITEM_APPROVAL",
    message_text: message,
    wa_me_url: waMeUrl
  });
  await loadJob();
  openInNewTab(waMeUrl);
}

async function ensurePrintItemToken(item) {
  const expiresAt = Date.parse(item.approval_token_expires_at || "");
  if (item.approval_token && !item.approval_revoked_at && expiresAt > Date.now()) return;

  const token = generateToken(48);
  const expiration = getTokenExpirationDate();
  const { error } = await supabase
    .from("print_items")
    .update({ approval_token: token, approval_token_expires_at: expiration, approval_revoked_at: null })
    .eq("id", item.id);
  if (error) throw error;
  item.approval_token = token;
  item.approval_token_expires_at = expiration;
  item.approval_revoked_at = null;
}

async function authorizeStandardFolder(itemId) {
  const item = printItems.find((entry) => entry.id === itemId);
  if (!canManageAssignments || !item || item.item_type !== "FOLDER_OPTION" || !item.selected_file_id
      || item.status !== "CATALOG_SELECTED" || item.approved_at) {
    showToast("La carpeta ya cambió de estado. Actualiza el trabajo antes de continuar.", "error");
    return;
  }
  const group = schoolGroups.find((entry) => entry.id === item.group_id);
  const designName = item.notes || "el diseño elegido por la maestra";
  const confirmed = confirm(
    `¿Confirmas que ${designName} es la carpeta estándar, sin modificaciones?\n\n`+
    `Se autorizará para impresión sin pedir aprobación a ${group?.teacher_name || "la maestra"}. ` +
    "Si necesita cambios, cancela y continúa con el flujo de revisión."
  );
  if (!confirmed) return;

  const { data, error } = await supabase.from("print_items").update({
    status: "APPROVED_FOR_PRINT",
    approved_at: new Date().toISOString(),
    approved_by_name: currentUser.staffName || "Administración",
    terms_accepted: false
  })
    .eq("id", item.id)
    .eq("status", "CATALOG_SELECTED")
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("La carpeta cambió de estado en otro dispositivo. Actualiza y verifica su situación.");
  showToast("Carpeta estándar autorizada y enviada a pendientes de impresión.", "success");
  await loadJob();
}

function renderDeposits() {
  const generalDeposits = deposits.filter((deposit) => !deposit.group_id).reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0);
  const teacherDeposits = deposits.filter((deposit) => deposit.group_id).reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0);
  const summary = `<div class="deposit-summary"><div><span>Abonos generales</span><strong>${formatMoney(generalDeposits)}</strong></div><div><span>Abonos por maestra</span><strong>${formatMoney(teacherDeposits)}</strong></div><div><span>Total abonado</span><strong>${formatMoney(generalDeposits + teacherDeposits)}</strong></div></div>`;
  document.querySelector("#depositsList").innerHTML = deposits.length ? `${summary}<table class="table"><thead><tr><th>Fecha</th><th>Asignado a</th><th>Monto</th><th>Nota</th><th>Acciones</th></tr></thead><tbody>${deposits.map((deposit) => {
    const assignee = deposit.group_id ? `${deposit.school_groups?.group_name || "Grupo"}${deposit.school_groups?.teacher_name ? ` · ${deposit.school_groups.teacher_name}` : ""}` : "General del trabajo";
    return `<tr><td>${formatDate(deposit.deposit_date)}</td><td>${escapeHtml(assignee)}</td><td>${formatMoney(deposit.amount)}</td><td>${escapeHtml(deposit.notes)}</td><td><button class="btn btn-danger" data-delete-deposit="${deposit.id}">Eliminar</button></td></tr>`;
  }).join("")}</tbody></table>` : `<div class="empty-state">No hay abonos registrados.</div>`;
}

function renderApproval() {
  if (isReadOnlyAssistant) {
    document.querySelector("#approvalCard").innerHTML = `<h2>Aprobación</h2><div class="grid"><p><strong>Estado:</strong><br>${job.approved_at ? "Aprobado" : "Pendiente"}</p><p><strong>Fecha:</strong><br>${formatDateTime(job.approved_at)}</p><p><strong>Nombre:</strong><br>${escapeHtml(job.approval_name)}</p><p><strong>Condiciones aceptadas:</strong><br>${job.approval_terms_accepted ? "Sí" : "No"}</p></div>`;
    return;
  }
  document.querySelector("#approvalCard").innerHTML = `<h2>Aprobación</h2><div class="grid">
    <p><strong>Link público:</strong><br><a href="${approvalUrl()}" target="_blank" rel="noopener">${approvalUrl()}</a></p>
    <p><strong>Estado:</strong><br>${job.approved_at ? "Aprobado" : "Pendiente"}</p>
    <p><strong>Fecha:</strong><br>${formatDateTime(job.approved_at)}</p>
    <p><strong>Link válido hasta:</strong><br>${formatDateTime(job.approval_token_expires_at)}</p>
    <p><strong>Nombre:</strong><br>${escapeHtml(job.approval_name)}</p>
    <p><strong>Condiciones aceptadas:</strong><br>${job.approval_terms_accepted ? "Sí" : "No"}</p>
    <p><strong>Token revocado:</strong><br>${job.approval_revoked_at ? "Sí" : "No"}</p>
  </div>`;
}

function openGalleryForm(groupId = "") {
  document.querySelector("#detailModalTitle").textContent = "Agregar galería";
  const groupField = job.job_type === "SCHOOL_GRADUATION" ? `<div class="form-group"><label>Grupo</label><select class="select" name="group_id" required><option value="">Seleccione</option>${schoolGroups.map((group) => `<option value="${group.id}">${escapeHtml(group.group_name)}${group.teacher_name ? ` · ${escapeHtml(group.teacher_name)}` : ""}</option>`).join("")}</select></div>` : "";
  const typeField = isChristmasJob() ? `<input type="hidden" name="gallery_type" value="STUDENT_GALLERY">` : `<div class="form-group"><label>Tipo</label><select class="select" name="gallery_type">${Object.entries(GALLERY_TYPES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></div>`;
  form.innerHTML = `<div class="form-grid"><div class="form-group"><label>Título</label><input class="input" name="title" required></div>${groupField}${typeField}</div><div class="form-group"><label>Link de Google Photos</label><input class="input" name="google_photos_url" required></div><div class="form-group"><label>Notas</label><textarea class="textarea" name="notes"></textarea></div><input type="hidden" name="form_type" value="gallery"><button class="btn btn-primary" type="submit">Guardar galería</button>`;
  if (form.elements.group_id) form.elements.group_id.value = groupId;
  modal.classList.remove("hidden");
}

function openDepositForm(groupId = "") {
  document.querySelector("#detailModalTitle").textContent = "Agregar abono";
  const groupOptions = schoolGroups.map((group) => `<option value="${group.id}">${escapeHtml(group.group_name)}${group.teacher_name ? ` · ${escapeHtml(group.teacher_name)}` : ""}</option>`).join("");
  form.innerHTML = `<div class="form-grid"><div class="form-group"><label>Asignar abono a</label><select class="select" name="group_id"><option value="">General del trabajo</option>${groupOptions}</select></div><div class="form-group"><label>Monto abonado</label><input class="input" type="number" min="0.01" step="0.01" name="amount" required></div><div class="form-group"><label>Fecha del abono</label><input class="input" type="date" name="deposit_date" value="${today()}" required></div></div><div class="form-group"><label>Nota</label><textarea class="textarea" name="notes"></textarea></div><input type="hidden" name="form_type" value="deposit"><button class="btn btn-primary" type="submit">Guardar abono</button>`;
  form.elements.group_id.value = groupId;
  modal.classList.remove("hidden");
}

function openGroupForm(group = null) {
  document.querySelector("#detailModalTitle").textContent = group ? "Editar grupo" : "Agregar grupo";
  const eventPackageType = SCHOOL_EVENT_PACKAGE_TYPES[job.event_type] || "SCHOOL_GRADUATION";
  const schoolLevel = job.clients.school_profiles?.[0]?.school_level;
  const matchingPackages = packages.filter((pkg) => packageMatchesSchool(pkg, eventPackageType, schoolLevel));
  const legacyPackage = group?.selected_package_id && !matchingPackages.some((pkg) => pkg.id === group.selected_package_id)
    ? { id: group.selected_package_id, name: group.packages?.name || "Paquete actual", price: Number(group.package_quantity) ? Number(group.price) / Number(group.package_quantity) : 0 }
    : null;
  const christmasPackage = isChristmasJob() ? matchingPackages[0] : null;
  const selectedPackageId = isChristmasJob() ? christmasPackage?.id || "" : group?.selected_package_id || "";
  const packageOptions = [...matchingPackages, ...(legacyPackage ? [legacyPackage] : [])]
    .map((pkg) => `<option value="${pkg.id}" data-price="${pkg.price}" data-presentation="${pkg.photo_presentation || ""}" ${pkg.id === selectedPackageId ? "selected" : ""}>${escapeHtml(pkg.name)} - ${formatMoney(pkg.price)}${packagePresentationLabel(pkg.photo_presentation) ? ` · ${escapeHtml(packagePresentationLabel(pkg.photo_presentation))}` : ""}</option>`)
    .join("");
  const packageField = isChristmasJob()
    ? `<div class="form-group"><label>Paquete navideño</label><input class="input" value="${escapeHtml(christmasPackage ? `${christmasPackage.name} - ${formatMoney(christmasPackage.price)}` : "Configure un paquete navideño activo")}" readonly><input type="hidden" name="selected_package_id" value="${selectedPackageId}"></div>`
    : `<div class="form-group"><label>Paquete</label><select class="select" name="selected_package_id"><option value="">Pendiente</option>${packageOptions}</select></div>`;
  const formatOptions = `<option value="">Seleccione</option><option value="GROUP" ${group?.photo_format === "GROUP" ? "selected" : ""}>Foto grupal</option><option value="INDIVIDUAL" ${group?.photo_format === "INDIVIDUAL" ? "selected" : ""}>Foto individual</option>`;
  const photoFormatField = isChristmasJob()
    ? `<div class="form-group"><label>Formato de foto</label><select class="select" name="photo_format">${formatOptions}</select></div>`
    : `<div class="form-group"><label>Presentación seleccionada con el paquete</label><input class="input" name="photo_presentation_label" value="${escapeHtml(packagePresentationLabel(group?.packages?.photo_presentation) || "Se determina al elegir el paquete")}" readonly><input type="hidden" name="photo_format" value="${group?.photo_format || ""}"></div>`;
  form.innerHTML = `<div class="form-grid"><div class="form-group"><label>Grupo</label><input class="input" name="group_name" required value="${escapeHtml(group?.group_name || "")}" placeholder="6to A"></div><div class="form-group"><label>Maestra</label><input class="input" name="teacher_name" value="${escapeHtml(group?.teacher_name || "")}"></div><div class="form-group"><label>WhatsApp maestra</label><input class="input" name="teacher_phone" value="${escapeHtml(group?.teacher_phone || "")}"></div>${packageField}${photoFormatField}<div class="form-group"><label>Cantidad de paquetes</label><input class="input" type="number" min="0" name="package_quantity" value="${group?.package_quantity || 0}"></div><div class="form-group"><label>Total grupo</label><input class="input" type="number" min="0" step="0.01" name="price" value="${group?.price || 0}" ${isChristmasJob() ? "readonly" : ""}></div></div><div class="form-group"><label>Notas</label><textarea class="textarea" name="notes">${escapeHtml(group?.notes || "")}</textarea></div><input type="hidden" name="group_id" value="${group?.id || ""}"><input type="hidden" name="form_type" value="school_group"><button class="btn btn-primary" type="submit">Guardar grupo</button>`;
  const updateFormatRequirement = () => {
    if (isChristmasJob()) {
      form.photo_format.required = Boolean(form.selected_package_id.value);
      if (!form.selected_package_id.value) form.photo_format.value = "";
      return;
    }
    const selected = form.selected_package_id.selectedOptions?.[0];
    const presentation = selected?.dataset.presentation;
    form.photo_format.value = presentation === "BASTIDOR" ? "INDIVIDUAL" : presentation === "GROUP_INDIVIDUAL" ? "GROUP" : "";
    if (form.photo_presentation_label) form.photo_presentation_label.value = packagePresentationLabel(presentation) || "El paquete seleccionado no tiene presentación configurada";
  };
  const updateGroupPrice = () => {
    const selected = form.selected_package_id.selectedOptions?.[0];
    const packagePrice = Number(isChristmasJob() ? christmasPackage?.price || 0 : selected?.dataset.price || 0);
    const quantity = Number(form.package_quantity.value || 0);
    if (quantity >= 0) form.price.value = packagePrice * quantity;
    updateFormatRequirement();
  };
  form.selected_package_id.addEventListener?.("change", updateGroupPrice);
  updateFormatRequirement();
  form.package_quantity.addEventListener("input", updateGroupPrice);
  form.price.readOnly = true;
  modal.classList.remove("hidden");
}

function openAssignmentForm(item) {
  const assignment = assignments.find((entry) => entry.print_item_id === item.id);
  const group = schoolGroups.find((entry) => entry.id === item.group_id);
  const label = `${getPrintItemTypeLabel(item.item_type)}${group ? ` - ${group.group_name}` : ""}`;
  document.querySelector("#detailModalTitle").textContent = "Asignar editor";
  form.innerHTML = `<div class="form-group"><label>Pieza</label><input class="input" value="${escapeHtml(label)}" readonly></div><div class="form-group"><label>Editor</label><select class="select" name="assigned_to" required><option value="">Seleccione</option>${editors.map((editor) => `<option value="${editor.user_id}" ${editor.user_id === assignment?.assigned_to ? "selected" : ""}>${escapeHtml(editor.display_name)}</option>`).join("")}</select></div><div class="form-group"><label>Indicaciones internas</label><textarea class="textarea" name="internal_brief" placeholder="Describe únicamente el trabajo que debe realizar.">${escapeHtml(assignment?.internal_brief || "")}</textarea></div><input type="hidden" name="print_item_id" value="${item.id}"><input type="hidden" name="display_label" value="${escapeHtml(label)}"><input type="hidden" name="form_type" value="assignment"><button class="btn btn-primary" type="submit">Guardar asignación</button>`;
  modal.classList.remove("hidden");
}

function openR2FileForm() {
  document.querySelector("#detailModalTitle").textContent = "Registrar archivo R2";
  const itemOptions = printItems.length ? `<div class="form-group"><label>Pieza de impresión</label><select class="select" name="print_item_id"><option value="">Sin pieza</option>${printItems.map((item) => `<option value="${item.id}">${escapeHtml(item.title)}</option>`).join("")}</select></div>` : "";
  form.innerHTML = `<div class="alert alert-warning">Suba primero el archivo al bucket privado de Cloudflare R2. Aquí registre la ruta exacta del objeto, por ejemplo <code>trabajos/${escapeHtml(jobId)}/preview/foto-001.jpg</code> o <code>trabajos/${escapeHtml(jobId)}/print/final.zip</code>.</div><div class="form-grid">${itemOptions}<div class="form-group"><label>Tipo de archivo</label><select class="select" name="file_type">${Object.entries(R2_FILE_TYPES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></div><div class="form-group"><label>Nombre visible</label><input class="input" name="file_name" placeholder="foto-001.jpg" required></div></div><div class="form-group"><label>R2 key</label><input class="input" name="r2_key" placeholder="trabajos/${escapeHtml(jobId)}/preview/foto-001.jpg" required></div><div class="form-grid"><div class="form-group"><label>Content type</label><input class="input" name="content_type" placeholder="image/jpeg o application/zip"></div><div class="form-group"><label>Tamaño en bytes</label><input class="input" type="number" min="0" step="1" name="size_bytes"></div></div><div class="form-group"><label>Notas</label><textarea class="textarea" name="notes"></textarea></div><input type="hidden" name="form_type" value="r2_file"><button class="btn btn-primary" type="submit">Registrar archivo</button>`;
  modal.classList.remove("hidden");
}

function openR2ShareLinkForm() {
  document.querySelector("#detailModalTitle").textContent = "Generar link R2";
  const previewCount = r2Files.filter((file) => file.file_type === "TEACHER_PREVIEW").length;
  const printCount = r2Files.filter((file) => file.file_type === "PRINT_HIGH_RES").length;
  form.innerHTML = `<div class="alert alert-warning">Antes de generar el link confirme que ya existen archivos del tipo correcto. Preview maestra: ${previewCount}. Alta calidad imprenta: ${printCount}.</div><div class="form-grid"><div class="form-group"><label>Tipo de link</label><select class="select" name="link_type"><option value="TEACHER_PREVIEW">Preview para maestra</option><option value="PRINT_DOWNLOAD">Descarga para imprenta</option></select></div><div class="form-group"><label>Expira</label><input class="input" type="datetime-local" name="expires_at" value="${defaultR2Expiry(3)}" required></div></div><input type="hidden" name="form_type" value="r2_share_link"><button class="btn btn-primary" type="submit">Generar link</button>`;
  modal.classList.remove("hidden");
}

async function loadLogs() {
  const { data } = await supabase.from("message_logs").select("*").eq("job_id", jobId).order("created_at", { ascending: false });
  document.querySelector("#messageLogs").innerHTML = (data || []).length ? `<table class="table"><tbody>${data.map((log) => `<tr><td>${formatDateTime(log.created_at)}</td><td>${escapeHtml(log.message_type)}</td><td><a href="${escapeHtml(log.wa_me_url)}" target="_blank" rel="noopener">Abrir</a></td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">No hay mensajes generados.</div>`;
}

async function requestGalleryLinkIfNeeded(nextStatus) {
  if (nextStatus !== "GALLERY_READY") return true;
  if (isChristmasJob()) return true;
  const hasActiveGallery = galleries.some((gallery) => gallery.is_active && gallery.google_photos_url);
  if (hasActiveGallery) return true;

  const galleryUrl = prompt("Pegue el link compartido de Google Photos para enviar al cliente por WhatsApp:");
  if (!galleryUrl) {
    showToast("Debe agregar el link de Google Photos para marcar la galería como lista.", "error");
    return false;
  }

  await createGallery(jobId, {
    title: job.job_type === "SCHOOL_GRADUATION" ? "Galería para revisión" : "Galería principal",
    gallery_type: job.job_type === "SCHOOL_GRADUATION" ? "STUDENT_GALLERY" : "GENERAL",
    google_photos_url: galleryUrl.trim(),
    notes: "Link agregado al marcar galería lista.",
    is_active: true
  });
  galleries = await getGalleriesByJob(jobId);
  showToast("Link de Google Photos guardado.");
  return true;
}

async function offerWhatsappAfterGalleryReady(nextStatus) {
  if (nextStatus !== "GALLERY_READY") return;
  const phone = document.querySelector("#whatsappPhone")?.value;
  const result = await generateAndLogWhatsAppMessage(jobId, phone);
  currentMessage = result.message;
  selectedWhatsappUrl = result.waMeUrl;
  document.querySelector("#whatsappMessage").value = currentMessage;
  showToast("Mensaje de WhatsApp generado.");
  await loadLogs();
  openInNewTab(selectedWhatsappUrl);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formToObject(form);
  try {
    if (data.form_type === "gallery") await createGallery(jobId, { title: data.title, group_id: data.group_id || null, gallery_type: data.gallery_type, google_photos_url: data.google_photos_url, notes: data.notes || null, is_active: true });
    if (data.form_type === "deposit") await createDeposit(jobId, { group_id: data.group_id || null, amount: Number(data.amount), deposit_date: data.deposit_date, notes: data.notes || null });
    if (data.form_type === "assignment") {
      if (!canManageAssignments) throw new Error("Solo una propietaria puede asignar tareas.");
      await saveAssignment({
        print_item_id: data.print_item_id,
        assigned_to: data.assigned_to,
        display_label: data.display_label,
        internal_brief: data.internal_brief || null
      });
    }
    if (data.form_type === "school_group") {
      const christmasPackage = isChristmasJob() ? packages.filter((pkg) => pkg.package_type === "SCHOOL_CHRISTMAS") : [];
      if (isChristmasJob() && christmasPackage.length !== 1) throw new Error("Configure exactamente un paquete navideño activo en Paquetes.");
      const packagePrice = Number(christmasPackage[0]?.price || 0);
      const payload = {
        group_name: data.group_name.trim(),
        teacher_name: data.teacher_name || null,
        teacher_phone: data.teacher_phone || null,
        selected_package_id: isChristmasJob() ? christmasPackage[0].id : data.selected_package_id || null,
        photo_format: (isChristmasJob() ? christmasPackage[0].id : data.selected_package_id) ? data.photo_format || null : null,
        package_quantity: Number(data.package_quantity || 0),
        price: isChristmasJob() ? packagePrice * Number(data.package_quantity || 0) : Number(data.price || 0),
        notes: data.notes || null,
        sort_order: data.group_id ? schoolGroups.find((entry) => entry.id === data.group_id)?.sort_order || 0 : schoolGroups.length + 1
      };
      const group = data.group_id ? await updateSchoolGroup(data.group_id, payload) : await createSchoolGroup(jobId, payload);
      if (!isChristmasJob()) await ensureDefaultPrintItems(jobId, group.id);
    }
    if (data.form_type === "r2_file") await createR2File(jobId, { print_item_id: data.print_item_id || null, file_type: data.file_type, r2_key: data.r2_key.trim(), file_name: data.file_name.trim(), content_type: data.content_type || null, size_bytes: data.size_bytes ? Number(data.size_bytes) : null, notes: data.notes || null });
    if (data.form_type === "r2_share_link") {
      const requiredFileType = data.link_type === "PRINT_DOWNLOAD" ? "PRINT_HIGH_RES" : "TEACHER_PREVIEW";
      const hasRequiredFiles = r2Files.some((file) => file.file_type === requiredFileType);
      if (!hasRequiredFiles) {
        showToast(data.link_type === "PRINT_DOWNLOAD" ? "Primero suba un archivo como Alta calidad imprenta." : "Primero suba un archivo como Preview maestra.", "error");
        return;
      }
      const expiresAt = new Date(data.expires_at).toISOString();
      const link = await createR2ShareLink(jobId, data.link_type, expiresAt);
      const url = r2ShareUrl(link);
      let copied = true;
      try {
        await copyToClipboard(url);
      } catch {
        copied = false;
        console.warn("No se pudo copiar automáticamente el link R2.");
      }
      showToast(copied ? "Link generado y copiado." : "Link generado.");
    }
    modal.classList.add("hidden");
    if (data.form_type !== "r2_share_link") showToast(data.form_type === "deposit" ? "Abono registrado." : data.form_type === "assignment" ? "Editor asignado." : data.form_type === "r2_file" ? "Archivo R2 registrado." : data.form_type === "school_group" ? "Grupo guardado." : "Galería guardada.");
    loadJob();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo guardar la información.", "error");
  }
});

document.addEventListener("click", async (event) => {
  if (isReadOnlyAssistant && !event.target.closest("[data-preview-r2-file], [data-open-catalog-file]")) return;
  try {
    const connectDiplomaCanva = event.target.closest("[data-connect-diploma-canva]");
    if (connectDiplomaCanva) {
      connectDiplomaCanva.disabled = true;
      const { url } = await callDiplomaCanva("connect");
      const authorization = new URL(url);
      if (authorization.origin !== "https://www.canva.com" || authorization.pathname !== "/api/oauth/authorize") throw new Error("Destino de autorización no válido.");
      diplomaCanvaAuthUrl = authorization.href;
      await loadJob();
      if (diplomaCanvaWatch) clearInterval(diplomaCanvaWatch);
      let checks = 0;
      diplomaCanvaWatch = setInterval(async () => {
        if (document.visibilityState !== "visible") return;
        checks += 1;
        try {
          const state = await callDiplomaCanva("status");
          if (state.connected) {
            clearInterval(diplomaCanvaWatch);
            diplomaCanvaWatch = null;
            diplomaCanvaAuthUrl = "";
            await loadJob();
          } else if (checks >= 100) {
            clearInterval(diplomaCanvaWatch);
            diplomaCanvaWatch = null;
          }
        } catch (error) {
          diplomaAutofillStatus = error.message || "No se pudo revisar la conexión con Canva.";
        }
      }, 3000);
      return;
    }
    const catalogButton = event.target.closest("[data-open-catalog-file]");
    if (event.target.matches("[data-close-modal]")) modal.classList.add("hidden");
    if (event.target.matches("#newSchoolGroupBtn")) openGroupForm();
    if (event.target.dataset.assignEditor) {
      const item = printItems.find((entry) => entry.id === event.target.dataset.assignEditor);
      if (item) openAssignmentForm(item);
    }
    if (event.target.dataset.editGroup) openGroupForm(schoolGroups.find((group) => group.id === event.target.dataset.editGroup));
    if (event.target.dataset.deleteGroup && confirm("¿Eliminar este grupo y sus validaciones?")) {
      await deleteSchoolGroup(event.target.dataset.deleteGroup);
      showToast("Grupo eliminado.");
      await loadJob();
      return;
    }
    if (event.target.dataset.groupDeposit) openDepositForm(event.target.dataset.groupDeposit);
    if (event.target.dataset.groupGallery) openGalleryForm(event.target.dataset.groupGallery);
    if (event.target.matches("#newGalleryBtn")) openGalleryForm();
    if (event.target.matches("#sendTeacherPreviewWhatsappBtn")) await sendTeacherPreviewWhatsapp();
    if (event.target.dataset.sendGalleryWhatsapp) await sendChristmasGalleryWhatsapp(event.target.dataset.sendGalleryWhatsapp);
    if (event.target.dataset.sendSchoolDesignCatalog) await sendPrintItemWhatsapp(event.target.dataset.sendSchoolDesignCatalog);
    if (event.target.dataset.sendPrintItem) await sendPrintItemWhatsapp(event.target.dataset.sendPrintItem);
    if (event.target.dataset.authorizeStandardFolder) await authorizeStandardFolder(event.target.dataset.authorizeStandardFolder);
    const templateOption = event.target.closest("[data-admin-template-select]");
    if (templateOption) {
      const itemId = templateOption.dataset.adminTemplateSelect;
      const picker = document.querySelector(`[data-admin-catalog-choice="${itemId}"]`);
      picker.value = templateOption.dataset.templateId;
      document.querySelector(`[data-admin-save-catalog="${itemId}"]`).disabled = false;
      const linkButton = document.querySelector(`[data-link-autofill="${itemId}"]`);
      if (linkButton) linkButton.disabled = false;
      document.querySelectorAll(`[data-admin-template-select="${itemId}"]`).forEach((option) => {
        const selected = option.dataset.templateId === picker.value;
        option.classList.toggle("is-selected", selected);
        option.setAttribute("aria-pressed", String(selected));
      });
    }
    const linkButton = event.target.closest("[data-link-autofill]");
    if (linkButton) {
      const item = printItems.find((entry) => entry.id === linkButton.dataset.linkAutofill);
      const picker = item && document.querySelector(`[data-admin-catalog-choice="${item.id}"]`);
      const template = diplomaTemplates.find((entry) => entry.id === picker?.value);
      if (!canManageAssignments || !item || item.item_type !== "DIPLOMA" || item.approved_at || lockedCatalogStatuses.includes(item.status) || !template || !diplomaCanvaLinks.has(item.selected_file_id) || selectedCanvaReferences.has(item.selected_file_id) || diplomaCanvaLoadFailed) return;
      const level = job.clients.school_profiles?.[0]?.school_level;
      linkButton.disabled = true;
      try {
        await callDiplomaCanva("prepare", { design: template.id, school_level: level });
        await saveCanvaReference(template, level, autofillLinkKey(item.selected_file_id));
        showToast("Plantilla vinculada. La elección de la maestra no cambió.", "success");
        await loadJob();
      } finally {
        linkButton.disabled = false;
      }
      return;
    }
    if (event.target.dataset.adminSaveCatalog) {
      const item = printItems.find((entry) => entry.id === event.target.dataset.adminSaveCatalog);
      const picker = item && document.querySelector(`[data-admin-catalog-choice="${item.id}"]`);
      const isDiploma = item?.item_type === "DIPLOMA";
      const templates = isDiploma ? diplomaTemplates : folderTemplates;
      const template = templates.find((entry) => entry.id === picker?.value);
      if (!canManageAssignments || !item || !template || item.approved_at || lockedCatalogStatuses.includes(item.status) || !["DIPLOMA", "FOLDER_OPTION"].includes(item.item_type)) {
        showToast("Selecciona un diseño activo disponible para esta pieza.", "error");
        return;
      }
      const saveButton = event.target;
      saveButton.disabled = true;
      try {
        const selectedId = isDiploma ? await saveCanvaReference(template, job.clients.school_profiles?.[0]?.school_level) : template.id;
        await updatePrintItem(item.id, {
          selected_file_id: selectedId,
          status: "CATALOG_SELECTED",
          notes: `${item.item_type === "DIPLOMA" ? "Diploma" : "Carpeta"} seleccionado por administración: ${template.name}`
        });
      } finally {
        saveButton.disabled = false;
      }
      showToast(`${item.item_type === "DIPLOMA" ? "Diploma" : "Carpeta"} seleccionado por administración.`, "success");
      await loadJob();
    }
    if (catalogButton) {
      const [table, fileId] = catalogButton.dataset.openCatalogFile.split(":");
      openInNewTab(await getCatalogFileUrl(table, fileId));
    }
    if (event.target.matches("#newDepositBtn")) openDepositForm();
    if (event.target.matches("#newR2FileBtn")) openR2FileForm();
    if (event.target.matches("#newR2ShareLinkBtn")) openR2ShareLinkForm();
    if (event.target.matches("#copyApprovalBtn")) copyToClipboard(approvalUrl());
    if (event.target.matches("#openApprovalBtn")) openInNewTab(approvalUrl());
    if (event.target.matches("#deleteJobBtn")) {
      const confirmed = confirm(`¿Está seguro de eliminar el trabajo "${job.title}"? También se eliminarán sus galerías, abonos, aprobaciones y mensajes.`);
      if (!confirmed) return;
      const { error } = await supabase.from("jobs").delete().eq("id", jobId);
      if (error) {
        console.error(error);
        showToast("No se pudo eliminar el trabajo.", "error");
        return;
      }
      showToast("Trabajo eliminado.");
      window.location.href = "jobs.html";
      return;
    }
    if (event.target.matches("#saveStatusBtn")) {
      const nextStatus = document.querySelector("#statusSelect").value;
      const canContinue = await requestGalleryLinkIfNeeded(nextStatus);
      if (!canContinue) return;
      await supabase.from("jobs").update({ status: nextStatus }).eq("id", jobId);
      showToast("Trabajo actualizado.");
      await loadJob();
      await offerWhatsappAfterGalleryReady(nextStatus);
    }
    if (event.target.matches("#regenerateTokenBtn") && confirm("¿Regenerar el token de aprobación?")) {
      await supabase.from("jobs").update({ approval_token: generateToken(48), approval_token_expires_at: getTokenExpirationDate(), approval_revoked_at: null }).eq("id", jobId);
      showToast("Token regenerado.");
      loadJob();
    }
    if (event.target.matches("#revokeTokenBtn") && confirm("¿Revocar este link de aprobación?")) {
      await supabase.from("jobs").update({ approval_revoked_at: new Date().toISOString() }).eq("id", jobId);
      showToast("Token revocado.");
      loadJob();
    }
    if (event.target.dataset.deactivateGallery) {
      await deactivateGallery(event.target.dataset.deactivateGallery);
      showToast("Galería desactivada.");
      loadJob();
    }
    if (event.target.dataset.deleteDeposit && confirm("¿Eliminar este abono?")) {
      await deleteDeposit(event.target.dataset.deleteDeposit);
      showToast("Abono eliminado.");
      loadJob();
    }
    if (event.target.dataset.deleteR2File && confirm("¿Eliminar este archivo? Se borrará del panel y también de Cloudflare R2.")) {
      await deleteR2File(event.target.dataset.deleteR2File);
      showToast("Archivo eliminado de R2.");
      loadJob();
    }
    if (event.target.dataset.copyR2Link) {
      await copyToClipboard(event.target.dataset.copyR2Link);
      showToast("Link copiado.");
    }
    const previewButton = event.target.closest("[data-preview-r2-file]");
    if (previewButton) {
      openInNewTab(await getAdminFileUrl(previewButton.dataset.previewR2File));
    }
    if (event.target.dataset.openR2File) {
      await downloadAdminFile(event.target.dataset.openR2File);
    }
    if (event.target.dataset.revokeR2Link && confirm("¿Revocar este link?")) {
      await revokeR2ShareLink(event.target.dataset.revokeR2Link);
      showToast("Link revocado.");
      loadJob();
    }
    if (event.target.matches("#generateWhatsappBtn")) {
      const phone = document.querySelector("#whatsappPhone")?.value;
      const result = await generateAndLogWhatsAppMessage(jobId, phone);
      currentMessage = result.message;
      selectedWhatsappUrl = result.waMeUrl;
      document.querySelector("#whatsappMessage").value = currentMessage;
      showToast("Mensaje generado.");
      loadLogs();
      loadJob();
    }
    if (event.target.matches("#copyWhatsappBtn") && currentMessage) copyToClipboard(currentMessage);
    if (event.target.matches("#openWhatsappBtn") && selectedWhatsappUrl) openInNewTab(selectedWhatsappUrl);
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo completar la acción.", "error");
  }
});

document.addEventListener("change", async (event) => {
  try {
    if (event.target.dataset.itemFileInput) {
      await uploadPrintItemFiles(event.target.dataset.itemFileInput, event.target.dataset.fileType || "TEACHER_PREVIEW", Array.from(event.target.files || []));
      event.target.value = "";
      return;
    }
    if (event.target.dataset.printItemStatus) {
      await updatePrintItem(event.target.dataset.printItemStatus, { status: event.target.value });
      showToast("Pieza actualizada.");
      await loadJob();
    }
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo actualizar la pieza.", "error");
  }
});

if (!jobId) {
  document.querySelector(".container").innerHTML = `<div class="alert alert-error">No se encontró el trabajo.</div>`;
} else {
  loadJob().catch((error) => { console.error(error); showToast(`No se pudo cargar el trabajo: ${error.message || "error desconocido"}`, "error"); });
}
