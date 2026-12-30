import { requireAuth } from "./auth.js?v=20261119-assistant-role";
import { supabase } from "./supabase.js?v=20261130-or-filter-fix";
import { deletePackageImage, getCatalogFileUrl, getPackageImages, getPackageThumbnailUrl, uploadPackageImage } from "./catalog.js?v=20261128-package-thumbnails";
import { PACKAGE_TYPES } from "./constants.js";
import { bindFileDropzone, escapeHtml, formToObject, showToast } from "./utils.js?v=20261019-package-image-delete";
import { formatMoney } from "./formatters.js";
import { PACKAGE_LEVELS } from "./package-levels.js";

const currentUser = await requireAuth(["owner", "assistant"]);
const canManage = currentUser?.staffRole === "owner";
document.querySelector("#newPackageBtn").hidden = !canManage;
if (!canManage) document.querySelector("#packageModal")?.remove();
let packages = [];
let packageImages = [];
let editingPackage = null;
const modal = document.querySelector("#packageModal");
const form = document.querySelector("#packageForm");
const extrasDialog = document.querySelector("#packageExtrasDialog");
const extrasForm = document.querySelector("#packageExtrasForm");
const extrasStatus = document.querySelector("#packageExtrasStatus");
const photoQuantities = [1, 5, 10, 20];
const extraLabel = (quantity) => quantity === 1 ? "1 foto extra" : `${quantity} fotos extra`;
let extrasPackageId = null;
const options = (selected = "") => Object.entries(PACKAGE_TYPES).map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("");
const schoolCatalogTypes = ["SCHOOL_GRADUATION", "SCHOOL_MEMORY"];
const packageTierLabels = { SMALL: "Paquete 1", LARGE: "Paquete 2" };
const packagePresentationLabels = { BASTIDOR: "Foto individual", GROUP_INDIVIDUAL: "Foto grupal" };
const packageSections = [
  { type: "SCHOOL_GRADUATION", title: "Graduaciones escolares", description: "Solo se mostrarán a los grupos de trabajos de graduación." },
  { type: "SCHOOL_MEMORY", title: "Fotografía de recuerdo", description: "Solo se mostrarán a los grupos de trabajos de fotografía de recuerdo." },
  { type: "SCHOOL_CHRISTMAS", title: "Fotografía navideña", description: "Paquete único que se asigna automáticamente a cada grupo navideño." },
  { type: "PHOTO_SESSION", title: "Sesiones particulares", description: "Catálogo reservado para trabajos particulares." },
  { type: "GENERAL", title: "Sin clasificar", description: "Estos paquetes no se muestran a escuelas. Edítelos y asígneles una categoría para utilizarlos." }
];

function isSchoolCatalog(type) {
  return schoolCatalogTypes.includes(type);
}

function packageName(tier, presentation) {
  return [packageTierLabels[tier], packagePresentationLabels[presentation]].filter(Boolean).join(" · ");
}

function packageDisplayName(item) {
  return isSchoolCatalog(item.package_type) && item.package_tier && item.photo_presentation
    ? packageName(item.package_tier, item.photo_presentation)
    : item.name;
}

function renderForm(item = {}) {
  form.innerHTML = `
    <div class="form-grid">
      <div class="form-group"><label>Nombre</label><input class="input" name="name" required value="${escapeHtml(item.name)}"></div>
      <div class="form-group"><label>Tipo de paquete</label><select class="select" name="package_type" required>${options(item.package_type || "GENERAL")}</select></div>
      <div class="form-group" id="packageLevelField"><label>Nivel escolar</label><select class="select" name="school_level"><option value="">Seleccione</option>${Object.entries(PACKAGE_LEVELS).map(([value, label]) => `<option value="${value}" ${item.school_level === value ? "selected" : ""}>${label}</option>`).join("")}</select></div>
      <div class="form-group" id="packageTierField"><label>Paquete que verá la maestra</label><select class="select" name="package_tier"><option value="">No aplica</option><option value="SMALL" ${item.package_tier === "SMALL" ? "selected" : ""}>Paquete 1</option><option value="LARGE" ${item.package_tier === "LARGE" ? "selected" : ""}>Paquete 2</option></select></div>
      <div class="form-group" id="packagePresentationField"><label>Formato que verá la maestra</label><select class="select" name="photo_presentation"><option value="">Seleccione</option><option value="BASTIDOR" ${item.photo_presentation === "BASTIDOR" ? "selected" : ""}>Foto individual</option><option value="GROUP_INDIVIDUAL" ${item.photo_presentation === "GROUP_INDIVIDUAL" ? "selected" : ""}>Foto grupal</option></select></div>
      <div class="form-group"><label>Precio</label><input class="input" type="number" min="0" step="0.01" name="price" required value="${item.price ?? 0}"></div>
      <div class="form-group"><label>Activo</label><select class="select" name="is_active"><option value="true" ${item.is_active !== false ? "selected" : ""}>Sí</option><option value="false" ${item.is_active === false ? "selected" : ""}>No</option></select></div>
    </div>
    <div class="form-group"><label>Descripción</label><textarea class="textarea" name="description">${escapeHtml(item.description)}</textarea></div>
    <button class="btn btn-primary" type="submit">Guardar paquete</button>`;
  const updateLevel = () => {
    const graduation = form.package_type.value === "SCHOOL_GRADUATION";
    const schoolCatalog = isSchoolCatalog(form.package_type.value);
    form.school_level.required = graduation;
    document.querySelector("#packageLevelField").hidden = !graduation;
    document.querySelector("#packageTierField").hidden = !schoolCatalog;
    document.querySelector("#packagePresentationField").hidden = !schoolCatalog;
    form.package_tier.required = schoolCatalog;
    form.photo_presentation.required = schoolCatalog;
    const nameInput = form.elements.namedItem("name");
    nameInput.readOnly = schoolCatalog;
    if (schoolCatalog) {
      nameInput.value = packageName(form.package_tier.value, form.photo_presentation.value);
    }
  };
  form.package_type.addEventListener("change", updateLevel);
  form.package_tier.addEventListener("change", updateLevel);
  form.photo_presentation.addEventListener("change", updateLevel);
  updateLevel();
}

function renderPackageImage(image) {
  const label = escapeHtml(image.file_name || "imagen del paquete");
  return `<div class="catalog-thumb-wrap package-thumb">
    <button class="catalog-thumb" data-open-catalog-file="package_images:${image.id}" type="button" aria-label="Ver ${label}">
      <span data-catalog-thumb="${image.id}" role="status">Cargando…</span>
    </button>
    ${canManage ? `<button class="catalog-thumb-delete" type="button" data-delete-package-image="${image.id}" aria-label="Quitar ${label}" title="Quitar imagen">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M19 6v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6m3 0V3h8v3m-6 4v7m4-7v7"/></svg>
    </button>` : ""}
  </div>`;
}

async function manageExtras(action, args = {}) {
  const { data, error } = await supabase.rpc("particulares_extras_admin", { action, args });
  if (error) throw error;
  return data;
}

async function openExtras(packageId = null) {
  const item = packageId && packages.find(pkg => pkg.id === packageId && pkg.package_type === "PHOTO_SESSION");
  if (packageId && !item) return;
  extrasPackageId = packageId;
  document.querySelector("#packageExtrasTitle").textContent = item ? `Fotos extra · ${item.name}` : "Precios de fotos extra";
  extrasForm.replaceChildren();
  extrasStatus.textContent = "Cargando…";
  extrasDialog.showModal();
  try {
    const data = await manageExtras("list");
    if (!extrasDialog.open || extrasPackageId !== packageId) return;
    const prices = new Map(data.prices.map(price => [price.quantity, price.amount_cents]));
    const selected = new Set(data.links.filter(link => link.package_id === packageId).map(link => link.quantity));
    extrasForm.innerHTML = `<div class="form-grid">${photoQuantities.map(quantity => {
      const cents = prices.get(quantity);
      return item
        ? `<label class="form-group"><span><input type="checkbox" name="extra" value="${quantity}" ${selected.has(quantity) ? "checked" : ""}> ${extraLabel(quantity)}</span><span class="muted">${cents == null ? "Sin precio" : formatMoney(cents / 100)}</span></label>`
        : `<label class="form-group"><span>${extraLabel(quantity)} · MXN</span><input class="input" name="price-${quantity}" type="number" min="0.01" max="999999.99" step="0.01" value="${cents == null ? "" : (cents / 100).toFixed(2)}" placeholder="Sin precio"></label>`;
    }).join("")}</div><button type="submit" class="btn btn-primary">${item ? "Guardar extras del paquete" : "Guardar precios"}</button>`;
    extrasStatus.textContent = "";
  } catch {
    extrasStatus.textContent = "No se pudo cargar el catálogo de extras.";
  }
}

extrasForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canManage) return;
  const data = new FormData(extrasForm);
  const button = event.submitter;
  button.disabled = true;
  const action = extrasPackageId ? "set-package-extras" : "save-prices";
  const args = extrasPackageId
    ? { package_id: extrasPackageId, quantities: data.getAll("extra").map(Number) }
    : { prices: photoQuantities.map(quantity => {
        const value = data.get(`price-${quantity}`);
        return { quantity, amount_cents: value === "" ? null : Math.round(Number(value) * 100) };
      }) };
  try {
    await manageExtras(action, args);
    extrasDialog.close();
    showToast("Configuración de extras guardada.");
  } catch {
    extrasStatus.textContent = "No se pudieron guardar los extras. Revisa los importes e intenta de nuevo.";
  } finally {
    button.disabled = false;
  }
});

function renderPackageCard(item) {
  const images = packageImages.filter((image) => image.package_id === item.id);
  return `<article class="catalog-card"><div class="catalog-card-header"><div><h3>${escapeHtml(packageDisplayName(item))}</h3><p class="muted">${formatMoney(item.price)}</p></div><span class="badge">${item.is_active ? "Activo" : "Inactivo"}</span></div><p class="package-description">${escapeHtml(item.description || "")}</p><div class="catalog-thumbs">${images.length ? images.map((image) => `${renderPackageImage(image)}`).join("") : `<div class="empty-state compact-empty">Sin imágenes</div>`}</div>${canManage ? `<div class="mini-dropzone package-image-dropzone" tabindex="0" data-package-dropzone="${item.id}"><strong>Subir imagen(es)</strong><span>Arrastre aquí o haga clic</span><input type="file" accept="image/*" multiple hidden data-package-upload="${item.id}"></div><div class="actions"><button class="btn" data-edit="${item.id}">Editar</button>${item.package_type === "PHOTO_SESSION" ? `<button class="btn" data-link-extras="${item.id}">Vincular fotos extra</button>` : ""}<button class="btn btn-danger" data-deactivate="${item.id}">Desactivar</button></div>` : ""}</article>`;
}

function render() {
  const search = document.querySelector("#searchInput").value.toLowerCase();
  const active = document.querySelector("#activeFilter").value;
  const visiblePackages = packages.filter((item) => (!search || `${item.name} ${packageDisplayName(item)}`.toLowerCase().includes(search)) && (active === "" || String(item.is_active) === active));
  const sections = packageSections.map((section) => {
    const items = visiblePackages.filter((item) => item.package_type === section.type);
    if (section.type === "SCHOOL_GRADUATION") {
      return `<section class="package-category"><h2>Graduaciones escolares</h2>${[...Object.entries(PACKAGE_LEVELS), ["", "Sin nivel asignado"]].map(([level, label]) => {
        const levelItems = items.filter((item) => (item.school_level || "") === level);
        return `<section class="catalog-subsection"><div class="page-header"><h3>${label}</h3>${level ? `<button class="btn" data-new-package-type="SCHOOL_GRADUATION" data-level="${level}">Agregar paquete</button>` : ""}</div>${levelItems.length ? `<div class="catalog-grid">${levelItems.map(renderPackageCard).join("")}</div>` : '<div class="empty-state compact-empty">Sin paquetes</div>'}</section>`;
      }).join("")}</section>`;
    }
    return `<section class="package-category" data-package-category="${section.type}"><div class="package-category-header"><div><h2>${section.title}</h2><p class="muted">${section.description}</p></div><button class="btn" type="button" data-new-package-type="${section.type}">Agregar paquete</button></div>${canManage && section.type === "PHOTO_SESSION" ? '<div class="actions"><button type="button" class="btn" data-edit-extra-prices>Precios de fotos extra</button></div>' : ""}${items.length ? `<div class="catalog-grid">${items.map(renderPackageCard).join("")}</div>` : `<div class="empty-state compact-empty">No hay paquetes en esta categoría.</div>`}</section>`;
  }).join("");
  document.querySelector("#packagesTable").innerHTML = `<div class="package-categories">${sections}</div>`;
  bindPackageDropzones();
  hydrateCatalogThumbs();
}

function bindPackageDropzones() {
  document.querySelectorAll("[data-package-dropzone]").forEach((dropzone) => {
    const packageId = dropzone.dataset.packageDropzone;
    const input = dropzone.querySelector("[data-package-upload]");
    bindFileDropzone(dropzone, input, (files) => uploadPackageFiles(packageId, files, input));
  });
}

async function uploadPackageFiles(packageId, files, input) {
  if (!files.length) return;
  try {
    for (const file of files) await uploadPackageImage(packageId, file);
    showToast(files.length === 1 ? "Imagen del paquete subida." : "Imágenes del paquete subidas.");
    await load();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo subir la imagen.", "error");
  } finally {
    if (input) input.value = "";
  }
}

async function load() {
  const { data, error } = await supabase.from("packages").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  packages = data || [];
  packageImages = [];
  render();
  try {
    packageImages = await getPackageImages();
    render();
  } catch (error) {
    console.error("No se pudieron cargar las imágenes del catálogo:", error);
    showToast("Los paquetes cargaron, pero no sus imágenes. Puede administrarlos y volver a intentar cargar las fotos.", "error");
  }
}

const pendingThumbnails = new Map();
const thumbnailObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries, observer) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    if (entry.target.isConnected) loadThumbnail(entry.target);
  }
}, { rootMargin: "160px" }) : null;

function hydrateCatalogThumbs() {
  thumbnailObserver?.disconnect();
  document.querySelectorAll("[data-catalog-thumb]").forEach((thumb) => {
    if (thumbnailObserver) thumbnailObserver.observe(thumb);
    else loadThumbnail(thumb);
  });
}

async function loadThumbnail(thumb) {
  const id = thumb.dataset.catalogThumb;
  if (!pendingThumbnails.has(id)) {
    pendingThumbnails.set(id, getPackageThumbnailUrl(id).finally(() => pendingThumbnails.delete(id)));
  }
  try {
    const image = new Image();
    image.alt = "";
    image.src = await pendingThumbnails.get(id);
    await image.decode();
    thumb.parentElement.style.setProperty("--package-thumb-ratio", `${image.naturalWidth} / ${image.naturalHeight}`);
    thumb.replaceChildren(image);
  } catch {
    thumb.textContent = "No cargó";
    thumb.dataset.failed = "";
  }
}

let photoRequest = 0;
async function openPackagePhoto(table, fileId) {
  const dialog = document.querySelector("#packagePhotoDialog");
  const body = document.querySelector("#packagePhotoBody");
  const request = ++photoRequest;
  body.textContent = "Cargando imagen completa…";
  dialog.showModal();
  try {
    const image = new Image();
    image.alt = "Imagen del paquete";
    image.src = await getCatalogFileUrl(table, fileId);
    await image.decode();
    if (dialog.open && request === photoRequest) body.replaceChildren(image);
  } catch {
    if (dialog.open && request === photoRequest) body.textContent = "No se pudo cargar la imagen.";
  }
}

function openModal(item = null, packageType = "SCHOOL_GRADUATION", schoolLevel = "") {
  editingPackage = item;
  document.querySelector("#packageModalTitle").textContent = item ? "Editar paquete" : "Nuevo paquete";
  renderForm(item || { is_active: true, price: 0, package_type: packageType, school_level: schoolLevel });
  modal.classList.remove("hidden");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formToObject(form);
  if (Number(data.price) < 0) return showToast("El precio debe ser mayor o igual a 0.", "error");
  if (data.package_type === "SCHOOL_CHRISTMAS" && data.is_active === "true") {
    const { data: activeChristmasPackages, error } = await supabase.from("packages").select("id").eq("package_type", "SCHOOL_CHRISTMAS").eq("is_active", true);
    if (error) return showToast("No se pudo validar el paquete navideño.", "error");
    if (activeChristmasPackages.some((item) => item.id !== editingPackage?.id)) {
      return showToast("Solo puede existir un paquete navideño activo. Desactive o edite el paquete actual.", "error");
    }
  }
  const schoolCatalog = isSchoolCatalog(data.package_type);
  const generatedName = schoolCatalog ? packageName(data.package_tier, data.photo_presentation) : "";
  if (schoolCatalog && !generatedName) return showToast("Seleccione el paquete y el formato de foto.", "error");
  const payload = { name: schoolCatalog ? generatedName : data.name.trim(), package_type: data.package_type, description: data.description || null, price: Number(data.price), is_active: data.is_active === "true", package_tier: schoolCatalog ? data.package_tier : null, photo_presentation: schoolCatalog ? data.photo_presentation : null };
  payload.school_level = data.package_type === "SCHOOL_GRADUATION" ? data.school_level : null;
  if (data.package_type === "SCHOOL_GRADUATION" && !PACKAGE_LEVELS[data.school_level]) return showToast("Seleccione el nivel escolar.", "error");
  const { error } = editingPackage ? await supabase.from("packages").update(payload).eq("id", editingPackage.id) : await supabase.from("packages").insert(payload);
  if (error) {
    console.error(error);
    const missingClassificationColumns = error.code === "42703" || error.code === "PGRST204";
    return showToast(
      missingClassificationColumns
        ? "Supabase aún no tiene los campos de paquete y formato. Ejecute sql/school-package-presentation-options.sql y vuelva a guardar."
        : error.message || "No se pudo guardar el paquete.",
      "error"
    );
  }
  modal.classList.add("hidden");
  showToast("Paquete guardado correctamente.");
  load();
});

document.addEventListener("click", async (event) => {
  if (!canManage && !event.target.closest("[data-open-catalog-file]")) return;
  const extrasButton = event.target.closest("[data-edit-extra-prices], [data-link-extras]");
  if (extrasButton) {
    await openExtras(extrasButton.dataset.linkExtras || null);
    return;
  }
  const deleteImageButton = event.target.closest("[data-delete-package-image]");
  if (deleteImageButton) {
    const imageId = deleteImageButton.dataset.deletePackageImage;
    if (!confirm("¿Quitar esta imagen del paquete? Si ya fue elegida en un trabajo, no se podrá eliminar.")) return;
    deleteImageButton.disabled = true;
    try {
      await deletePackageImage(imageId);
      showToast("Imagen quitada del paquete.");
      await load();
    } catch (error) {
      console.error(error);
      showToast(error.message || "No se pudo quitar la imagen.", "error");
      deleteImageButton.disabled = false;
    }
    return;
  }
  const catalogButton = event.target.closest("[data-open-catalog-file]");
  if (event.target.matches("#newPackageBtn")) openModal();
  if (event.target.dataset.newPackageType) openModal(null, event.target.dataset.newPackageType, event.target.dataset.level);
  if (event.target.matches("[data-close-modal]")) modal.classList.add("hidden");
  if (event.target.dataset.edit) openModal(packages.find((item) => item.id === event.target.dataset.edit));
  if (catalogButton) {
    const [table, fileId] = catalogButton.dataset.openCatalogFile.split(":");
    openPackagePhoto(table, fileId);
  }
  if (event.target.dataset.deactivate && confirm("¿Desactivar este paquete?")) {
    await supabase.from("packages").update({ is_active: false }).eq("id", event.target.dataset.deactivate);
    showToast("Paquete desactivado.");
    load();
  }
});
["searchInput", "activeFilter"].forEach((id) => document.querySelector(`#${id}`).addEventListener("input", render));
load().catch((error) => { console.error(error); showToast("No se pudo cargar la información.", "error"); });
