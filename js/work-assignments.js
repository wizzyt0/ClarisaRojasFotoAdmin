import { supabase } from "./supabase.js?v=20261130-or-filter-fix";

export const ASSIGNMENT_STATUSES = {
  ASSIGNED: "Asignada",
  IN_PROGRESS: "En proceso",
  READY_FOR_OWNER_REVIEW: "Lista para revisión interna",
  SENT_TO_CLIENT: "En revisión con la maestra",
  CHANGES_REQUESTED: "Cambios solicitados",
  COMPLETED: "Aprobada para impresión",
  CANCELLED: "Cancelada"
};

export async function getEditors() {
  const { data, error } = await supabase
    .from("staff_roles")
    .select("user_id, display_name")
    .eq("role", "editor")
    .order("display_name");
  if (error) throw error;
  return data || [];
}

export async function getAssignmentsByPrintItems(printItemIds) {
  if (!printItemIds.length) return [];
  const { data, error } = await supabase
    .from("work_assignments")
    .select("*")
    .in("print_item_id", printItemIds);
  if (error) throw error;
  return data || [];
}

export async function saveAssignment(payload) {
  const { data, error } = await supabase
    .from("work_assignments")
    .upsert(payload, { onConflict: "print_item_id" })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function getMyAssignments() {
  const { data, error } = await supabase
    .from("work_assignments")
    .select("*")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  const assignments = data || [];
  const [canvaResult, notesResult] = await Promise.all([
    supabase.rpc("get_my_assignment_canva_links"),
    supabase.rpc("get_my_assignment_review_notes")
  ]);
  const { data: canvaLinks, error: canvaError } = canvaResult;
  const { data: reviewNotes, error: notesError } = notesResult;
  if (canvaError) console.warn("No se pudieron cargar los links de Canva de las tareas.", canvaError);
  if (notesError) console.warn("No se pudieron cargar las observaciones de las maestras.", notesError);
  const linksByAssignment = new Map((canvaLinks || []).map((entry) => [entry.assignment_id, entry]));
  const notesByAssignment = new Map((reviewNotes || []).map((entry) => [entry.assignment_id, entry.client_notes]));
  return assignments.map((assignment) => ({
    ...assignment,
    canva_url: linksByAssignment.get(assignment.id)?.canva_url || null,
    template_name: linksByAssignment.get(assignment.id)?.template_name || null,
    client_notes: notesByAssignment.get(assignment.id) || null
  }));
}

export async function updateMyAssignment(assignmentId, status, note) {
  const { data, error } = await supabase.rpc("update_own_work_assignment", {
    assignment_id: assignmentId,
    next_status: status,
    next_editor_note: note || null
  });
  if (error) throw error;
  return data;
}
