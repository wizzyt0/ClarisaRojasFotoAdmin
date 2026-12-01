import { supabase } from "./supabase.js?v=20261130-or-filter-fix";
import { mergeDiplomaPdfs, readDiplomaRoster } from "./diploma-pdf.js?v=20261130-print-batch";
import { diplomaName } from "./diploma-roster.js?v=20261201-school-level-flow";

const nameLength = (name) => Array.from(name.trim().normalize("NFC")).length;

export function canvaDesignId(value) {
  try {
    const url = new URL(value);
    if (url.origin !== "https://www.canva.com" || url.username || url.password) return "";
    return url.pathname.match(/^\/design\/(DA[A-Za-z0-9_-]{6,50})(?:\/|$)/)?.[1] || "";
  } catch {
    return "";
  }
}

function canvaThumbnailUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".canva.com") ? url.href : "";
  } catch {
    return "";
  }
}

export function diplomaFields(student, school, director, teacher) {
  return { alumno: student.trim(), escuela: school.trim(), director: director.trim(), maestro: teacher.trim() };
}

const schoolKey = (value) => String(value || "").normalize("NFC").trim()
  .replace(/\s+/gu, " ").toLocaleLowerCase("es-MX");

export function teacherSchoolIds(profiles, name) {
  const key = schoolKey(name);
  return [...new Set(profiles.filter((profile) => key && profile.clients?.is_active === true &&
    schoolKey(profile.school_name) === key).map((profile) => profile.client_id))];
}

async function teacherGroups(schoolName) {
  const schools = await supabase.from("school_profiles").select("client_id,school_name,clients!inner(is_active)")
    .eq("clients.is_active", true);
  if (schools.error) throw schools.error;
  const ids = teacherSchoolIds(schools.data || [], schoolName);
  if (ids.length !== 1) return { choices: [], ambiguous: ids.length > 1 };
  const jobs = await supabase.from("jobs").select("id,title,event_date,school_groups(id,group_name,teacher_name)")
    .eq("client_id", ids[0]).order("created_at", { ascending: false });
  if (jobs.error) throw jobs.error;
  const choices = (jobs.data || []).flatMap((job) => (job.school_groups || []).map((group) => ({
    id: group.id,
    label: [job.title, job.event_date, group.group_name, group.teacher_name || "Sin maestra registrada"].filter(Boolean).join(" · "),
    teacher: group.teacher_name || ""
  })));
  return { choices, ambiguous: false };
}

async function callCanva(action, data = {}) {
  const { data: auth } = await supabase.auth.getSession();
  if (!auth?.session?.access_token) throw new Error("Vuelve a iniciar sesión en Clarisa Rojas.");
  const response = await fetch("./diploma-canva.php", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.session.access_token },
    body: JSON.stringify({ action, ...data }),
    signal: AbortSignal.timeout(25000)
  });
  if (action === "export_pdf" && response.ok && response.headers.get("Content-Type")?.startsWith("application/pdf")) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(result.message || "No se pudo conectar con el servicio de Canva."), { status: response.status });
  }
  if (action === "export_pdf") throw new Error("Canva no devolvió un PDF.");
  return result;
}

export function initDiplomaWorkflow({ canGenerate }) {
  const get = (id) => document.getElementById(id);
  const drop = get("rosterDrop"), fileInput = get("rosterFile"), form = get("rosterReview");
  const rows = get("rosterRows"), school = get("rosterSchool"), director = get("rosterDirector");
  const teacher = get("rosterTeacher"), findTeacher = get("rosterFindTeacher");
  const groupField = get("rosterGroupField"), group = get("rosterGroup"), teacherStatus = get("rosterTeacherStatus");
  const design = get("rosterDesign"), confirm = get("rosterConfirmed"), status = get("rosterCanvaStatus");
  const schoolLevel = get("rosterSchoolLevel");
  const designUrl = get("rosterDesignUrl");
  const designOptions = get("rosterDesignOptions"), designStatus = get("rosterDesignStatus");
  const visibleCount = get("rosterVisibleCount"), visibleStatus = get("rosterVisibleStatus");
  const authLink = get("rosterAuthLink"), connect = get("rosterConnect");
  const changeDesign = get("rosterChangeDesign"), selectAll = get("rosterSelectAll");
  const editTemplate = get("rosterEditTemplate");
  const connectionStatus = get("rosterConnectionStatus");
  get("rosterCanvaDesignControls").hidden = !canGenerate;
  const download = get("rosterDownloadPdf"), pdfStatus = get("rosterPdfStatus");
  let selectedRows = [];
  let busy = false;
  let loading = 0;
  let lookup = 0;
  let teachers = new Map();
  let filledGroupTeacher = "";
  let connectionWatch = null;
  let connectionChecks = 0;
  let allowedDesignIds = [];
  let designRefreshPending = false;

  async function getAllowedDesignIds() {
    const level = schoolLevel.value;
    let query = supabase.from("diploma_templates").select("canva_url,school_level").eq("is_active", true);
    if (level !== "KINDER") query = query.eq("school_level", level);
    const { data: rows, error } = await query;
    if (error) throw error;
    const ids = [...new Set((rows || [])
      .filter((row) => (row.school_level ?? "KINDER") === level)
      .map((row) => canvaDesignId(row.canva_url)).filter(Boolean))];
    if (!ids.length) return [];
    const result = await callCanva("autofill_catalog", { school_level: level, design_ids: ids });
    return [...new Set((result.designs || []).flatMap((item) => [item.requested_id, item.design_id]))];
  }

  function setConnectedState(connected) {
    if (connected) {
      connect.hidden = true;
      connect.textContent = "Canva conectado";
      connect.disabled = true;
      authLink.hidden = true;
      connectionStatus.textContent = "Canva está conectado. Cargando tus plantillas Autofill…";
      loadCanvaDesigns();
      return;
    }
    connect.hidden = false;
    connect.disabled = false;
    connect.textContent = "Conectar Canva";
  }

  async function checkCanvaConnection() {
    try {
      const { connected } = await callCanva("status");
      if (connected) {
        if (connectionWatch) clearInterval(connectionWatch);
        connectionWatch = null;
        setConnectedState(true);
      }
    } catch (error) {
      connectionStatus.textContent = error.message || "No se pudo revisar la conexión con Canva.";
    }
  }

  function watchForCanvaAuthorization() {
    if (connectionWatch) clearInterval(connectionWatch);
    connectionChecks = 0;
    connectionWatch = setInterval(() => {
      connectionChecks += 1;
      if (document.visibilityState === "visible") checkCanvaConnection();
      if (connectionChecks >= 100) {
        clearInterval(connectionWatch);
        connectionWatch = null;
      }
    }, 3000);
  }

  function toggleDesignGallery(collapsed) {
    changeDesign.hidden = !collapsed;
    editTemplate.hidden = !collapsed;
    get("rosterDesignSearchControls").hidden = true;
    get("rosterDirectDesign").hidden = true;
    designStatus.hidden = collapsed;
    moreDesigns.hidden = true;
    designOptions.classList.toggle("is-compact", collapsed);
    designOptions.querySelectorAll("[data-design-id]").forEach((card) => {
      card.hidden = collapsed && card.dataset.designId !== design.value;
    });
  }

  function selectDesign(id) {
    design.value = id;
    designUrl.value = "";
    editTemplate.href = `https://www.canva.com/design/${id}/edit`;
    designOptions.querySelectorAll("[data-design-id]").forEach((card) => {
      const selected = card.dataset.designId === id;
      card.setAttribute("aria-checked", String(selected));
      card.classList.toggle("selected", selected);
    });
    confirm.checked = false;
    toggleDesignGallery(true);
    changeDesign.focus();
  }

  const loadDesigns = get("rosterLoadCanvaDesigns"), moreDesigns = get("rosterMoreDesigns");
  let designContinuation = "";
  let designSearch = "";
  let designsBusy = false;

  function renderDesigns(items, append = false) {
    if (!append) designOptions.replaceChildren();
    const existing = new Set([...designOptions.querySelectorAll("[data-design-id]")].map((card) => card.dataset.designId));
    for (const item of [...items].sort((a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)))) {
      const id = canvaDesignId(`https://www.canva.com/design/${item.id}/edit`);
      if (!id || existing.has(id)) continue;
      const card = document.createElement("button");
      card.type = "button";
      card.className = "roster-design-card";
      card.dataset.designId = id;
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", "false");
      const preview = document.createElement("span");
      preview.className = "roster-design-preview";
      preview.setAttribute("role", "img");
      preview.setAttribute("aria-label", `Miniatura de ${item.title}`);
      const thumbnailUrl = canvaThumbnailUrl(item.thumbnail_url);
      if (thumbnailUrl) {
        const image = document.createElement("img");
        image.alt = "";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.src = thumbnailUrl;
        image.addEventListener("load", () => { card.dataset.thumbState = "loaded"; }, { once: true });
        image.addEventListener("error", () => {
        card.dataset.thumbState = "failed";
        const message = document.createElement("span");
        message.className = "roster-design-thumb-status roster-design-error";
        message.textContent = "Vista previa no disponible";
        preview.replaceChildren(message);
        }, { once: true });
        preview.append(image);
      } else {
        const message = document.createElement("span");
        message.className = "roster-design-thumb-status roster-design-error";
        message.textContent = "Miniatura no disponible";
        card.dataset.thumbState = "failed";
        preview.append(message);
      }
      const name = document.createElement("span");
      name.className = "roster-design-name";
      name.textContent = item.title || "Diseño sin título";
      if (item.is_primary) {
        const badge = document.createElement("span");
        badge.className = "roster-design-primary";
        badge.textContent = "Plantilla principal · Autofill";
        card.append(preview, badge, name);
      } else {
        card.append(preview, name);
      }
      card.addEventListener("click", () => selectDesign(id));
      designOptions.append(card);
      existing.add(id);
    }
    const count = designOptions.querySelectorAll("[data-design-id]").length;
    designStatus.textContent = count ? `${count} diseños encontrados. Elige una miniatura.` : "No se encontraron diseños. Prueba otra búsqueda.";
  }

  async function loadCanvaDesigns({ append = false } = {}) {
    if (designsBusy) {
      designRefreshPending = true;
      return;
    }
    designsBusy = true;
    const loadingLevel = schoolLevel.value;
    loadDesigns.disabled = true;
    moreDesigns.disabled = true;
    designStatus.textContent = "Buscando tus diseños en Canva…";
    try {
      if (!append) {
        designContinuation = "";
        designSearch = get("rosterDesignSearch").value.trim();
        design.value = "";
        designOptions.replaceChildren();
        designStatus.textContent = "Cargando solo las plantillas Autofill de este nivel…";
        allowedDesignIds = await getAllowedDesignIds();
        if (loadingLevel !== schoolLevel.value) return;
      }
      connectionStatus.textContent = "Canva está conectado.";
      if (!allowedDesignIds.length) {
        designStatus.textContent = `No hay plantillas Autofill aprobadas registradas para ${schoolLevel.value === "KINDER" ? "Preescolar / Kinder" : "Primaria"}. Agrégalas al catálogo con el nivel correcto.`;
        return;
      }
      const result = await callCanva("designs", { school_level: loadingLevel, allowed_design_ids: allowedDesignIds, query: designSearch, continuation: append ? designContinuation : "" });
      if (loadingLevel !== schoolLevel.value) return;
      renderDesigns(result.items || [], append);
      designContinuation = result.continuation || "";
      connectionStatus.textContent = "Canva está conectado.";
      connect.textContent = "Canva conectado";
      connect.disabled = true;
      document.dispatchEvent(new CustomEvent("diploma-autofill-scan"));
      toggleDesignGallery(!changeDesign.hidden);
    } catch (error) {
      designStatus.textContent = error.message || "No se pudieron cargar los diseños de Canva.";
      if (error.status === 409) {
        setConnectedState(false);
        connectionStatus.textContent = "Vuelve a conectar Canva.";
      } else {
        connectionStatus.textContent = "No se pudieron cargar las plantillas de Canva.";
      }
      moreDesigns.hidden = true;
    } finally {
      designsBusy = false;
      loadDesigns.disabled = false;
      moreDesigns.disabled = false;
      if (designRefreshPending) {
        designRefreshPending = false;
        loadCanvaDesigns();
      }
    }
  }

  loadDesigns.addEventListener("click", () => loadCanvaDesigns());
  schoolLevel.addEventListener("change", () => {
    design.value = "";
    designUrl.value = "";
    confirm.checked = false;
    allowedDesignIds = [];
    editTemplate.hidden = true;
    changeDesign.hidden = true;
    toggleDesignGallery(false);
    if (connect.disabled) loadCanvaDesigns();
  });
  moreDesigns.addEventListener("click", () => loadCanvaDesigns({ append: true }));
  changeDesign.addEventListener("click", () => {
    toggleDesignGallery(false);
    (designOptions.querySelector('[aria-checked="true"]') || get("rosterDesignSearch")).focus();
  });

  function updateVisibleRows() {
    const limit = visibleCount.value === "all" ? selectedRows.length : Number(visibleCount.value) || 5;
    let visible = 0;
    for (const [index, row] of selectedRows.entries()) {
      row.element.hidden = index >= limit;
      if (!row.element.hidden) visible++;
    }
    const eligible = selectedRows.filter(({ state }) => state === "new");
    const included = eligible.filter(({ included }) => included.checked).length;
    selectAll.disabled = !eligible.length;
    selectAll.checked = included > 0;
    selectAll.indeterminate = included > 0 && included < eligible.length;
    visibleStatus.textContent = `Se muestran ${visible} de ${selectedRows.length}; ${included} incluidos en el lote.`;
  }

  function reorderRows() {
    selectedRows.sort((a, b) => nameLength(b.input.value) - nameLength(a.input.value) || a.index - b.index);
    rows.append(...selectedRows.map(({ element }) => element));
    updateVisibleRows();
  }
  selectAll.addEventListener("change", () => {
    for (const row of selectedRows) {
      if (row.state !== "new") continue;
      row.included.checked = row.input.required = selectAll.checked;
    }
    updateVisibleRows();
  });
  visibleCount.addEventListener("change", updateVisibleRows);
  designUrl.addEventListener("input", () => {
    if (!designUrl.value.trim()) return;
    design.value = "";
    designOptions.querySelectorAll("[data-design-id]").forEach((card) => {
      card.setAttribute("aria-checked", "false");
      card.classList.remove("selected");
    });
    confirm.checked = false;
  });

  function clearTeacherLookup() {
    lookup++;
    findTeacher.disabled = false;
    groupField.hidden = true;
    group.replaceChildren();
    teachers = new Map();
    teacherStatus.textContent = "";
  }
  school.addEventListener("input", () => {
    if (teacher.value === filledGroupTeacher) teacher.value = "";
    filledGroupTeacher = "";
    clearTeacherLookup();
  });
  findTeacher.addEventListener("click", async () => {
    if (!school.value.trim() || busy) return;
    clearTeacherLookup();
    const request = lookup;
    findTeacher.disabled = true;
    teacherStatus.textContent = "Buscando grupos…";
    try {
      const { choices, ambiguous } = await teacherGroups(school.value);
      if (request !== lookup) return;
      if (!choices.length) {
        teacherStatus.textContent = ambiguous
          ? "Hay varias escuelas con ese nombre. Escribe el nombre de la maestra o maestro del grupo."
          : "No se encontraron grupos de esa escuela. Puedes escribir el nombre.";
        return;
      }
      group.add(new Option("Seleccionar trabajo y grupo", ""));
      for (const option of choices) {
        teachers.set(option.id, option.teacher);
        group.add(new Option(option.label, option.id));
      }
      groupField.hidden = false;
      teacherStatus.textContent = "";
    } catch {
      if (request === lookup) teacherStatus.textContent = "No se pudo consultar los grupos. Puedes escribir el nombre.";
    } finally {
      if (request === lookup) findTeacher.disabled = false;
    }
  });
  group.addEventListener("change", () => {
    if (!group.value) return;
    filledGroupTeacher = teachers.get(group.value) || "";
    teacher.value = diplomaName(filledGroupTeacher);
    teacherStatus.textContent = filledGroupTeacher ? "" : "Este grupo no tiene nombre registrado. Escríbelo para este lote.";
    confirm.checked = false;
  });
  teacher.addEventListener("blur", () => { teacher.value = diplomaName(teacher.value); });

  get("diplomaWorkflow").hidden = false;
  get("rosterCanvaControls").hidden = !canGenerate;

  function buildRow(student, position) {
    const tr = rows.insertRow();
    tr.hidden = position >= 5;
    const included = document.createElement("input");
    included.type = "checkbox";
    included.checked = position < 5;
    included.setAttribute("aria-label", `Incluir fila ${student.number}`);
    tr.insertCell().append(included);
    const input = document.createElement("input");
    input.className = "input";
    input.value = student.name;
    input.required = included.checked;
    input.maxLength = 200;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("autocorrect", "off");
    input.setAttribute("aria-label", `Alumno de la fila ${student.number}`);
    included.addEventListener("change", () => { input.required = included.checked; updateVisibleRows(); });
    input.addEventListener("change", reorderRows);
    tr.insertCell().append(input);
    const original = document.createElement("button");
    original.type = "button";
    original.className = "btn";
    original.title = "Usar la escritura exacta del PDF";
    original.textContent = student.original;
    original.addEventListener("click", () => {
      input.value = student.original;
      confirm.checked = false;
      reorderRows();
    });
    tr.insertCell().append(original);
    return { element: tr, included, input, original, index: student.index, output: tr.insertCell(), state: "new" };
  }

  async function load(file) {
    if (!file || busy) return;
    if (selectedRows.some(({ state }) => state !== "new") && !window.confirm("¿Cerrar la revisión actual? Los diseños ya creados seguirán en Canva.")) return;
    const sequence = ++loading;
    fileInput.value = "";
    form.hidden = true;
    rows.replaceChildren();
    selectedRows = [];
    confirm.checked = false;
    status.textContent = "";
    pdfStatus.textContent = "";
    download.hidden = true;
    school.value = director.value = teacher.value = filledGroupTeacher = "";
    clearTeacherLookup();
    visibleCount.value = "5";
    visibleStatus.textContent = "";
    get("rosterWarnings").hidden = true;
    get("rosterStatus").textContent = "Leyendo el PDF en este dispositivo…";
    try {
      const roster = await readDiplomaRoster(file);
      if (sequence !== loading) return;
      const warningList = get("rosterWarnings");
      warningList.replaceChildren(...roster.warnings.map((warning) => {
        const li = document.createElement("li"); li.textContent = warning; return li;
      }));
      warningList.hidden = !roster.warnings.length;
      if (!roster.students.length) throw new Error("No se encontraron alumnos. Verifica que sea un padrón con texto seleccionable; esta herramienta no usa OCR.");
      school.value = roster.school;
      director.value = roster.director;
      selectedRows = roster.students.map((student, index) => ({ ...student, index }))
        .sort((a, b) => nameLength(b.name) - nameLength(a.name)).map(buildRow);
      form.hidden = false;
      get("rosterStatus").textContent = `${selectedRows.length} alumnos para revisar.`;
      updateVisibleRows();
    } catch (error) {
      if (sequence === loading) get("rosterStatus").textContent = error.message || "No se pudo leer el PDF.";
    }
  }
  drop.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => load(fileInput.files[0]));
  drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("dragover"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("dragover");
    load(event.dataTransfer.files[0]);
  });
  if (!canGenerate) {
    form.addEventListener("submit", (event) => event.preventDefault());
    return;
  }
  form.addEventListener("input", ({ target }) => { if (target !== confirm) confirm.checked = false; });
  connect.addEventListener("click", async () => {
    connect.disabled = true;
    authLink.hidden = true;
    try {
      const { url } = await callCanva("connect");
      const authorization = new URL(url);
      if (authorization.origin !== "https://www.canva.com" || authorization.pathname !== "/api/oauth/authorize") throw new Error("Destino de autorización no válido.");
      authLink.href = authorization.href;
      authLink.hidden = false;
      connectionStatus.textContent = "Autoriza Canva en la pestaña que se abrió; la lista se actualizará automáticamente.";
      watchForCanvaAuthorization();
      authLink.focus();
    } catch (error) {
      connectionStatus.textContent = error.message;
    } finally {
      connect.disabled = false;
    }
  });
  callCanva("status").then(({ connected }) => {
    if (connected) setConnectedState(true);
    else {
      setConnectedState(false);
      connectionStatus.textContent = "Conecta Canva para ver tus plantillas Autofill.";
      designStatus.textContent = "Conecta Canva para ver tus diseños y sus miniaturas.";
    }
  }).catch((error) => {
    setConnectedState(false);
    connectionStatus.textContent = error.message;
  });

  async function check(row) {
    const info = await callCanva("poll", { key: row.key });
    row.state = info.state;
    row.output.textContent = { pending: "En proceso", failed: "Canva no generó el diploma", unknown: "Resultado no confirmado", done: "Creado en Canva" }[info.state] || "Resultado no confirmado";
    const url = info.state === "done" && canvaDesignId(info.url);
    if (url) {
      const link = document.createElement("a");
      link.href = info.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Abrir diploma";
      row.output.replaceChildren(link);
      if (info.filed === false) row.output.append(" · No se pudo mover a Diplomas generados.");
      download.hidden = false;
    }
    if (info.state === "pending" || info.state === "unknown") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = "Consultar estado";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await check(row); } catch { button.disabled = false; }
      });
      row.output.append(" ", button);
    }
  }

  download.addEventListener("click", async () => {
    if (busy) return;
    const completed = selectedRows.filter(({ state }) => state === "done");
    if (!completed.length) return;
    busy = download.disabled = get("rosterGenerate").disabled = true;
    try {
      const files = [];
      let totalBytes = 0;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      for (const [offset, row] of completed.entries()) {
        pdfStatus.textContent = `Preparando PDF: ${offset + 1} de ${completed.length}…`;
        const started = Date.now();
        await callCanva("export", { key: row.key });
        let result;
        for (let attempt = 0; attempt < 30; attempt++) {
          result = await callCanva("export_poll", { key: row.key });
          if (result.state === "done") break;
          await pause(1500);
        }
        if (result?.state !== "done" || !Number.isInteger(result.files) || result.files < 1) {
          throw new Error("Canva aún no terminó de preparar el PDF. Vuelve a intentar la descarga.");
        }
        for (let index = 0; index < result.files; index++) {
          const file = await callCanva("export_pdf", { key: row.key, index });
          totalBytes += file.length;
          if (totalBytes > 100 * 1024 * 1024) throw new Error("El PDF es demasiado grande. Genera lotes más pequeños.");
          files.push(file);
        }
        if (offset + 1 < completed.length) await pause(Math.max(0, 3200 - (Date.now() - started)));
      }
      const pdf = await mergeDiplomaPdfs(files);
      const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "diplomas.pdf";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      pdfStatus.textContent = `PDF descargado con ${completed.length} diplomas creados.`;
    } catch (error) {
      pdfStatus.textContent = error.message || "No se pudo descargar el PDF.";
    } finally {
      busy = download.disabled = get("rosterGenerate").disabled = false;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !confirm.checked) return;
    const payloads = selectedRows.filter((row) => row.included.checked && row.state === "new")
      .map((row) => ({ row, fields: diplomaFields(row.input.value, school.value, director.value, teacher.value) }));
    if (!payloads.length || payloads.some(({ fields }) => Object.values(fields).some((value) => !value))) {
      status.textContent = "Selecciona al menos un alumno sin procesar y completa los cuatro campos.";
      return;
    }
    const designId = designUrl.value.trim() ? canvaDesignId(designUrl.value.trim()) : design.value;
    if (!designId) {
      status.textContent = "Selecciona un diseño o pega la dirección completa de su editor en Canva.";
      return;
    }
    busy = true;
    const controls = [...form.querySelectorAll("input, select, button"), drop].filter((el) => !el.disabled);
    controls.forEach((el) => { el.disabled = true; });
    let sent = 0;
    try {
      await callCanva("prepare", { design: designId, school_level: schoolLevel.value, allowed_design_ids: allowedDesignIds });
      for (const { row, fields } of payloads) {
        status.textContent = `Enviando ${sent + 1} de ${payloads.length}…`;
        row.key = crypto.randomUUID();
        row.state = "unknown";
        row.output.textContent = "Enviando…";
        try {
          await callCanva("create", { key: row.key, design: designId, school_level: schoolLevel.value, fields });
          sent++;
          await check(row);
        } catch (error) {
          try { await check(row); } catch { row.output.textContent = "Resultado no confirmado."; }
          throw error;
        }
      }
      for (let round = 0; round < 4; round++) {
        const pending = payloads.filter(({ row }) => row.state === "pending");
        if (!pending.length) break;
        status.textContent = `Consultando ${pending.length} diplomas pendientes…`;
        await new Promise((resolve) => setTimeout(resolve, 1800));
        for (const { row } of pending) {
          try { await check(row); } catch { /* El botón permite consultar sin volver a generar. */ }
        }
      }
      const created = payloads.filter(({ row }) => row.state === "done").length;
      status.textContent = `${created} de ${sent} diplomas creados. Revisa el estado de cada fila.`;
    } catch (error) {
      status.textContent = `${error.message} No se repetirán las filas ya enviadas.`;
    } finally {
      busy = false;
      controls.forEach((el) => { el.disabled = false; });
      for (const row of selectedRows) {
        if (row.state === "new") continue;
        row.included.disabled = row.input.disabled = row.original.disabled = true;
        row.input.required = false;
      }
      updateVisibleRows();
      confirm.checked = false;
    }
  });
}
