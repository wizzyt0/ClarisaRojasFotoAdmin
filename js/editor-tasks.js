import { requireAuth } from "./auth.js?v=20261119-assistant-role";
import { APP_CONFIG } from "./config.js";
import { getMyAssignments, ASSIGNMENT_STATUSES, updateMyAssignment } from "./work-assignments.js";
import { escapeHtml, showToast } from "./utils.js";

const currentUser = await requireAuth(["editor"]);

const list = document.querySelector("#taskList");
const welcomeName = currentUser?.staffName?.trim() || currentUser?.email || "Editor";
document.querySelector("#editorWelcome").textContent = `Bienvenido, ${welcomeName}`;
document.querySelector("#editorEmail").textContent = currentUser?.email || "";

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

async function authHeader() {
  const { supabase } = await import("./supabase.js?v=20261130-or-filter-fix");
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token) throw new Error("La sesión expiró.");
  return { authorization: `Bearer ${data.session.access_token}` };
}

async function uploadPreview(assignmentId, file) {
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch(`${APP_CONFIG.r2WorkerUrl.replace(/\/$/, "")}/editor/tasks/${assignmentId}/upload`, {
    method: "POST", headers: await authHeader(), body: formData
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || "No se pudo subir el preview.");
}

async function hydratePreviews() {
  for (const target of document.querySelectorAll("[data-task-preview]")) {
    try {
      const response = await fetch(`${APP_CONFIG.r2WorkerUrl.replace(/\/$/, "")}/editor/tasks/${target.dataset.taskPreview}/preview`, {
        headers: await authHeader()
      });
      if (!response.ok) continue;
      const url = URL.createObjectURL(await response.blob());
      target.innerHTML = `<img class="task-preview" src="${url}" alt="Preview de la tarea">`;
    } catch (error) {
      console.warn("No se pudo cargar el preview de la tarea.", error);
    }
  }
}

function render(tasks) {
  list.innerHTML = tasks.length ? tasks.map((task) => {
    const canvaUrl = safeCanvaUrl(task.canva_url);
    return `<article class="card editor-task">
    <div class="page-header"><div><h2>${escapeHtml(task.display_label)}</h2><span class="badge">${escapeHtml(ASSIGNMENT_STATUSES[task.status] || task.status)}</span></div></div>
    ${task.internal_brief ? `<p><strong>Indicaciones:</strong><br>${escapeHtml(task.internal_brief)}</p>` : ""}
    ${canvaUrl ? `<p><strong>Diseño base${task.template_name ? `: ${escapeHtml(task.template_name)}` : ""}:</strong></p><p><a class="btn btn-secondary" href="${escapeHtml(canvaUrl)}" target="_blank" rel="noopener noreferrer">Abrir diseño en Canva</a></p>` : ""}
    ${task.client_notes && ["CHANGES_REQUESTED", "IN_PROGRESS"].includes(task.status) ? `<div class="alert alert-warning"><strong>Correcciones solicitadas por la maestra</strong><p>${escapeHtml(task.client_notes)}</p></div>` : ""}
    ${task.editor_note ? `<p><strong>Tu nota anterior:</strong><br>${escapeHtml(task.editor_note)}</p>` : ""}
    <div class="task-preview-frame" data-task-preview="${task.id}"></div>
    <div class="form-group"><label>Nota para revisión interna</label><textarea class="textarea" data-editor-note="${task.id}" placeholder="Describe lo que preparaste o responde a las observaciones."></textarea></div>
    <div class="actions">
      ${["ASSIGNED", "CHANGES_REQUESTED"].includes(task.status) ? `<button class="btn" data-start-task="${task.id}">Marcar en proceso</button>` : ""}
      ${!["COMPLETED", "CANCELLED", "SENT_TO_CLIENT"].includes(task.status) ? `<div class="editor-dropzone" tabindex="0" data-editor-dropzone="${task.id}"><strong>Subir preview</strong><span>Arrastre aquí o haga clic para seleccionar un archivo.</span><input hidden type="file" accept="image/*,.pdf" data-task-upload="${task.id}"></div><button class="btn btn-secondary" data-ready-task="${task.id}">Listo para revisión interna</button>` : ""}
    </div>
  </article>`;
  }).join("") : `<div class="empty-state">No tienes tareas asignadas. Cuando una propietaria te asigne una pieza, aparecerá aquí.</div>`;
}

async function load() {
  render(await getMyAssignments());
  await hydratePreviews();
}

document.addEventListener("click", async (event) => {
  const dropzone = event.target.closest("[data-editor-dropzone]");
  if (dropzone) {
    dropzone.querySelector("[data-task-upload]")?.click();
    return;
  }
  const assignmentId = event.target.dataset.startTask || event.target.dataset.readyTask;
  if (!assignmentId) return;
  try {
    const note = document.querySelector(`[data-editor-note="${assignmentId}"]`)?.value.trim();
    await updateMyAssignment(assignmentId, event.target.dataset.startTask ? "IN_PROGRESS" : "READY_FOR_OWNER_REVIEW", note);
    showToast("Tarea actualizada.");
    await load();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo actualizar la tarea.", "error");
  }
});

document.addEventListener("keydown", (event) => {
  const dropzone = event.target.closest?.("[data-editor-dropzone]");
  if (dropzone && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    dropzone.querySelector("[data-task-upload]")?.click();
  }
});

document.addEventListener("dragover", (event) => {
  event.preventDefault();
  event.target.closest?.("[data-editor-dropzone]")?.classList.add("dragover");
});

document.addEventListener("dragleave", (event) => {
  event.target.closest?.("[data-editor-dropzone]")?.classList.remove("dragover");
});

document.addEventListener("drop", async (event) => {
  event.preventDefault();
  const dropzone = event.target.closest?.("[data-editor-dropzone]");
  document.querySelectorAll("[data-editor-dropzone].dragover").forEach((element) => element.classList.remove("dragover"));
  const file = event.dataTransfer?.files?.[0];
  if (!dropzone || !file) return;
  try {
    await uploadPreview(dropzone.dataset.editorDropzone, file);
    showToast("Preview enviado para revisión interna.");
    await load();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo subir el preview.", "error");
  }
});

document.addEventListener("change", async (event) => {
  const assignmentId = event.target.dataset.taskUpload;
  const file = event.target.files?.[0];
  if (!assignmentId || !file) return;
  try {
    await uploadPreview(assignmentId, file);
    showToast("Preview enviado para revisión interna.");
    await load();
  } catch (error) {
    console.error(error);
    showToast(error.message || "No se pudo subir el preview.", "error");
  }
});

load().catch((error) => {
  console.error(error);
  list.innerHTML = `<div class="alert alert-error">No se pudieron cargar tus tareas.</div>`;
});
