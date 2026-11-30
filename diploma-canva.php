<?php
declare(strict_types=1);
const DIPLOMA_FIELDS = ['Alumno', 'Escuela', 'Director', 'Maestro'];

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
        'scope' => 'design:content:read design:content:write design:meta:read'], '', '&', PHP_QUERY_RFC3986);
    reply(200, ['url' => 'https://www.canva.com/api/oauth/authorize?' . $query]);
}
if (!$connected) reply(409, ['message' => 'Conecta Canva (o vuelve a autorizarlo si venció la sesión).']);

$token = $connection['token'];
if ($action === 'designs') {
    $query = $input['query'] ?? '';
    $continuation = $input['continuation'] ?? '';
    if (!is_string($query) || strlen($query) > 255 || !is_string($continuation) || strlen($continuation) > 512) {
        reply(400, ['message' => 'La búsqueda o la página solicitada no es válida.']);
    }
    $params = ['limit' => 50, 'sort_by' => 'modified_descending'];
    if (trim($query) !== '') $params['query'] = trim($query);
    if ($continuation !== '') $params['continuation'] = $continuation;
    [$status, $response] = canva('/designs?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986), $token);
    if ($status === 401) reply(409, ['message' => 'La conexión con Canva venció. Vuelve a conectarla.']);
    if ($status === 403) reply(403, ['message' => 'Canva rechazó la lectura de diseños. Revisa que la app tenga el permiso design:meta:read.']);
    if ($status !== 200 || !is_array($response['items'] ?? null)) {
        reply(502, ['message' => 'No se pudieron cargar los diseños de Canva. Inténtalo de nuevo.']);
    }
    $items = [];
    foreach ($response['items'] as $item) {
        $id = $item['id'] ?? '';
        $title = $item['title'] ?? 'Diseño sin título';
        $thumbnail = $item['thumbnail']['url'] ?? '';
        if (!is_string($id) || !preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $id) || !is_string($title)) continue;
        if (!is_string($thumbnail) || !preg_match('~^https://[a-z0-9.-]+\.canva\.com/[^\s]+$~iD', $thumbnail)) $thumbnail = '';
        $items[] = ['id' => $id, 'title' => $title, 'thumbnail_url' => $thumbnail];
    }
    $next = $response['continuation'] ?? null;
    reply(200, ['items' => $items, 'continuation' => is_string($next) ? $next : null]);
}
$design = $input['design'] ?? '';
if (in_array($action, ['prepare', 'create'], true) &&
    (!is_string($design) || !preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $design))) {
    reply(400, ['message' => 'Selecciona un diseño de Canva válido.']);
}
if ($action === 'prepare') {
    [$status, $dataset] = canva('/designs/' . $design . '/dataset', $token);
    if ($status !== 200) reply(422, ['message' => 'No se pudo leer la plantilla. Revisa el acceso al diseño en Canva.']);
    foreach (DIPLOMA_FIELDS as $field) {
        if (($dataset['dataset'][$field]['type'] ?? '') !== 'text') {
            reply(422, ['message' => 'La plantilla de Canva debe tener los campos de texto Alumno, Escuela, Director y Maestro.']);
        }
    }
    $_SESSION['designs'][$design] = time() + 900;
    reply(200, ['ready' => true]);
}
if (!in_array($action, ['create', 'poll'], true)) reply(400, ['message' => 'Operación no disponible.']);
$key = $input['key'] ?? '';
if (!is_string($key) || !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/D', $key)) {
    reply(400, ['message' => 'Identificador de solicitud no válido.']);
}
$record = $_SESSION['jobs'][$key] ?? null;
if ($action === 'create') {
    if ($record) reply(200, ['state' => $record['state']]);
    if (($_SESSION['designs'][$design] ?? 0) < time()) reply(409, ['message' => 'Vuelve a validar el diseño antes de generar el lote.']);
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
if ($record['state'] !== 'pending') reply(200, array_intersect_key($record, ['state' => true, 'url' => true]));
[$status, $response] = canva('/autofills/' . rawurlencode($record['id']), $token);
if ($status !== 200) reply(502, ['message' => 'No se pudo consultar el estado. No se volverá a enviar la solicitud.']);
$job = $response['job'] ?? [];
if (($job['status'] ?? '') === 'failed') $record['state'] = 'failed';
if (($job['status'] ?? '') === 'success') {
    $id = $job['result']['design']['id'] ?? '';
    if (is_string($id) && $id !== $record['design'] && preg_match('/^DA[A-Za-z0-9_-]{6,50}$/D', $id)) {
        $record['state'] = 'done';
        $record['url'] = 'https://www.canva.com/design/' . $id . '/edit';
    } else {
        $record['state'] = 'unknown';
    }
}
$_SESSION['jobs'][$key] = $record;
reply(200, array_intersect_key($record, ['state' => true, 'url' => true]));
