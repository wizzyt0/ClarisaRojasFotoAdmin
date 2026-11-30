export const MAX_DIPLOMAS = 100;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

const COMMON_ACCENTS = new Map(Object.entries({
  adan: "Adán", agustin: "Agustín", alvaro: "Álvaro", america: "América", angel: "Ángel",
  angela: "Ángela", angeles: "Ángeles", anahi: "Anahí", andres: "Andrés", barbara: "Bárbara",
  benjamin: "Benjamín", brayan: "Brayan", camila: "Camila", carmen: "Carmen", cesar: "César",
  cristobal: "Cristóbal", damian: "Damián", edgar: "Édgar", elias: "Elías", emmanuel: "Emmanuel",
  estefania: "Estefanía", fabian: "Fabián", fatima: "Fátima", felix: "Félix", fermin: "Fermín",
  francisco: "Francisco", gael: "Gael", hector: "Héctor", ines: "Inés", irene: "Irene",
  ivan: "Iván", jesus: "Jesús", joaquin: "Joaquín", jorge: "Jorge", jose: "José",
  leon: "León", lucia: "Lucía", luis: "Luis", magali: "Magalí", manuel: "Manuel",
  maria: "María", martin: "Martín", mateo: "Mateo", mia: "Mía", monica: "Mónica",
  noemi: "Noemí", nicolas: "Nicolás", oscar: "Óscar", ramon: "Ramón", raul: "Raúl",
  ruben: "Rubén", sebastian: "Sebastián", sofia: "Sofía", tere: "Tere", tomas: "Tomás",
  ursula: "Úrsula", victor: "Víctor", ximena: "Ximena", yahir: "Yahir",
  alvarez: "Álvarez", benitez: "Benítez", cardenas: "Cárdenas", davila: "Dávila",
  dominguez: "Domínguez", espinosa: "Espinosa", gomez: "Gómez", gonzalez: "González",
  hernandez: "Hernández", jimenez: "Jiménez", lopez: "López", marquez: "Márquez",
  martinez: "Martínez", mendez: "Méndez", nunez: "Núñez", perez: "Pérez", ramirez: "Ramírez",
  rodriguez: "Rodríguez", sanchez: "Sánchez", vazquez: "Vázquez", jardin: "Jardín",
  ninos: "Niños", educacion: "Educación", generacion: "Generación",
  ariel: "Ariel", beatriz: "Beatriz", belen: "Belén", brenda: "Brenda", bruno: "Bruno",
  carolina: "Carolina", catalina: "Catalina", claudia: "Claudia", daniel: "Daniel",
  daniela: "Daniela", dario: "Darío", david: "David", dolores: "Dolores", eduardo: "Eduardo",
  elena: "Elena", emilia: "Emilia", fernandez: "Fernández", gabriel: "Gabriel",
  gabriela: "Gabriela", guadalupe: "Guadalupe", guillermo: "Guillermo", leticia: "Leticia",
  liliana: "Liliana", marco: "Marco", marcela: "Marcela", mariana: "Mariana",
  marisol: "Marisol", miranda: "Miranda", patricia: "Patricia", rocio: "Rocío",
  samuel: "Samuel", sandra: "Sandra", teresa: "Teresa", veronica: "Verónica",
  ximenez: "Ximénez", yañez: "Yáñez", yanez: "Yáñez",
  mexico: "México", matias: "Matías", el: "El"
}));

export function diplomaName(value) {
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  const allCaps = name === name.toLocaleUpperCase("es-MX");
  const particles = new Set(["de", "del", "la", "las", "los", "y", "e"]);
  let word = 0;
  return name.replace(/[\p{L}\p{M}]+/gu, (part) => {
    const lower = part.toLocaleLowerCase("es-MX");
    const corrected = COMMON_ACCENTS.get(lower);
    const preserveOriginalCase = !allCaps && /\p{Ll}\p{Lu}/u.test(part) && !corrected;
    const normalized = preserveOriginalCase ? part : (corrected ?? lower).toLocaleLowerCase("es-MX");
    if (word++ && particles.has(normalized)) return normalized;
    if (preserveOriginalCase) return normalized;
    return normalized[0].toLocaleUpperCase("es-MX") + normalized.slice(1);
  });
}

const clean = (text) => text.trim().replace(/\s+/gu, " ").normalize("NFC");
const schoolLabel = /\bNOMBRE\s+(?:DE\s+LA\s+)?ESCUELA\s*:\s*(.+)/iu;
const directorLabel = /\bNOMBRE\s+(?:(?:DEL|DE\s+LA)\s+)?DIRECTOR(?:A)?\s*:\s*(.+)/iu;

export function extractRoster(pages) {
  const students = [];
  const warnings = [];
  const schools = new Set();
  const directors = new Set();
  let expected = 1;
  for (const [index, raw] of pages.entries()) {
    const page = index + 1;
    const items = raw.filter((item) => item.str?.trim() && item.transform)
      .map(({ str, transform }) => ({ text: clean(str), x: transform[4], y: transform[5] }));
    const curp = items.find((item) => /^CURP$/iu.test(item.text));
    const name = curp && items.find((item) => /^NOMBRE\s+(?:(?:DEL|DE\s+LA)\s+)?ALUMN[OA]$/iu.test(item.text)
      && Math.abs(item.y - curp.y) < 3 && item.x > curp.x);
    if (!name) {
      warnings.push(`Página ${page}: no se reconoció la tabla del padrón.`);
      continue;
    }
    for (const item of items.filter(({ y }) => y > name.y + 5)) {
      for (const [label, values] of [[schoolLabel, schools], [directorLabel, directors]]) {
        const match = item.text.match(label);
        if (match) values.add(clean(match[1]));
      }
    }
    const scale = (name.x - curp.x) / 90;
    const rowHeaders = items.filter(({ text, x, y }) => /^\d{1,4}$/.test(text)
      && x > curp.x - 85 * scale && x < curp.x - 55 * scale
      && y < name.y - 5 * scale && y > 45 * scale)
      .sort((a, b) => b.y - a.y);
    if (!rowHeaders.length) warnings.push(`Página ${page}: no se encontraron filas numeradas.`);
    for (const header of rowHeaders) {
      const number = Number(header.text);
      if (number !== expected) warnings.push(`Página ${page}: revisa la numeración cerca de la fila ${number}.`);
      expected = number + 1;
      const original = items.filter(({ x, y }) => x >= name.x - 2 * scale && x < name.x + 175 * scale
        && Math.abs(y - header.y) < 2.6 * scale)
        .sort((a, b) => a.x - b.x).map(({ text }) => text).join(" ");
      if (!original || !/\p{L}/u.test(original) || /\d/u.test(original)) {
        warnings.push(`Página ${page}: no se pudo extraer el nombre de la fila ${number}.`);
        continue;
      }
      students.push({ number, original, name: diplomaName(original) });
    }
  }
  if (schools.size !== 1) warnings.push("Revisa el nombre de la escuela: no se encontró un valor único.");
  if (directors.size !== 1) warnings.push("Revisa el nombre del director: no se encontró un valor único.");
  if (students.length > MAX_DIPLOMAS) throw new Error(`El padrón supera el máximo de ${MAX_DIPLOMAS} alumnos por lote.`);
  return { students, school: schools.size === 1 ? diplomaName([...schools][0]) : "",
    director: directors.size === 1 ? diplomaName([...directors][0]) : "", warnings };
}
