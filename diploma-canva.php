<?php
declare(strict_types=1);
const DIPLOMA_FIELDS = ['Alumno', 'Escuela', 'Director', 'Maestro'];
const TEMPLATE_FOLDER = 'FAHca73-THY';
const OUTPUT_FOLDER = 'FAHca8P1vpQ';
const PRIMARY_TEMPLATE = 'DAHYZTYuFwU';
// The approved-folder copy remains as the approval marker; generation uses the original Autofill design.
const TEMPLATE_SOURCES = ['DAHca4YEXMQ' => 'DAHYZTYuFwU'];

header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'");

function reply(int $status, array $body): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function upstream(string $url, array $headers, ?string $body = null): array {
    $curl = curl_init($url);
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => 7, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_HTTPHEADER => $headers
    ]);
    if ($body !== null) {
        curl_setopt($curl, CURLOPT_POST, true);
        curl_setopt($curl, CURLOPT_POSTFIELDS, $body);
    }
    $raw = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    curl_close($curl);
    return [$status, is_string($raw) ? (json_decode($raw, true) ?: []) : []];
}

function canva(string $path, string $token, ?array $body = null): array {
    return upstream('https://api.canva.com/rest/v1' . $path,
        ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
        $body === null ? null : json_encode($body, JSON_THROW_ON_ERROR));
}

function normalizeSchoolLevel(mixed $value): string {
    if (!is_string($value) || !in_array($value, ['KINDER', 'PRIMARY'], true)) {
        reply(400, ['message' => 'Selecciona Preescolar / Kinder o Primaria.']);
    }
    return $value;
}

function catalogDesignIds(array $headers, array $config, string $schoolLevel): array {
    $url = $config['supabase_url'] . '/rest/v1/diploma_templates?' . http_build_query([
        'select' => 'school_level,canva_url', 'is_active' => 'eq.true', 'limit' => 1000
    ], '', '&', PHP_QUERY_RFC3986);
    [$status, $rows] = upstream($url, $headers);
    if ($status !== 200 || !is_array($rows) || !array_is_list($rows)) {
        reply($status === 401 ? 401 : ($status === 403 ? 403 : 502), ['message' => 'No se pudo validar el catálogo de diplomas.']);
    }
    $ids = [];
    foreach ($rows as $row) {
        if (!is_array($row) || (($row['school_level'] ?? 'KINDER') ?: 'KINDER') !== $schoolLevel) continue;
        $url = $row['canva_url'] ?? '';
        if (!is_string($url) || !preg_match('~^https://www\.canva\.com/design/(DA[A-Za-z0-9_-]{6,50})(?:/|$)~', $url, $matches)) continue;
        $requestedId = $matches[1];
        $ids[$requestedId] = true;
        $ids[TEMPLATE_SOURCES[$requestedId] ?? $requestedId] = true;
    }
    return $ids;
}

function templateFolderItems(string $token, string $folderId, string $type, string $cursor): array {
    [$status, $response] = canva('/folders/' . rawurlencode($folderId) . '/items?' . http_build_query([
        'limit' => $type === 'design' ? 8 : 100, 'item_types' => $type, 'sort_by' => 'title_ascending',
        'continuation' => $cursor !== '' ? $cursor : null
    ], '', '&', PHP_QUERY_RFC3986), $token);
    if ($status === 401) reply(409, ['message' => 'La conexión con Canva venció. Vuelve a conectarla.']);
    if ($status === 403) reply(403, ['message' => 'Vuelve a conectar Canva y autoriza la lectura de carpetas.']);
    if ($status !== 200 || !is_array($response['items'] ?? null)) {
        reply(502, ['message' => 'No se pudo abrir la carpeta Plantillas de diplomas en Canva.']);
    }
    return $response;
}

function approvedDesigns(string $token, string $cursor = '', string $schoolLevel = 'KINDER'): array {
    $folderId = TEMPLATE_FOLDER;
    if ($schoolLevel === 'PRIMARY') {
        $folderId = '';
        $folderCursor = '';
        for ($page = 0; $page < 10; $page++) {
            $folders = templateFolderItems($token, TEMPLATE_FOLDER, 'folder', $folderCursor);
            foreach ($folders['items'] as $item) {
                $folder = $item['folder'] ?? [];
                $id = $folder['id'] ?? null;
                if (($item['type'] ?? '') !== 'folder' || ($folder['name'] ?? '') !== 'Primaria' || !is_string($id) || $id === '') continue;
                if ($folderId !== '' && $folderId !== $id) reply(409, ['message' => 'Hay dos subcarpetas Primaria en Plantillas de diplomas.']);
                $folderId = $id;
            }
            $folderCursor = $folders['continuation'] ?? '';
            if (!is_string($folderCursor) || $folderCursor === '') break;
        }
        if ($folderId === '') return ['items' => []];
    }
    return templateFolderItems($token, $folderId, 'design', $cursor);
}

function hasAutofillFields(string $token, string $designId): bool {
    $cached = $_SESSION['autofill_validation'][$designId] ?? null;
    if (is_array($cached) && ($cached['expires'] ?? 0) > time()) return (bool) ($cached['valid'] ?? false);
    [$status, $response] = canva('/designs/' . rawurlencode($designId) . '/dataset', $token);
    if ($status === 401) reply(409, ['message' => 'La conexión con Canva venció. Vuelve a conectarla.']);
    if ($status === 403) reply(403, ['message' => 'Canva no permitió validar los campos. Revisa el permiso design:content:read.']);
    if ($status !== 200) return false;
    $valid = true;
    foreach (DIPLOMA_FIELDS as $field) {
        if (($response['dataset'][$field]['type'] ?? '') !== 'text') $valid = false;
    }
    $_SESSION['autofill_validation'][$designId] = ['valid' => $valid, 'expires' => time() + 900];
    return $valid;
}

function streamDiplomaPdf(string $url): never {
    if (!preg_match('~^https://export-download\.canva\.com/[^\s]+$~D', $url)) {
        reply(502, ['message' => 'Canva devolvió una dirección de descarga no reconocida.']);
    }
    $data = '';
    $curl = curl_init($url);
    curl_setopt_array($curl, [
        CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 15, CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$data): int {
            if (strlen($data) + strlen($chunk) > 24 * 1024 * 1024) return 0;
            $data .= $chunk;
            return strlen($chunk);
        }
    ]);
    $ok = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    curl_close($curl);
    if (!$ok || $status !== 200 || !str_starts_with($data, '%PDF-')) {
        reply(502, ['message' => 'No se pudo descargar el PDF exportado por Canva.']);
    }
    header('Content-Type: application/pdf');
    header('Content-Disposition: attachment; filename=diploma.pdf');
    echo $data;
    exit;
}

function base64url(string $bytes): string {
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}

function oauthPage(string $text): never {
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><html lang="es"><meta charset="utf-8"><title>Conexión con Canva</title><p>'
        . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</p></html>';
    exit;
}

$configPath = dirname(__DIR__) . '/clarisa-diploma-canva-config.php';
if (!is_readable($configPath) || !function_exists('curl_init')) {
    reply(503, ['message' => 'La conexión de Canva todavía no está configurada en el servidor.']);
}
$config = require $configPath;
foreach (['origin', 'redirect_uri', 'client_id', 'client_secret', 'supabase_url', 'supabase_key'] as $setting) {
    if (empty($config[$setting]) || !is_string($config[$setting])) reply(503, ['message' => 'La configuración de Canva está incompleta.']);
}
if (!preg_match('~^https://[a-z0-9.-]+$~D', $config['origin']) ||
    $config['redirect_uri'] !== $config['origin'] . '/diploma-canva.php' ||
    !preg_match('~^https://[a-z0-9.-]+\.supabase\.co$~D', $config['supabase_url'])) {
    reply(503, ['message' => 'Revisa las direcciones configuradas para Canva.']);
}

// The separate cPanel document root keeps the legacy Canva callback intact.
if (basename(__DIR__) === 'admin.clarisarojasfoto.com') {
    $config['origin'] = 'https://admin.clarisarojasfoto.com';
    $config['redirect_uri'] = $config['origin'] . '/diploma-canva.php';
}

ini_set('session.use_strict_mode', '1');
ini_set('session.use_only_cookies', '1');
session_name('__Host-clarisaDiploma');
session_set_cookie_params(['path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
if (!session_start()) reply(503, ['message' => 'No se pudo abrir la sesión de Canva.']);

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $flow = $_SESSION['oauth'] ?? null;
    if (!$flow || $flow['expires'] < time() || !is_string($_GET['state'] ?? null) ||
        !hash_equals($flow['state'], $_GET['state'])) {
        oauthPage('La autorización no coincide con esta sesión o venció. Vuelve a Diplomas.');
    }
    unset($_SESSION['oauth']);
    $code = $_GET['code'] ?? null;
    if (!is_string($code) || $code === '' || strlen($code) > 2048) oauthPage('No se concedió el acceso a Canva. Puedes cerrar esta pestaña.');
    [$status, $token] = upstream('https://api.canva.com/rest/v1/oauth/token', [
        'Authorization: Basic ' . base64_encode($config['client_id'] . ':' . $config['client_secret']),
        'Content-Type: application/x-www-form-urlencoded'
    ], http_build_query(['grant_type' => 'authorization_code', 'code' => $code,
        'code_verifier' => $flow['verifier'], 'redirect_uri' => $config['redirect_uri']]));
    if ($status !== 200 || !is_string($token['access_token'] ?? null)) {
        oauthPage('Canva no pudo completar la conexión. Vuelve a Diplomas y revisa la configuración.');
    }
    session_regenerate_id(true);
    $_SESSION['canva'] = ['user' => $flow['user'], 'token' => $token['access_token'],
        'expires' => time() + max(0, min(3600, (int) ($token['expires_in'] ?? 0)) - 30)];
    unset($_SESSION['designs']);
    oauthPage('Canva conectado. Cierra esta pestaña y vuelve a Diplomas. Tus nombres siguen en la pestaña original.');
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_ORIGIN'] ?? '') !== $config['origin'] ||
    !preg_match('/^application\/json(?:;|$)/i', $_SERVER['CONTENT_TYPE'] ?? '')) {
    reply(403, ['message' => 'Abre el flujo desde la página de Diplomas.']);
}
$raw = file_get_contents('php://input', false, null, 0, 4097);
if ($raw === false || strlen($raw) > 4096) reply(413, ['message' => 'La solicitud excede el tamaño permitido.']);
$input = json_decode($raw, true);
if (!is_array($input) || !is_string($input['action'] ?? null)) reply(400, ['message' => 'Solicitud no válida.']);

$auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
if (!preg_match('/^Bearer [A-Za-z0-9._-]{20,4096}$/D', $auth)) reply(401, ['message' => 'Vuelve a iniciar sesión en Clarisa Rojas.']);
$headers = ['Authorization: ' . $auth, 'apikey: ' . $config['supabase_key']];
[$status, $user] = upstream($config['supabase_url'] . '/auth/v1/user', $headers);
$userId = $user['id'] ?? '';
if ($status !== 200 || !is_string($userId) || !preg_match('/^[a-f0-9-]{36}$/D', $userId)) {
    reply(401, ['message' => 'Vuelve a iniciar sesión en Clarisa Rojas.']);
}
[$status, $roles] = upstream($config['supabase_url'] . '/rest/v1/staff_roles?select=role&user_id=eq.' . $userId, $headers);
if ($status !== 200 || ($roles[0]['role'] ?? '') !== 'owner') {
    reply(403, ['message' => 'Solo la cuenta propietaria puede enviar datos a Canva.']);
}
if (($_SESSION['user'] ?? '') !== $userId) {
    $_SESSION = ['user' => $userId];
    session_regenerate_id(true);
}

$action = $input['action'];
$connection = $_SESSION['canva'] ?? [];
$connected = ($connection['user'] ?? '') === $userId && ($connection['expires'] ?? 0) > time();
if ($action === 'status') reply(200, ['connected' => $connected]);
if ($action === 'connect') {
    $verifier = base64url(random_bytes(48));
    $state = base64url(random_bytes(32));
    $_SESSION['oauth'] = ['verifier' => $verifier, 'state' => $state, 'expires' => time() + 600, 'user' => $userId];
    $query = http_build_query(['response_type' => 'code', 'client_id' => $config['client_id'],
        'redirect_uri' => $config['redirect_uri'], 'state' => $state, 'code_challenge_method' => 'S256',
        'code_challenge' => base64url(hash('sha256', $verifier, true)),
        'scope' => 'design:content:read design:content:write design:meta:read folder:read folder:write'], '', '&', PHP_QUERY_RFC3986);
    reply(200, ['url' => 'https://www.canva.com/api/oauth/authorize?' . $query]);
}
if (!$connected) reply(409, ['message' => 'Conecta Canva (o vuelve a autorizarlo si venció la sesión).']);

$token = $connection['token'];
if ($action === 'autofill_catalog') {
    $schoolLevel = normalizeSchoolLevel($input['school_level'] ?? null);
    $designIds = $input['design_ids'] ?? null;
    if (!is_array($designIds) || count($designIds) > 100) {
        reply(400, ['message' => 'La lista de diseños no es válida.']);
    }
    $catalogIds = catalogDesignIds($headers, $config, $schoolLevel);
    $requested = [];
    foreach ($designIds as $id) {
        if (!is_string($id) || !preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $id)) continue;
        if (!isset($catalogIds[$id])) continue;
        $requested[$id] = TEMPLATE_SOURCES[$id] ?? $id;
    }
    $wanted = array_values(array_unique(array_values($requested)));
    $approved = [];
    $cursor = '';
    for ($page = 0; $page < 10 && count($approved) < count($wanted); $page++) {
        $folder = approvedDesigns($token, $cursor, $schoolLevel);
        foreach ($folder['items'] as $item) {
            $folderId = $item['design']['id'] ?? '';
            if (($item['type'] ?? '') !== 'design' || !is_string($folderId)) continue;
            $canonicalId = TEMPLATE_SOURCES[$folderId] ?? $folderId;
            if (in_array($canonicalId, $wanted, true)) $approved[$canonicalId] = true;
        }
        $cursor = $folder['continuation'] ?? '';
        if (!is_string($cursor) || $cursor === '') break;
    }
    $ready = [];
    foreach ($requested as $requestedId => $canonicalId) {
        if (empty($approved[$canonicalId])) continue;
        if (hasAutofillFields($token, $canonicalId)) $ready[] = ['requested_id' => $requestedId, 'design_id' => $canonicalId];
    }
    reply(200, ['designs' => $ready]);
}
if ($action === 'designs') {
    $schoolLevel = normalizeSchoolLevel($input['school_level'] ?? null);
    $query = $input['query'] ?? '';
    $continuation = $input['continuation'] ?? '';
    if (!is_string($query) || strlen($query) > 255 || !is_string($continuation) || strlen($continuation) > 512) {
        reply(400, ['message' => 'La búsqueda o la página solicitada no es válida.']);
    }
    $response = approvedDesigns($token, $continuation, $schoolLevel);
    $items = [];
    foreach ($response['items'] as $item) {
        if (($item['type'] ?? '') !== 'design') continue;
        $item = $item['design'] ?? [];
        $id = $item['id'] ?? '';
        if (!is_string($id)) continue;
        if (isset(TEMPLATE_SOURCES[$id])) {
            $source = TEMPLATE_SOURCES[$id];
            [$sourceStatus, $sourceResponse] = canva('/designs/' . $source, $token);
            if ($sourceStatus === 401) reply(409, ['message' => 'La conexión con Canva venció. Vuelve a conectarla.']);
            if ($sourceStatus !== 200 || ($sourceResponse['design']['id'] ?? '') !== $source) {
                reply(502, ['message' => 'Canva no pudo abrir la plantilla original. Revisa que la cuenta conectada tenga acceso. No se usó la copia anterior.']);
            }
            $item = $sourceResponse['design'];
            $id = $source;
        }
        $title = $item['title'] ?? 'Diseño sin título';
        $thumbnail = $item['thumbnail']['url'] ?? '';
        if (!is_string($id) || !preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $id) || !is_string($title)) continue;
        if (!hasAutofillFields($token, $id)) continue;
        if (trim($query) !== '' && preg_match('/' . preg_quote(trim($query), '/') . '/iu', $title) !== 1) continue;
        if (!is_string($thumbnail) || !preg_match('~^https://[a-z0-9.-]+\.canva\.com/[^\s]+$~iD', $thumbnail)) $thumbnail = '';
        $items[$id] = ['id' => $id, 'title' => $title, 'thumbnail_url' => $thumbnail,
            'is_primary' => $id === PRIMARY_TEMPLATE];
    }
    uasort($items, static fn(array $left, array $right): int =>
        ($right['is_primary'] <=> $left['is_primary']) ?: strcasecmp($left['title'], $right['title']));
    $next = $response['continuation'] ?? null;
    reply(200, ['items' => array_values($items), 'continuation' => is_string($next) ? $next : null]);
}
$design = $input['design'] ?? '';
if (in_array($action, ['prepare', 'create'], true) &&
    (!is_string($design) || !preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $design))) {
    reply(400, ['message' => 'Selecciona un diseño de Canva válido.']);
}
if (in_array($action, ['prepare', 'create'], true) && isset(TEMPLATE_SOURCES[$design])) {
    reply(409, ['message' => 'Esta copia ya no se usa. Pulsa Buscar diseños y selecciona la plantilla original.']);
}
if ($action === 'prepare') {
    $schoolLevel = normalizeSchoolLevel($input['school_level'] ?? null);
    $cursor = '';
    $approved = false;
    for ($page = 0; $page < 10; $page++) {
        $folder = approvedDesigns($token, $cursor, $schoolLevel);
        foreach ($folder['items'] as $item) {
            $id = $item['design']['id'] ?? '';
            if (($item['type'] ?? '') === 'design' && is_string($id) && (TEMPLATE_SOURCES[$id] ?? $id) === $design) {
                $approved = true;
                break 2;
            }
        }
        $cursor = $folder['continuation'] ?? '';
        if (!is_string($cursor) || $cursor === '') break;
    }
    if (!$approved) reply(422, ['message' => 'El diseño no está en la carpeta aprobada para este nivel.']);
    [$status, $dataset] = canva('/designs/' . $design . '/dataset', $token);
    if ($status !== 200) reply(422, ['message' => 'No se pudo leer la plantilla. Revisa el acceso al diseño en Canva.']);
    foreach (DIPLOMA_FIELDS as $field) {
        if (($dataset['dataset'][$field]['type'] ?? '') !== 'text') {
            reply(422, ['message' => 'La plantilla de Canva debe tener los campos de texto Alumno, Escuela, Director y Maestro.']);
        }
    }
    $_SESSION['designs'][$design] = ['expires' => time() + 900, 'school_level' => $schoolLevel];
    reply(200, ['ready' => true]);
}
if (!in_array($action, ['create', 'poll', 'export', 'export_poll', 'export_pdf'], true)) reply(400, ['message' => 'Operación no disponible.']);
$key = $input['key'] ?? '';
if (!is_string($key) || !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/D', $key)) {
    reply(400, ['message' => 'Identificador de solicitud no válido.']);
}
$record = $_SESSION['jobs'][$key] ?? null;
if ($action === 'create') {
    if ($record) reply(200, ['state' => $record['state']]);
    $prepared = $_SESSION['designs'][$design] ?? null;
    $schoolLevel = normalizeSchoolLevel($input['school_level'] ?? null);
    if (!is_array($prepared) || ($prepared['expires'] ?? 0) < time() || ($prepared['school_level'] ?? '') !== $schoolLevel) {
        reply(409, ['message' => 'Vuelve a validar el diseño para este nivel antes de generar el lote.']);
    }
    foreach ($_SESSION['jobs'] ?? [] as $id => $old) {
        if (($old['created'] ?? 0) < time() - 86400) unset($_SESSION['jobs'][$id]);
    }
    if (count($_SESSION['jobs'] ?? []) >= 500) reply(429, ['message' => 'Se alcanzó el límite de solicitudes de esta sesión.']);
    $fields = $input['fields'] ?? null;
    $canvaData = [];
    if (!is_array($fields) || count($fields) !== count(DIPLOMA_FIELDS)) reply(400, ['message' => 'Solo se aceptan alumno, escuela, director y maestro.']);
    foreach (DIPLOMA_FIELDS as $field) {
        $value = $fields[strtolower($field)] ?? null;
        if (!is_string($value) || !preg_match('/^[^\p{C}]{1,200}$/uD', trim($value))) {
            reply(400, ['message' => 'Completa los cuatro campos con un máximo de 200 caracteres cada uno.']);
        }
        $canvaData[$field] = ['type' => 'text', 'text' => trim($value)];
    }
    // Persist the request key before the external write, without storing names.
    $_SESSION['jobs'][$key] = ['state' => 'unknown', 'created' => time()];
    session_write_close();
    [$status, $response] = canva('/autofills', $token, ['type' => 'create_from_design',
        'design_id' => $design, 'data' => $canvaData]);
    session_start();
    $job = $response['job']['id'] ?? null;
    if (($status === 200 || $status === 201 || $status === 202) && is_string($job) && $job !== '') {
        $_SESSION['jobs'][$key] = ['state' => 'pending', 'id' => $job, 'design' => $design, 'created' => time()];
        reply(200, ['state' => 'pending']);
    }
    if ($status >= 400 && $status < 500 && !in_array($status, [408, 409], true)) {
        $_SESSION['jobs'][$key]['state'] = 'failed';
        reply(422, ['message' => 'Canva rechazó la generación. El lote se detuvo en esa fila.']);
    }
    reply(502, ['message' => 'No se pudo confirmar si Canva recibió la solicitud. Revisa Canva antes de volver a generar esa fila.']);
}

if (!$record) reply(404, ['message' => 'No hay un resultado registrado para esta solicitud.']);
if (str_starts_with($action, 'export')) {
    if ($record['state'] !== 'done' || empty($record['result_design'])) reply(409, ['message' => 'El diploma todavía no está listo para imprimir.']);
    if ($action === 'export_pdf') {
        $index = $input['index'] ?? null;
        $url = is_int($index) ? ($record['pdf_urls'][$index] ?? null) : null;
        if (!is_string($url)) reply(409, ['message' => 'La exportación todavía no está lista.']);
        session_write_close();
        streamDiplomaPdf($url);
    }
    if ($action === 'export') {
        if (!empty($record['export_id']) && ($record['export_started'] ?? 0) > time() - 82800) reply(200, ['state' => 'pending']);
        [$status, $response] = canva('/exports', $token, ['design_id' => $record['result_design'], 'format' => ['type' => 'pdf']]);
        $id = $response['job']['id'] ?? null;
        if ($status !== 200 || !is_string($id) || $id === '') {
            reply($status === 429 ? 429 : 502, ['message' => 'Canva no pudo iniciar la exportación. Vuelve a intentar descargar sin regenerar el lote.']);
        }
        $_SESSION['jobs'][$key]['export_id'] = $id;
        $_SESSION['jobs'][$key]['export_started'] = time();
        unset($_SESSION['jobs'][$key]['pdf_urls']);
        reply(200, ['state' => 'pending']);
    }
    if (empty($record['export_id'])) reply(409, ['message' => 'Primero solicita la exportación del diploma.']);
    [$status, $response] = canva('/exports/' . rawurlencode($record['export_id']), $token);
    if ($status !== 200) reply(502, ['message' => 'No se pudo consultar la exportación en Canva.']);
    $job = $response['job'] ?? [];
    if (($job['status'] ?? '') === 'failed') {
        unset($_SESSION['jobs'][$key]['export_id'], $_SESSION['jobs'][$key]['pdf_urls']);
        reply(422, ['message' => 'Canva no pudo exportar uno de los diplomas.']);
    }
    if (($job['status'] ?? '') !== 'success') reply(200, ['state' => 'pending']);
    $urls = $job['urls'] ?? [];
    if (!is_array($urls) || !count($urls) || count($urls) > 100) reply(502, ['message' => 'Canva no devolvió un PDF válido.']);
    $_SESSION['jobs'][$key]['pdf_urls'] = array_values($urls);
    reply(200, ['state' => 'done', 'files' => count($urls)]);
}
$public = ['state' => true, 'url' => true, 'filed' => true];
if ($record['state'] !== 'pending') reply(200, array_intersect_key($record, $public));
[$status, $response] = canva('/autofills/' . rawurlencode($record['id']), $token);
if ($status !== 200) reply(502, ['message' => 'No se pudo consultar el estado. No se volverá a enviar la solicitud.']);
$job = $response['job'] ?? [];
if (($job['status'] ?? '') === 'failed') $record['state'] = 'failed';
if (($job['status'] ?? '') === 'success') {
    $id = $job['result']['design']['id'] ?? '';
    if (is_string($id) && $id !== $record['design'] && preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $id)) {
        $record['state'] = 'done';
        $record['result_design'] = $id;
        $record['url'] = 'https://www.canva.com/design/' . $id . '/edit';
        $_SESSION['jobs'][$key] = $record;
        [$moveStatus] = canva('/folders/move', $token, ['to_folder_id' => OUTPUT_FOLDER, 'item_id' => $id]);
        $record['filed'] = $moveStatus >= 200 && $moveStatus < 300;
    } else {
        $record['state'] = 'unknown';
    }
}
$_SESSION['jobs'][$key] = $record;
reply(200, array_intersect_key($record, $public));
