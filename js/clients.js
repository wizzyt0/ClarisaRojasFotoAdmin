import { requireAuth } from "./auth.js?v=20261119-assistant-role";
import { supabase } from "./supabase.js";
import { CLIENT_TYPES, FOLLOW_UP_STATUSES, getClientTypeLabel } from "./constants.js";
import { escapeHtml, formToObject, showToast } from "./utils.js";

let clients = [];
let editingClient = null;
let currentUser = null;

const modal = document.querySelector("#clientModal");
const form = document.querySelector("#clientForm");

window.photoAdminClientsModuleReady = true;

function options(map, selected = "") {
  return Object.entries(map).map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("");
}

function schoolLevelOptions(selected = "") {
  return [
    ["KINDER", "Kinder"],
    ["PRIMARY", "Primaria"],
    ["SECONDARY", "Secundaria"]
  ].map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("");
}

function localDateString(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addOneCalendarMonth(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const targetYear = month === 12 ? year + 1 : year;
  const targetMonth = month === 12 ? 1 : month + 1;
  const targetDay = Math.min(day, new Date(targetYear, targetMonth, 0).getDate());
  const pad = (value) => String(value).padStart(2, "0");
  return `${targetYear}-${pad(targetMonth)}-${pad(targetDay)}`;
}

function renderForm(client = {}, profile = {}) {
  const defaultLastContactDate = editingClient ? (profile.last_contact_date || "") : localDateString();
  const defaultNextFollowUpDate = editingClient
    ? (profile.next_follow_up_date || "")
    : addOneCalendarMonth(defaultLastContactDate);
  const lockedCreationDates = editingClient ? "" : "readonly";
  if (currentUser?.staffRole === "assistant") {
    form.innerHTML = `
      <div class="form-grid">
        <div class="form-group"><label>Nombre / escuela</label><input class="input" name="name" required value="${escapeHtml(client.name)}"></div>
        <div class="form-group"><label>Teléfono / WhatsApp</label><input class="input" name="phone" required value="${escapeHtml(client.phone)}"></div>
        <div class="form-group"><label>Correo</label><input class="input" type="email" name="email" value="${escapeHtml(client.email)}"></div>
      </div>
      ${client.client_type === "SCHOOL_GRADUATION" ? `<section class="card"><h3>Contacto y seguimiento escolar</h3><div class="form-grid">
        <label class="form-group"><span>Nombre de contacto</span><input class="input" name="contact_name" value="${escapeHtml(profile.contact_name)}"></label>
        <label class="form-group"><span>WhatsApp de contacto</span><input class="input" name="contact_phone" value="${escapeHtml(profile.contact_phone)}"></label>
        <label class="form-group"><span>Correo de contacto</span><input class="input" type="email" name="contact_email" value="${escapeHtml(profile.contact_email)}"></label>
        <label class="form-group"><span>Nombre de maestra</span><input class="input" name="teacher_name" value="${escapeHtml(profile.teacher_name)}"></label>
        <label class="form-group"><span>Teléfono de maestra</span><input class="input" name="teacher_phone" value="${escapeHtml(profile.teacher_phone)}"></label>
        <label class="form-group"><span>Contacto principal</span><input class="input" name="principal_name" value="${escapeHtml(profile.principal_name)}"></label>
        <label class="form-group"><span>Grupo / grado</span><input class="input" name="grade_or_class" value="${escapeHtml(profile.grade_or_class)}"></label>
        <label class="form-group"><span>Último contacto</span><input class="input" type="date" name="last_contact_date" value="${escapeHtml(defaultLastContactDate)}" ${lockedCreationDates}></label>
        <label class="form-group"><span>Próximo seguimiento</span><input class="input" type="date" name="next_follow_up_date" value="${escapeHtml(defaultNextFollowUpDate)}" ${lockedCreationDates}></label>
        <label class="form-group"><span>Estado de seguimiento</span><select class="select" name="follow_up_status">${options(FOLLOW_UP_STATUSES, profile.follow_up_status || "NEW_CONTACT")}</select></label>
      </div></section>` : ""}
      <button class="btn btn-primary" type="submit">Guardar cambios</button>`;
    return;
  }
  form.innerHTML = `
    <div class="form-grid">
      <div class="form-group"><label>Tipo de cliente</label><select class="select" name="client_type" required>${options(CLIENT_TYPES, client.client_type)}</select></div>
      <div class="form-group client-field"><label>Nombre</label><input class="input" name="name" required value="${escapeHtml(client.name)}"></div>
      <div class="form-group client-field"><label>Teléfono / WhatsApp</label><input class="input" name="phone" required value="${escapeHtml(client.phone)}"></div>
      <div class="form-group client-field"><label>Email</label><input class="input" type="email" name="email" value="${escapeHtml(client.email)}"></div>
      <div class="form-group"><label>Activo</label><select class="select" name="is_active"><option value="true" ${client.is_active !== false ? "selected" : ""}>Sí</option><option value="false" ${client.is_active === false ? "selected" : ""}>No</option></select></div>
    </div>
    <section id="schoolFields" class="card">
      <h3>Datos escolares</h3>
      <div class="form-grid">
        <div class="form-group"><label>Nombre de la escuela</label><input class="input" name="school_name" value="${escapeHtml(profile.school_name)}"></div>
        <div class="form-group"><label>Nivel escolar</label><select class="select" name="school_level"><option value="">Seleccione</option>${schoolLevelOptions(profile.school_level)}</select></div>
        <div class="form-group"><label>WhatsApp contacto</label><input class="input" name="contact_phone" value="${escapeHtml(profile.contact_phone || profile.teacher_phone)}"></div>
        <div class="form-group"><label>Correo contacto</label><input class="input" type="email" name="contact_email" value="${escapeHtml(profile.contact_email || client.email)}"></div>
        <label class="form-group"><span>Contacto principal</span><input class="input" name="principal_name" value="${escapeHtml(profile.principal_name)}"></label>
        <div class="form-group"><label>Último contacto</label><input class="input" type="date" name="last_contact_date" value="${escapeHtml(defaultLastContactDate)}" ${lockedCreationDates}></div>
        <div class="form-group"><label>Próximo seguimiento</label><input class="input" type="date" name="next_follow_up_date" value="${escapeHtml(defaultNextFollowUpDate)}" ${lockedCreationDates}></div>
        <div class="form-group"><label>Estado</label><select class="select" name="follow_up_status">${options(FOLLOW_UP_STATUSES, profile.follow_up_status || "NEW_CONTACT")}</select></div>
      </div>
    </section>
    <div class="actions">
      <button class="btn btn-primary" type="submit" name="after_save_action" value="stay">Guardar cliente</button>
      <button class="btn btn-secondary" type="submit" name="after_save_action" value="new_job">Guardar y crear trabajo</button>
    </div>
  `;
  const toggleSchool = () => {
    const isSchool = form.client_type.value === "SCHOOL_GRADUATION";
    document.querySelector("#schoolFields").classList.toggle("hidden", !isSchool);
    form.name.closest(".form-group").classList.toggle("hidden", isSchool);
    form.phone.closest(".form-group").classList.toggle("hidden", isSchool);
    form.email.closest(".form-group").classList.toggle("hidden", isSchool);
    form.name.required = !isSchool;
    form.phone.required = !isSchool;
    form.contact_phone.required = isSchool;
  };
  form.client_type.addEventListener("change", toggleSchool);
  toggleSchool();
}

async function openModal(client = null) {
  editingClient = client;
  let profile = {};
  if (client?.client_type === "SCHOOL_GRADUATION") {
    const { data } = await supabase.from("school_profiles").select("*").eq("client_id", client.id).maybeSingle();
    profile = data || {};
  }
  document.querySelector("#clientModalTitle").textContent = client ? "Editar cliente" : "Nuevo cliente";
  renderForm(client || { client_type: "PHOTO_SESSION", is_active: true }, profile);
  modal.classList.remove("hidden");
}

function render() {
  const search = document.querySelector("#searchInput").value.toLowerCase();
  const type = document.querySelector("#typeFilter").value;
  const active = document.querySelector("#activeFilter").value;
  const rows = clients.filter((client) => {
    const text = `${client.name} ${client.phone} ${client.email || ""}`.toLowerCase();
    return (!search || text.includes(search)) && (!type || client.client_type === type) && (active === "" || String(client.is_active) === active);
  });
  document.querySelector("#clientsTable").innerHTML = rows.length ? `
    <table class="table"><thead><tr><th>Cliente</th><th>Tipo</th><th>Teléfono</th><th>Email</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
    ${rows.map((client) => `<tr><td>${escapeHtml(client.name)}</td><td>${getClientTypeLabel(client.client_type)}</td><td>${escapeHtml(client.phone)}</td><td>${escapeHtml(client.email)}</td><td><span class="badge">${client.is_active ? "Activo" : "Inactivo"}</span></td><td class="actions"><button class="btn" data-edit="${client.id}" type="button">Editar</button><a class="btn" href="jobs.html?client=${client.id}">Trabajos</a>${currentUser?.staffRole === "assistant" ? "" : `<a class="btn btn-secondary" href="jobs.html?client=${client.id}&action=new">Nuevo trabajo</a><button class="btn btn-danger" data-deactivate="${client.id}" type="button">Desactivar</button><button class="btn btn-danger" data-delete-client="${client.id}" type="button">Eliminar todo</button>`}</td></tr>`).join("")}
    </tbody></table>` : `<div class="empty-state">No hay clientes para mostrar.</div>`;
}

async function load() {
  const { data, error } = await supabase.from("clients").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  clients = data || [];
  render();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (currentUser?.staffRole === "assistant") {
    if (!editingClient) return showToast("Este usuario solo puede editar registros existentes.", "error");
    const values = formToObject(form);
    const update = await supabase.from("clients").update({
      name: values.name.trim(), phone: (editingClient.client_type === "SCHOOL_GRADUATION" ? values.contact_phone || values.phone : values.phone).trim(),
      email: (editingClient.client_type === "SCHOOL_GRADUATION" ? values.contact_email || values.email : values.email) || null,
      notes: editingClient.notes ?? null
    }).eq("id", editingClient.id);
    if (update.error) return showToast(`No se pudieron guardar los datos: ${update.error.message}`, "error");
    if (editingClient.client_type === "SCHOOL_GRADUATION") {
      const { data: profile } = await supabase.from("school_profiles").select("id, commercial_notes, principal_phone").eq("client_id", editingClient.id).maybeSingle();
      if (profile) {
        const profileUpdate = await supabase.from("school_profiles").update({
          school_name: values.name.trim(), contact_name: values.contact_name || null, contact_phone: values.contact_phone || null,
          contact_email: values.contact_email || null, teacher_name: values.teacher_name || null,
          teacher_phone: values.teacher_phone || null, principal_name: values.principal_name || null,
          principal_phone: profile.principal_phone ?? null, grade_or_class: values.grade_or_class || null,
          last_contact_date: values.last_contact_date || null, next_follow_up_date: values.next_follow_up_date || null,
          follow_up_status: values.follow_up_status || "NEW_CONTACT", commercial_notes: profile.commercial_notes ?? null
        }).eq("id", profile.id);
        if (profileUpdate.error) return showToast(`Los datos principales se guardaron, pero falló el seguimiento: ${profileUpdate.error.message}`, "error");
      }
    }
    modal.classList.add("hidden");
    showToast("Cambios rutinarios guardados.");
    return load();
  }
  const afterSaveAction = event.submitter?.value || "stay";
  const data = formToObject(form);
  if (data.client_type === "SCHOOL_GRADUATION" && !data.school_name.trim()) {
    showToast("Si es escuela, el nombre de la escuela es requerido.", "error");
    return;
  }
  if (data.client_type === "SCHOOL_GRADUATION" && !data.contact_phone.trim()) {
    showToast("Capture el WhatsApp de contacto.", "error");
    return;
  }
  const isSchool = data.client_type === "SCHOOL_GRADUATION";
  const clientPayload = {
    client_type: data.client_type,
    name: isSchool ? data.school_name.trim() : data.name.trim(),
    phone: isSchool ? (data.contact_phone || "").trim() : data.phone.trim(),
    secondary_phone: null,
    email: isSchool ? (data.contact_email || null) : (data.email || null),
    notes: editingClient?.notes ?? null,
    is_active: data.is_active === "true"
  };
  const { data: saved, error } = editingClient
    ? await supabase.from("clients").update(clientPayload).eq("id", editingClient.id).select().single()
    : await supabase.from("clients").insert(clientPayload).select().single();
  if (error) {
    console.error(error);
    showToast("No se pudo guardar el cliente.", "error");
    return;
  }
  if (data.client_type === "SCHOOL_GRADUATION") {
    const profilePayload = {
      client_id: saved.id,
      school_name: data.school_name.trim(),
      school_level: data.school_level || null,
      contact_name: null,
      contact_phone: data.contact_phone || null,
      contact_email: data.contact_email || null,
      teacher_name: null,
      teacher_phone: null,
      principal_name: data.principal_name || null,
      grade_or_class: null,
      student_count: null,
      last_contact_date: data.last_contact_date || null,
      next_follow_up_date: data.next_follow_up_date || null,
      follow_up_status: data.follow_up_status || "NEW_CONTACT",
    };
    const { data: existing } = await supabase.from("school_profiles").select("id, commercial_notes, principal_phone").eq("client_id", saved.id).maybeSingle();
    profilePayload.commercial_notes = existing?.commercial_notes ?? null;
    profilePayload.principal_phone = existing?.principal_phone ?? null;
    const result = existing
      ? await supabase.from("school_profiles").update(profilePayload).eq("id", existing.id)
      : await supabase.from("school_profiles").insert(profilePayload);
    if (result.error) {
      console.error(result.error);
      showToast("El cliente se guardó, pero no se pudo guardar el perfil escolar.", "error");
      return;
    }
  }
  if (afterSaveAction === "new_job") {
    window.location.href = `jobs.html?client=${saved.id}&action=new`;
    return;
  }
  modal.classList.add("hidden");
  showToast("Cliente guardado correctamente.");
  load();
});

document.querySelector("#newClientBtn")?.addEventListener("click", () => {
  if (currentUser?.staffRole === "assistant") return;
  openModal().catch((error) => {
    console.error(error);
    showToast("No se pudo abrir el formulario.", "error");
  });
});

document.addEventListener("click", async (event) => {
  const editId = event.target.dataset.edit;
  const deactivateId = event.target.dataset.deactivate;
  const deleteClientId = event.target.dataset.deleteClient;
  if (event.target.matches("[data-close-modal]")) modal.classList.add("hidden");
  if (editId) openModal(clients.find((client) => client.id === editId));
  if (currentUser?.staffRole !== "assistant" && deactivateId && confirm("¿Desactivar este cliente?")) {
    await supabase.from("clients").update({ is_active: false }).eq("id", deactivateId);
    showToast("Cliente desactivado.");
    load();
  }
  if (currentUser?.staffRole !== "assistant" && deleteClientId && confirm("¿Eliminar este cliente y todos sus trabajos, galerías, abonos y mensajes? Esta acción es para borrar datos de prueba y no se puede deshacer.")) {
    let result = await supabase.from("clients").delete().eq("id", deleteClientId);
    if (result.error) {
      await supabase.from("jobs").delete().eq("client_id", deleteClientId);
      result = await supabase.from("clients").delete().eq("id", deleteClientId);
    }
    if (result.error) {
      console.error(result.error);
      showToast("No se pudo eliminar el cliente.", "error");
      return;
    }
    showToast("Cliente y trabajos eliminados.");
    load();
  }
});

["searchInput", "typeFilter", "activeFilter"].forEach((id) => document.querySelector(`#${id}`)?.addEventListener("input", render));

requireAuth()
  .then((user) => {
    currentUser = user;
    if (user?.staffRole === "assistant") document.querySelector("#newClientBtn")?.remove();
    if (user) return load();
    return null;
  })
  .catch((error) => {
    console.error(error);
    showToast(`No se pudieron cargar los clientes: ${error.message || "error desconocido"}`, "error");
  });
