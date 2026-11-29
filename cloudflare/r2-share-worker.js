const FILE_TYPE_BY_LINK_TYPE = {
  TEACHER_PREVIEW: "TEACHER_PREVIEW",
  PRINT_DOWNLOAD: "PRINT_HIGH_RES"
};

const ALLOWED_FILE_TYPES = new Set(["TEACHER_PREVIEW", "PRINT_HIGH_RES"]);

function html(body, status = 200) {
  return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clarisa Rojas Fotografia</title><style>
    body{margin:0;background:#f6f7f9;color:#1f2933;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.5}
    main{max-width:1100px;margin:0 auto;padding:24px}
    .top{display:flex;justify-content:space-between;gap:16px;align-items:center;margin-bottom:18px}
    h1{font-size:1.6rem;margin:0}.muted{color:#667085}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
    .item{background:white;border:1px solid #d8dee5;border-radius:8px;padding:12px}.item a.preview{display:block;width:fit-content;max-width:100%;border-radius:6px;overflow:hidden}.item img{display:block;max-width:100%;height:auto;object-fit:contain}
    a.button{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:8px 12px;border-radius:8px;background:#2f6f73;color:white;text-decoration:none}
    .alert{background:white;border:1px solid #d8dee5;border-radius:8px;padding:18px;margin-top:18px}
  </style></head><body><main>${body}</main></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
}

function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

function corsHeaders(headers = {}) {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "authorization,content-type",
    ...headers
  };
}

function safeText(value) {
  return String(value || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[char]));
}

function formatFileSize(bytes) {
  const size = Number(bytes || 0);
  if (!size) return "Peso no registrado";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / (1024 ** index);
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

async function supabaseFetch(env, path) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
    }
  });
  if (!response.ok) throw new Error(`Supabase error ${response.status}`);
  return response.json();
}

async function supabaseInsert(env, table, payload) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
      prefer: "return=representation"
    },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(`Supabase insert error ${response.status}`);
  const rows = await response.json();
  return rows[0];
}

async function supabaseDelete(env, table, id) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
    }
  });
  if (!response.ok) throw new Error(`Supabase delete error ${response.status}`);
}

async function supabaseUpdate(env, table, id, payload) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
      prefer: "return=representation"
    },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(`Supabase update error ${response.status}`);
  const rows = await response.json();
  return rows[0];
}

async function getAuthenticatedUser(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) throw new Error("No hay sesión activa.");

  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${token}`
    }
  });
  if (!response.ok) throw new Error("Sesión inválida.");
  return response.json();
}

async function getStaffRole(env, userId) {
  const rows = await supabaseFetch(env, `staff_roles?select=role&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
  return rows[0]?.role || null;
}

async function requireAdmin(request, env) {
  const user = await getAuthenticatedUser(request, env);
  if (await getStaffRole(env, user.id) !== "owner") throw new Error("Esta acción requiere un propietario.");
  return user;
}

async function requirePreviewReader(request, env) {
  const user = await getAuthenticatedUser(request, env);
  const role = await getStaffRole(env, user.id);
  if (!new Set(["owner", "assistant"]).has(role)) throw new Error("Esta acción requiere acceso autorizado a previews.");
  return { user, role };
}

async function requireEditorAssignment(request, env, assignmentId) {
  const user = await getAuthenticatedUser(request, env);
  if (await getStaffRole(env, user.id) !== "editor") throw new Error("Esta acción requiere una tarea de editor.");
  const rows = await supabaseFetch(env, `work_assignments?select=id,print_item_id,status&assigned_to=eq.${encodeURIComponent(user.id)}&id=eq.${encodeURIComponent(assignmentId)}&limit=1`);
  if (!rows[0]) throw new Error("La tarea no está asignada a este editor.");
  return rows[0];
}

// A small daily read keeps the Free Plan project active without changing data.
async function keepSupabaseActive(env) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/clients?select=id&limit=1`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
    }
  });
  if (!response.ok) throw new Error(`Supabase keep-alive error ${response.status}`);
}

function cleanFileName(fileName) {
  return String(fileName || "archivo")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "archivo";
}

async function handleAdminUpload(request, env) {
  await requireAdmin(request, env);
  const formData = await request.formData();
  const jobId = String(formData.get("job_id") || "");
  const printItemId = String(formData.get("print_item_id") || "") || null;
  const fileType = String(formData.get("file_type") || "");
  const file = formData.get("file");

  if (!jobId) return jsonError("Falta job_id.", 400);
  if (!ALLOWED_FILE_TYPES.has(fileType)) return jsonError("Tipo de archivo inválido.", 400);
  if (!file || typeof file.arrayBuffer !== "function") return jsonError("Falta archivo.", 400);

  const folder = fileType === "PRINT_HIGH_RES" ? "print" : "preview";
  const fileName = cleanFileName(file.name);
  const itemFolder = printItemId || "general";
  const r2Key = `trabajos/${jobId}/${itemFolder}/${folder}/${Date.now()}-${crypto.randomUUID()}-${fileName}`;
  const contentType = file.type || "application/octet-stream";

  await env.PHOTO_BUCKET.put(r2Key, file.stream(), {
    httpMetadata: { contentType }
  });

  const row = await supabaseInsert(env, "job_files", {
    job_id: jobId,
    print_item_id: printItemId,
    file_type: fileType,
    r2_key: r2Key,
    file_name: file.name || fileName,
    content_type: contentType,
    size_bytes: file.size || null,
    notes: "Subido desde el panel"
  });

  return new Response(JSON.stringify({ ok: true, file: row }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleEditorTaskUpload(request, env, assignmentId) {
  const assignment = await requireEditorAssignment(request, env, assignmentId);
  const formData = await request.formData();
  const file = formData.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return jsonError("Falta archivo.", 400);
  if (["COMPLETED", "CANCELLED", "SENT_TO_CLIENT"].includes(assignment.status)) return jsonError("Esta tarea no admite una nueva entrega ahora.", 409);

  const items = await supabaseFetch(env, `print_items?select=job_id&id=eq.${encodeURIComponent(assignment.print_item_id)}&limit=1`);
  const item = items[0];
  if (!item) return jsonError("La pieza ya no existe.", 404);

  const fileName = cleanFileName(file.name);
  const r2Key = `trabajos/${item.job_id}/${assignment.print_item_id}/preview/${Date.now()}-${crypto.randomUUID()}-${fileName}`;
  await env.PHOTO_BUCKET.put(r2Key, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
  const row = await supabaseInsert(env, "job_files", {
    job_id: item.job_id,
    print_item_id: assignment.print_item_id,
    file_type: "TEACHER_PREVIEW",
    r2_key: r2Key,
    file_name: file.name || fileName,
    content_type: file.type || "application/octet-stream",
    size_bytes: file.size || null,
    notes: "Entrega de editor"
  });
  await supabaseUpdate(env, "work_assignments", assignment.id, { status: "READY_FOR_OWNER_REVIEW" });
  await supabaseUpdate(env, "print_items", assignment.print_item_id, { status: "READY_FOR_REVIEW" });
  return new Response(JSON.stringify({ ok: true, file: row }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleEditorTaskPreview(request, env, assignmentId) {
  const assignment = await requireEditorAssignment(request, env, assignmentId);
  const files = await supabaseFetch(env, `job_files?select=r2_key,content_type,file_name&print_item_id=eq.${encodeURIComponent(assignment.print_item_id)}&file_type=eq.TEACHER_PREVIEW&order=created_at.desc&limit=1`);
  const file = files[0];
  if (!file) return jsonError("Aún no hay preview para esta tarea.", 404);
  const object = await env.PHOTO_BUCKET.get(file.r2_key);
  if (!object) return jsonError("Archivo no encontrado.", 404);
  return new Response(object.body, {
    headers: corsHeaders({
      "content-type": object.httpMetadata?.contentType || file.content_type || "application/octet-stream",
      "content-disposition": `inline; filename="${cleanFileName(file.file_name)}"`
    })
  });
}

async function handleAdminDeleteFile(request, env, fileId) {
  await requireAdmin(request, env);
  const files = await supabaseFetch(
    env,
    `job_files?select=id,r2_key&id=eq.${encodeURIComponent(fileId)}&limit=1`
  );
  const file = files[0];
  if (!file) return jsonError("Archivo no encontrado.", 404);

  await supabaseDelete(env, "job_files", file.id);

  const [remainingJobFiles, packageImages, diplomaTemplates, folderTemplates] = await Promise.all([
    supabaseFetch(env, `job_files?select=id&r2_key=eq.${encodeURIComponent(file.r2_key)}&limit=1`),
    supabaseFetch(env, `package_images?select=id&r2_key=eq.${encodeURIComponent(file.r2_key)}&limit=1`),
    supabaseFetch(env, `diploma_templates?select=id&r2_key=eq.${encodeURIComponent(file.r2_key)}&limit=1`),
    supabaseFetch(env, `folder_templates?select=id&r2_key=eq.${encodeURIComponent(file.r2_key)}&limit=1`)
  ]);
  if (!remainingJobFiles.length && !packageImages.length && !diplomaTemplates.length && !folderTemplates.length) {
    await env.PHOTO_BUCKET.delete(file.r2_key);
  }

  return new Response(JSON.stringify({ ok: true }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleCatalogUpload(request, env) {
  await requireAdmin(request, env);
  const formData = await request.formData();
  const catalogType = String(formData.get("catalog_type") || "");
  const packageId = String(formData.get("package_id") || "") || null;
  const name = String(formData.get("name") || "").trim();
  const schoolLevel = String(formData.get("school_level") || "");
  const canvaUrl = String(formData.get("canva_url") || "").trim();
  const file = formData.get("file");

  if (!["PACKAGE", "DIPLOMA", "FOLDER"].includes(catalogType)) return jsonError("Tipo de catálogo inválido.", 400);
  if (catalogType === "PACKAGE" && !packageId) return jsonError("Falta package_id.", 400);
  if (["DIPLOMA", "FOLDER"].includes(catalogType) && !name) return jsonError("Falta el nombre del catálogo.", 400);
  if (["DIPLOMA", "FOLDER"].includes(catalogType) && !["KINDER", "PRIMARY", "SECONDARY"].includes(schoolLevel)) return jsonError("Nivel escolar inválido.", 400);
  if (!file || typeof file.arrayBuffer !== "function") return jsonError("Falta archivo.", 400);

  const fileName = cleanFileName(file.name);
  const contentType = file.type || "application/octet-stream";
  const r2Key = catalogType === "PACKAGE"
    ? `catalog/packages/${packageId}/${Date.now()}-${crypto.randomUUID()}-${fileName}`
    : catalogType === "DIPLOMA"
      ? `catalog/diplomas/${Date.now()}-${crypto.randomUUID()}-${fileName}`
      : `catalog/folders/${Date.now()}-${crypto.randomUUID()}-${fileName}`;

  await env.PHOTO_BUCKET.put(r2Key, file.stream(), {
    httpMetadata: { contentType }
  });

  const row = catalogType === "PACKAGE"
    ? await supabaseInsert(env, "package_images", {
      package_id: packageId,
      r2_key: r2Key,
      file_name: file.name || fileName,
      content_type: contentType,
      size_bytes: file.size || null
    })
    : await supabaseInsert(env, catalogType === "DIPLOMA" ? "diploma_templates" : "folder_templates", {
      name,
      r2_key: r2Key,
      file_name: file.name || fileName,
      content_type: contentType,
      size_bytes: file.size || null,
      school_level: schoolLevel,
      ...(catalogType === "DIPLOMA" ? { canva_url: canvaUrl || null } : {}),
      is_active: true
    });

  return new Response(JSON.stringify({ ok: true, file: row }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleAdminGetCatalogFile(request, env, table, fileId, thumbnail = false) {
  const allowedTables = new Set(["package_images", "diploma_templates", "folder_templates"]);
  if (!allowedTables.has(table)) return jsonError("Catálogo inválido.", 400);

  const url = new URL(request.url);
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  const authorizedRequest = new Request(request, {
    headers: new Headers({ authorization: `Bearer ${token}` })
  });
  const { role } = await requirePreviewReader(authorizedRequest, env);
  if (role === "assistant" && url.searchParams.get("download") === "1") return jsonError("Este rol solo puede ver previews.", 403);

  const files = await supabaseFetch(
    env,
    `${table}?select=id,r2_key,file_name,content_type&id=eq.${encodeURIComponent(fileId)}&limit=1`
  );
  const file = files[0];
  if (!file) return jsonError("Archivo no encontrado.", 404);
  if (thumbnail) return streamCatalogThumbnail(env, file);
  return streamFile(env, file, url.searchParams.get("download") === "1");
}

async function streamCatalogThumbnail(env, file) {
  if (!env.IMAGES) return jsonError("Miniaturas no configuradas.", 503);
  const object = await env.PHOTO_BUCKET.get(file.r2_key);
  if (!object) return jsonError("Archivo no encontrado en R2.", 404);
  try {
    const result = await env.IMAGES.input(object.body)
      .transform({ width: 360, height: 360, fit: "scale-down" })
      .output({ format: "image/webp", quality: 72, anim: false });
    return result.response({ headers: corsHeaders({
      "cache-control": "private, max-age=300",
      "vary": "Authorization",
      "x-content-type-options": "nosniff"
    }) });
  } catch (error) {
    console.error("Catalog thumbnail transform failed", error);
    return jsonError("No se pudo generar la miniatura.", 502);
  }
}

async function handleToggleCatalogTemplate(request, env, table, fileId) {
  await requireAdmin(request, env);
  if (!["diploma_templates", "folder_templates"].includes(table)) return jsonError("Catálogo inválido.", 400);
  const body = await request.json().catch(() => ({}));
  const payload = {};
  if (Object.hasOwn(body, "is_active")) payload.is_active = Boolean(body.is_active);
  if (Object.hasOwn(body, "school_level")) {
    if (!["KINDER", "PRIMARY", "SECONDARY"].includes(body.school_level)) return jsonError("Nivel escolar inválido.", 400);
    payload.school_level = body.school_level;
  }
  if (table === "diploma_templates" && Object.hasOwn(body, "canva_url")) payload.canva_url = String(body.canva_url || "").trim() || null;
  if (!Object.keys(payload).length) return jsonError("No hay cambios para guardar.", 400);
  const row = await supabaseUpdate(env, table, fileId, payload);
  return new Response(JSON.stringify({ ok: true, file: row }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleDeleteCatalogTemplate(request, env, table, fileId) {
  await requireAdmin(request, env);
  if (!new Set(["diploma_templates", "folder_templates"]).has(table)) return jsonError("Catálogo inválido.", 400);
  const templates = await supabaseFetch(env, `${table}?select=id,r2_key&id=eq.${encodeURIComponent(fileId)}&limit=1`);
  const template = templates[0];
  if (!template) return jsonError("Diseño no encontrado.", 404);
  const usedByPrintItem = await supabaseFetch(env, `print_items?select=id&selected_file_id=eq.${encodeURIComponent(fileId)}&limit=1`);
  if (usedByPrintItem.length) return jsonError("No puede eliminar este diseño porque ya fue seleccionado en un trabajo. Puede desactivarlo para ocultarlo del catálogo.", 409);
  await supabaseDelete(env, table, template.id);
  await env.PHOTO_BUCKET.delete(template.r2_key);
  return new Response(JSON.stringify({ ok: true }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handleDeletePackageImage(request, env, imageId) {
  await requireAdmin(request, env);
  const files = await supabaseFetch(env, `package_images?select=id,r2_key&id=eq.${encodeURIComponent(imageId)}&limit=1`);
  const file = files[0];
  if (!file) return jsonError("Imagen no encontrada.", 404);
  const selectedByPrintItem = await supabaseFetch(env, `print_items?select=id&selected_file_id=eq.${encodeURIComponent(imageId)}&limit=1`);
  if (selectedByPrintItem.length) {
    return jsonError("No se puede quitar esta imagen porque ya fue seleccionada en un trabajo.", 409);
  }
  await supabaseDelete(env, "package_images", file.id);
  await env.PHOTO_BUCKET.delete(file.r2_key);
  return new Response(JSON.stringify({ ok: true }), {
    headers: corsHeaders({ "content-type": "application/json; charset=utf-8" })
  });
}

async function handlePublicCatalogFile(request, env, table, fileId, thumbnail = false) {
  const allowedTables = new Set(["package_images", "diploma_templates", "folder_templates"]);
  if (!allowedTables.has(table)) return jsonError("Catálogo inválido.", 400);

  const url = new URL(request.url);
  const token = url.searchParams.get("item_token") || "";
  if (!token) return jsonError("Falta token.", 400);

  const items = await supabaseFetch(
    env,
    `print_items?select=id,approval_token_expires_at&approval_token=eq.${encodeURIComponent(token)}&approval_revoked_at=is.null&limit=1`
  );
  if (!items.length || (items[0].approval_token_expires_at && new Date(items[0].approval_token_expires_at).getTime() <= Date.now())) return jsonError("Link no disponible.", 404);

  const files = await supabaseFetch(
    env,
    `${table}?select=id,r2_key,file_name,content_type&id=eq.${encodeURIComponent(fileId)}&limit=1`
  );
  const file = files[0];
  if (!file) return jsonError("Archivo no encontrado.", 404);
  return thumbnail ? streamCatalogThumbnail(env, file) : streamFile(env, file, false);
}

async function handlePublicPrintItemFile(request, env, fileId, thumbnail = false) {
  const url = new URL(request.url);
  const token = url.searchParams.get("item_token") || "";
  if (!token) return jsonError("Falta token.", 400);

  const items = await supabaseFetch(
    env,
    `print_items?select=id,approval_token_expires_at&approval_token=eq.${encodeURIComponent(token)}&approval_revoked_at=is.null&limit=1`
  );
  const item = items[0];
  if (!item || (item.approval_token_expires_at && new Date(item.approval_token_expires_at).getTime() <= Date.now())) return jsonError("Link no disponible.", 404);

  const files = await supabaseFetch(
    env,
    `job_files?select=id,print_item_id,r2_key,file_name,content_type&id=eq.${encodeURIComponent(fileId)}&file_type=eq.TEACHER_PREVIEW&limit=1`
  );
  const file = files[0];
  if (!file || file.print_item_id !== item.id) return jsonError("Archivo no disponible para esta pieza.", 404);
  return thumbnail ? streamCatalogThumbnail(env, file) : streamFile(env, file, false);
}

async function handleAdminGetFile(request, env, fileId) {
  const url = new URL(request.url);
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  const authorizedRequest = new Request(request, {
    headers: new Headers({ authorization: `Bearer ${token}` })
  });
  const { role } = await requirePreviewReader(authorizedRequest, env);

  const files = await supabaseFetch(
    env,
    `job_files?select=id,r2_key,file_name,content_type,file_type&id=eq.${encodeURIComponent(fileId)}&limit=1`
  );
  const file = files[0];
  if (!file) return jsonError("Archivo no encontrado.", 404);
  if (role === "assistant" && (file.file_type !== "TEACHER_PREVIEW" || url.searchParams.get("download") === "1")) {
    return jsonError("Este rol solo puede ver previews para revisión.", 403);
  }
  return streamFile(env, file, url.searchParams.get("download") === "1");
}

async function getShare(env, token) {
  const links = await supabaseFetch(
    env,
    `file_share_links?select=id,job_id,print_item_id,link_type,expires_at,revoked_at,created_at&token=eq.${encodeURIComponent(token)}&limit=1`
  );
  const share = links[0];
  if (!share) return null;
  if (share.revoked_at) return null;
  if (new Date(share.expires_at).getTime() <= Date.now()) return null;
  return share;
}

async function getFiles(env, share) {
  const fileType = FILE_TYPE_BY_LINK_TYPE[share.link_type];
  const printItemFilter = share.print_item_id ? `&print_item_id=eq.${share.print_item_id}` : "";
  return supabaseFetch(
    env,
    `job_files?select=id,file_type,r2_key,file_name,content_type,size_bytes,notes&job_id=eq.${share.job_id}&file_type=eq.${fileType}${printItemFilter}&order=created_at.desc`
  );
}

async function renderPreview(request, env, token) {
  const share = await getShare(env, token);
  if (!share || share.link_type !== "TEACHER_PREVIEW") return html(`<div class="alert"><h1>Link no disponible</h1><p>Este link expiró, fue revocado o no existe.</p></div>`, 404);
  const files = await getFiles(env, share);
  const items = files.map((file) => {
    const suffix = `/${encodeURIComponent(file.id)}?token=${encodeURIComponent(token)}`;
    const label = safeText(file.file_name);
    const isPdf = file.content_type === "application/pdf" || /\.pdf$/i.test(file.file_name || "");
    return `<article class="item"><a class="preview" href="/file${suffix}" target="_blank" rel="noopener noreferrer" aria-label="Abrir ${label}">${isPdf ? "Abrir PDF" : `<img src="/file-thumbnail${suffix}" alt="${label}" loading="lazy" decoding="async">`}</a><p><strong>${label}</strong><br><span class="muted">${formatFileSize(file.size_bytes)}</span></p></article>`;
  }).join("");
  return html(`<div class="top"><div><h1>Preview de fotos</h1><p class="muted">Clarisa Rojas Fotografia</p></div></div>${items ? `<section class="grid">${items}</section>` : `<div class="alert">No hay previews registrados.</div>`}`);
}

async function renderDownload(request, env, token) {
  const share = await getShare(env, token);
  if (!share || share.link_type !== "PRINT_DOWNLOAD") return html(`<div class="alert"><h1>Link no disponible</h1><p>Este link expiró, fue revocado o no existe.</p></div>`, 404);
  const files = await getFiles(env, share);
  const url = new URL(request.url);
  if (files.length === 1) return streamFile(env, files[0], true);
  const links = files.map((file) => `<p><a class="button" href="${url.origin}/file/${file.id}?token=${encodeURIComponent(token)}&download=1">Descargar ${safeText(file.file_name)}</a></p>`).join("");
  return html(`<h1>Archivos para imprenta</h1><p class="muted">Descargue los archivos en alta calidad.</p>${links || `<div class="alert">No hay archivos de imprenta registrados.</div>`}`);
}

async function streamFile(env, file, forceDownload) {
  const object = await env.PHOTO_BUCKET.get(file.r2_key);
  if (!object) return jsonError("Archivo no encontrado en R2.", 404);
  const headers = new Headers(corsHeaders());
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "private, max-age=300");
  headers.set("content-type", file.content_type || object.httpMetadata?.contentType || "application/octet-stream");
  if (forceDownload) headers.set("content-disposition", `attachment; filename="${file.file_name.replace(/"/g, "")}"`);
  return new Response(object.body, { headers });
}

async function handleFile(request, env, token, fileId, thumbnail = false) {
  const share = await getShare(env, token);
  if (!share || (thumbnail && share.link_type !== "TEACHER_PREVIEW")) return jsonError("Link no disponible.", 404);
  const files = await getFiles(env, share);
  const file = files.find((item) => item.id === fileId);
  if (!file) return jsonError("Archivo no permitido para este link.", 403);
  if (thumbnail) return streamCatalogThumbnail(env, file);
  const forceDownload = new URL(request.url).searchParams.get("download") === "1" || share.link_type === "PRINT_DOWNLOAD";
  return streamFile(env, file, forceDownload);
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(keepSupabaseActive(env));
  },
  async fetch(request, env) {
    try {
      if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders() });
      const url = new URL(request.url);
      const editorTaskMatch = url.pathname.match(/^\/editor\/tasks\/([^/]+)\/(upload|preview)$/);
      if (editorTaskMatch && request.method === "POST" && editorTaskMatch[2] === "upload") return handleEditorTaskUpload(request, env, editorTaskMatch[1]);
      if (editorTaskMatch && request.method === "GET" && editorTaskMatch[2] === "preview") return handleEditorTaskPreview(request, env, editorTaskMatch[1]);
      if (url.pathname === "/admin/upload" && request.method === "POST") return handleAdminUpload(request, env);
      if (url.pathname === "/admin/catalog/upload" && request.method === "POST") return handleCatalogUpload(request, env);
      if (url.pathname.startsWith("/admin/catalog/package_images/") && request.method === "DELETE") return handleDeletePackageImage(request, env, url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/catalog/diploma_templates/") && request.method === "PATCH") return handleToggleCatalogTemplate(request, env, "diploma_templates", url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/catalog/folder_templates/") && request.method === "PATCH") return handleToggleCatalogTemplate(request, env, "folder_templates", url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/catalog/diploma_templates/") && request.method === "DELETE") return handleDeleteCatalogTemplate(request, env, "diploma_templates", url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/catalog/folder_templates/") && request.method === "DELETE") return handleDeleteCatalogTemplate(request, env, "folder_templates", url.pathname.split("/").pop());
      const thumbnailMatch = url.pathname.match(/^\/admin\/catalog-thumbnail\/(package_images|diploma_templates|folder_templates)\/([^/]+)$/);
      if (thumbnailMatch && request.method === "GET") {
        return await handleAdminGetCatalogFile(request, env, thumbnailMatch[1], thumbnailMatch[2], true);
      }
      if (url.pathname.startsWith("/admin/catalog/") && request.method === "GET") {
        const [, , , table, fileId] = url.pathname.split("/");
        return handleAdminGetCatalogFile(request, env, table, fileId);
      }
      if (url.pathname.startsWith("/catalog-file/") && request.method === "GET") {
        const [, , table, fileId] = url.pathname.split("/");
        return handlePublicCatalogFile(request, env, table, fileId);
      }
      const publicThumb = url.pathname.match(/^\/catalog-thumbnail\/(package_images|diploma_templates|folder_templates)\/([^/]+)$/);
      if (publicThumb && request.method === "GET") return await handlePublicCatalogFile(request, env, publicThumb[1], publicThumb[2], true);
      const itemThumb = url.pathname.match(/^\/print-item-thumbnail\/([^/]+)$/);
      if (itemThumb && request.method === "GET") return await handlePublicPrintItemFile(request, env, itemThumb[1], true);
      if (url.pathname.startsWith("/print-item-file/") && request.method === "GET") return handlePublicPrintItemFile(request, env, url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/files/") && request.method === "GET") return handleAdminGetFile(request, env, url.pathname.split("/").pop());
      if (url.pathname.startsWith("/admin/files/") && request.method === "DELETE") return handleAdminDeleteFile(request, env, url.pathname.split("/").pop());
      const token = url.searchParams.get("token");
      if (!token) return html(`<div class="alert"><h1>Falta token</h1><p>Abra el link completo que recibió.</p></div>`, 400);
      if (url.pathname === "/preview") return renderPreview(request, env, token);
      if (url.pathname === "/download") return renderDownload(request, env, token);
      const shareThumb = url.pathname.match(/^\/file-thumbnail\/([^/]+)$/);
      if (shareThumb && request.method === "GET") return await handleFile(request, env, token, shareThumb[1], true);
      if (url.pathname.startsWith("/file/")) return handleFile(request, env, token, url.pathname.split("/").pop());
      return html(`<div class="alert"><h1>Link no encontrado</h1></div>`, 404);
    } catch (error) {
      return jsonError(error.message || "Error interno.", 500);
    }
  }
};
