import assert from "node:assert/strict";
import test from "node:test";
import { diplomaName, extractRoster } from "../js/diploma-roster.js";
import { canvaDesignId, diplomaFields, teacherSchoolIds } from "../js/diploma-workflow.js";

const item = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });
const headers = (school = "Escuela Ficticia Alba") => [
  item("CLAVE ESCUELA : FICT123 NOMBRE ESCUELA : " + school, 36, 459),
  item("NOMBRE DEL DIRECTOR : TOMÁS EJEMPLO", 180, 435),
  item("CURP", 121, 377), item("NOMBRE ALUMNO", 211, 376)
];
const row = (number, student, y) => [
  item(String(number), 44, y), item("FICT010101", 121, y), item(student, 211, y - .4),
  item("21/08/2025", 435, y), item("FICT9000", 895, y)
];

test("extracts only the intended fields, in page order", () => {
  const result = extractRoster([[...headers(), ...row(1, "MATEO ÍÑIGUEZ DE LA PEÑA", 363)],
    [...headers(), ...row(2, "ZoË O’Connor", 363)]]);
  assert.deepEqual(result, {
    school: "Escuela Ficticia Alba", director: "Tomás Ejemplo", warnings: [],
    students: [{ number: 1, original: "MATEO ÍÑIGUEZ DE LA PEÑA", name: "Mateo Íñiguez de la Peña" },
      { number: 2, original: "ZoË O’Connor", name: "ZoË O’Connor" }]
  });
});

test("normalizes common Spanish accents while preserving punctuation and unusual spellings", () => {
  assert.equal(diplomaName("  MARÍA-JOSÉ D’ÁVILA  "), "María-José D’Ávila");
  assert.equal(diplomaName("JESUS, MARIA-JOSE"), "Jesús, María-José");
  assert.equal(diplomaName("MARTINEZ DE JESUS"), "Martínez de Jesús");
  assert.equal(diplomaName("ivan"), "Iván");
  assert.equal(diplomaName("maria jose lopez"), "María José López");
  assert.equal(diplomaName("jardín de niños: 3º A"), "Jardín de Niños: 3º A");
  assert.equal(diplomaName("McLeod"), "McLeod");
  assert.equal(diplomaName("Xochitl"), "Xochitl");
});

test("rejects unsupported pages and flags missing rows and conflicting schools", () => {
  const result = extractRoster([[...headers(), ...row(2, "ANA PRUEBA", 363)],
    [...headers("Otra escuela")], [item("Nombre sin tabla", 211, 363)]]);
  assert.equal(result.students.length, 1);
  assert.equal(result.school, "");
  assert.equal(result.warnings.length, 4);
});

test("Canva accepts a trusted design URL and the four fields only", () => {
  assert.equal(canvaDesignId("https://www.canva.com/design/DAHcaEGs-Bs/abc/edit?ui=x"), "DAHcaEGs-Bs");
  assert.equal(canvaDesignId("https://evil.example/design/DAHcaEGs-Bs/edit"), "");
  assert.equal(canvaDesignId("https://evil.example@www.canva.com/design/DAHcaEGs-Bs/edit"), "");
  assert.deepEqual(diplomaFields(" Alumno ", " Escuela ", "Director", " Maestra "), { alumno: "Alumno", escuela: "Escuela", director: "Director", maestro: "Maestra" });
});

test("matches active schools without guessing between duplicate or partial names", () => {
  const profiles = [
    { client_id: "one", school_name: "Escuela Aurora", clients: { is_active: true } },
    { client_id: "two", school_name: "Escuela Aurora", clients: { is_active: false } },
    { client_id: "three", school_name: "Escuela Aurora II", clients: { is_active: true } }
  ];
  assert.deepEqual(teacherSchoolIds(profiles, " ESCUELA  AURORA "), ["one"]);
  assert.deepEqual(teacherSchoolIds(profiles, "Aurora"), []);
  assert.deepEqual(teacherSchoolIds([...profiles, { ...profiles[0], client_id: "four" }], "Escuela Aurora"), ["one", "four"]);
});
